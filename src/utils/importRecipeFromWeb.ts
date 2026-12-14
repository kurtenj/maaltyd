import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { STANDARD_UNITS, ANTHROPIC_MODEL } from './constants';
import { IngredientSchema } from './apiSchemas';
import { recordAiSpend } from './aiBudget';

/**
 * Import a recipe by letting Claude read the page itself (Anthropic's server-side web_fetch),
 * optionally falling back to web_search when the page is blocked, paywalled, or empty.
 * Our server never fetches the URL, so there's no scraping layer and no SSRF surface.
 */

// Shape Claude must produce (enforced by structured outputs); every field is required, so
// "nothing found" is has_recipe: false with empty values.
const WebRecipeOutputSchema = z.object({
  has_recipe: z.boolean(),
  /** Page the recipe was actually read from — the pasted URL or a search fallback */
  source_url: z.string(),
  /** "page" = the pasted URL; "search" = a different copy found by searching */
  found_via: z.enum(['page', 'search', 'none']),
  title: z.string(),
  other: z.array(
    z.object({
      name: z.string(),
      quantity: z.number(),
      unit: z.enum(STANDARD_UNITS),
    })
  ),
  instructions: z.array(z.string()),
});

/** Stricter check on the result (main and imageUrl are left for the user / photo generator) */
const ImportedRecipeSchema = z.object({
  title: z.string().min(1),
  other: z.array(IngredientSchema).min(1),
  instructions: z.array(z.string().min(1)).min(1),
});

type WebImportedRecipe = z.infer<typeof ImportedRecipeSchema>;

const ADAPTATION_RULES = `Simplification goals:
- Maaltyd uses a flat ingredient list with no sub-groups. Merge all ingredient sections (e.g. "for the sauce", "for the marinade", "for the dough") into a single unified list, combining duplicate ingredients where it makes sense.
- Simplify restaurant-style or overly technical techniques to practical home equivalents.
- Consolidate micro-steps into clear, meaningful instructions. Each step should be a complete action a home cook can follow without professional training.
- Remove optional flourishes (elaborate plating, specialty garnishes) unless they are central to the dish.

Extraction rules:
- "title": the recipe name as written
- "other": ALL ingredients with quantities. Every ingredient needs a numeric quantity greater than 0.
  - Convert fractions to decimals: 1/2 → 0.5, 1/4 → 0.25, 3/4 → 0.75
  - For "to taste" or unmeasured items, use 0.25 as the quantity
  - "unit" must be one of the allowed values; use "" (empty string) for unitless items like eggs or cloves
  - Map non-standard units to the closest standard unit (e.g. "stick of butter" → 0.5 cup)
- "instructions": each step as a clear, complete sentence written in plain language`;

function systemPrompt(allowSearch: boolean): string {
  return `You are a recipe import assistant for Maaltyd, a home cooking app. The user gives you a URL. Read the recipe there and adapt it into a clean, simplified version suited for home cooks.

Use web_fetch on the user's URL first. If the fetched page contains the recipe, use it and do not search.${
    allowSearch
      ? `
Only if that fetch fails, is blocked or paywalled, or the page has no usable recipe (for example only a teaser, or a page that needs JavaScript), use web_search to find the same recipe elsewhere. Prefer, in order: the same site's print or AMP version; a copy credited to the same author or publication; then the closest recipe for the same dish. Fetch the best result and use it. Never combine different recipes, and never invent ingredients or steps.`
      : ''
  }
Set "source_url" to the page you actually read the recipe from and "found_via" to "page" when it was the user's URL${allowSearch ? ' or "search" when it came from a search result' : ''}.
If you cannot find the recipe, set has_recipe to false, found_via to "none", source_url to the user's URL, title to an empty string, and other and instructions to empty lists.

${ADAPTATION_RULES}`;
}

export type WebImportResult =
  | { ok: true; recipe: WebImportedRecipe; sourceUrl: string; foundVia: 'page' | 'search'; usage: UsageSummary }
  | { ok: false; reason: 'no_recipe' | 'refusal' | 'invalid' | 'no_output'; usage: UsageSummary };

interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  webFetches: number;
  webSearches: number;
  requests: number;
}

const MAX_RESUMES = 4;

// Created lazily so a missing API key fails the request, not the build
let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

export async function importRecipeFromWeb(
  url: string,
  { allowSearch = true, model = process.env.ANTHROPIC_MODEL ?? ANTHROPIC_MODEL, effort = 'low' }: {
    allowSearch?: boolean;
    model?: string;
    effort?: 'low' | 'medium' | 'high';
  } = {}
): Promise<WebImportResult> {
  const tools: Anthropic.Messages.ToolUnion[] = [
    // Caps keep each import small: ≤3 fetches of ≤20K tokens and ≤2 searches keeps the whole
    // request under Haiku 5.5's 100K-token price break, worst case about $0.03 per import
    { type: 'web_fetch_20260309', name: 'web_fetch', max_uses: 3, max_content_tokens: 20_000 },
    ...(allowSearch ? [{ type: 'web_search_20260209', name: 'web_search', max_uses: 2 } as const] : []),
  ];
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: `Import the recipe at this URL: ${url}` }];
  const usage: UsageSummary = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, webFetches: 0, webSearches: 0, requests: 0 };

  for (let attempt = 0; attempt <= MAX_RESUMES; attempt++) {
    const response = await getClient().messages.parse({
      model,
      max_tokens: 8000,
      system: [{ type: 'text', text: systemPrompt(allowSearch), cache_control: { type: 'ephemeral' } }],
      tools,
      output_config: { effort, format: zodOutputFormat(WebRecipeOutputSchema) },
      messages,
    });

    await recordAiSpend(model, response.usage, 'importRecipeFromWeb');
    usage.requests++;
    usage.inputTokens += response.usage.input_tokens;
    usage.outputTokens += response.usage.output_tokens;
    usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
    usage.webFetches += response.usage.server_tool_use?.web_fetch_requests ?? 0;
    usage.webSearches += response.usage.server_tool_use?.web_search_requests ?? 0;

    // The server-side tool loop hit its iteration limit: resend with the paused turn appended
    if (response.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }
    if (response.stop_reason === 'refusal') return { ok: false, reason: 'refusal', usage };

    const output = response.parsed_output;
    if (!output) return { ok: false, reason: 'no_output', usage };
    if (!output.has_recipe || output.found_via === 'none') return { ok: false, reason: 'no_recipe', usage };

    const parsed = ImportedRecipeSchema.safeParse(output);
    if (!parsed.success) return { ok: false, reason: 'invalid', usage };
    return { ok: true, recipe: parsed.data, sourceUrl: output.source_url, foundVia: output.found_via, usage };
  }
  return { ok: false, reason: 'no_output', usage };
}

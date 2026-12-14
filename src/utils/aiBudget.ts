import { redis } from './redisClient';
import { serverLogger } from './serverLogger';

/**
 * Monthly spending cap for Claude API calls (recipe import).
 *
 * Every call's real cost is computed from the token counts Anthropic returns and added to
 * a per-month counter in Redis. Before each call, `checkAiBudget()` refuses once the month's
 * total reaches the budget, so a runaway bug or heavy use can't drain the prepaid credits.
 * The check happens before a call, so a month can overshoot by at most one call's cost.
 *
 * Budget: ANTHROPIC_MONTHLY_BUDGET_USD (default $2).
 */

const DEFAULT_MONTHLY_BUDGET_USD = 2;

/** USD per million tokens (input, output) — https://platform.claude.com/docs pricing, Dec 2026 */
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
};
/** Unknown models are charged at the most expensive known rate, never under-counted */
const FALLBACK_PRICE = { input: 4, output: 20 };
const WEB_SEARCH_USD = 0.01; // $10 per 1,000 searches; web fetch has no extra charge

export interface ClaudeUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number | null } | null;
}

/** Cost in USD of one Claude response. */
export function costOfUsage(model: string, usage: ClaudeUsage): number {
  const price = PRICES[model] ?? FALLBACK_PRICE;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const tokens =
    usage.input_tokens * price.input +
    cacheRead * price.input * 0.1 + // cache reads: 0.1x input
    cacheWrite * price.input * 1.25 + // 5-minute cache writes: 1.25x input
    usage.output_tokens * price.output;
  return tokens / 1_000_000 + (usage.server_tool_use?.web_search_requests ?? 0) * WEB_SEARCH_USD;
}

export function monthlyBudgetUsd(): number {
  const raw = process.env.ANTHROPIC_MONTHLY_BUDGET_USD;
  const value = raw ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_MONTHLY_BUDGET_USD;
}

const monthKey = (now = new Date()) =>
  `ai-spend:anthropic:${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

/** First day of next month (UTC), for "resets on …" messages. */
export function budgetResetDate(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

async function monthToDateSpendUsd(now = new Date()): Promise<number> {
  return Number((await redis.get<number | string>(monthKey(now))) ?? 0);
}

/** True if another call is allowed this month. */
export async function checkAiBudget(now = new Date()): Promise<{ allowed: boolean; spentUsd: number; budgetUsd: number }> {
  const [spentUsd, budgetUsd] = [await monthToDateSpendUsd(now), monthlyBudgetUsd()];
  return { allowed: spentUsd < budgetUsd, spentUsd, budgetUsd };
}

/** Record a response's cost against this month. Never throws: a failed write is logged. */
export async function recordAiSpend(model: string, usage: ClaudeUsage, context: string, now = new Date()): Promise<number> {
  const cost = costOfUsage(model, usage);
  try {
    const key = monthKey(now);
    const total = await redis.incrbyfloat(key, cost);
    await redis.expire(key, 60 * 60 * 24 * 62); // keep ~2 months, then let it go
    serverLogger.log('aiBudget', `${context}: $${cost.toFixed(5)} (month to date $${Number(total).toFixed(4)} of $${monthlyBudgetUsd()})`);
  } catch (error) {
    serverLogger.error('aiBudget', `failed to record spend for ${context}:`, error);
  }
  return cost;
}

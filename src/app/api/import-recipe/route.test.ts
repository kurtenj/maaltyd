// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  safeFetchText: vi.fn(),
  parse: vi.fn(),
  importRecipeFromWeb: vi.fn(),
  checkAiBudget: vi.fn(),
}));

vi.mock('../../../utils/auth', () => ({ verifyAuth: async () => 'user-1' }));
vi.mock('@upstash/ratelimit', () => {
  class Ratelimit {
    static slidingWindow() {
      return {};
    }
    async limit() {
      return { success: true, reset: 0 };
    }
  }
  return { Ratelimit };
});
vi.mock('../../../utils/redisClient', () => ({ redis: {} }));
vi.mock('../../../utils/serverLogger', () => ({ serverLogger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../../../utils/aiBudget', () => ({
  checkAiBudget: mocks.checkAiBudget,
  recordAiSpend: vi.fn(async () => 0),
  budgetResetDate: () => new Date(Date.UTC(2027, 0, 1)),
}));
vi.mock('../../../utils/safeFetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../utils/safeFetch')>()),
  safeFetchText: mocks.safeFetchText,
}));
vi.mock('../../../utils/importRecipeFromWeb', () => ({ importRecipeFromWeb: mocks.importRecipeFromWeb }));
vi.mock('@anthropic-ai/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@anthropic-ai/sdk')>();
  class FakeAnthropic {
    messages = { parse: mocks.parse };
    static AuthenticationError = actual.default.AuthenticationError;
    static PermissionDeniedError = actual.default.PermissionDeniedError;
    static BadRequestError = actual.default.BadRequestError;
  }
  return { ...actual, default: FakeAnthropic };
});

const { POST } = await import('./route');
const { HttpStatusError, UnsafeUrlError } = await import('../../../utils/safeFetch');
const Anthropic = (await import('@anthropic-ai/sdk')).default;

const RECIPE = { title: 'Cowboy Soup', other: [{ name: 'beef', quantity: 1, unit: 'lb' }], instructions: ['Cook it.'] };
const JSON_LD_PAGE = `<html><head><script type="application/ld+json">${JSON.stringify({
  '@type': 'Recipe',
  name: 'Cowboy Soup',
  recipeIngredient: ['1 lb beef'],
  recipeInstructions: ['Cook it.'],
  description: 'x'.repeat(600),
})}</script></head><body></body></html>`;

const importUrl = (url: string) =>
  POST(new Request('http://localhost/api/import-recipe', { method: 'POST', body: JSON.stringify({ url }) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkAiBudget.mockResolvedValue({ allowed: true, spentUsd: 0, budgetUsd: 2 });
  mocks.parse.mockResolvedValue({
    stop_reason: 'end_turn',
    usage: { input_tokens: 100, output_tokens: 100 },
    parsed_output: { has_recipe: true, ...RECIPE },
  });
});

describe('POST /api/import-recipe', () => {
  it('imports directly when the page can be read, without the fallback', async () => {
    mocks.safeFetchText.mockResolvedValue(JSON_LD_PAGE);
    const res = await importUrl('https://example.com/soup');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...RECIPE, main: '' });
    expect(mocks.importRecipeFromWeb).not.toHaveBeenCalled();
  });

  it('falls back to Claude web fetch when the site blocks us, and reports a copy from another site', async () => {
    mocks.safeFetchText.mockRejectedValue(new HttpStatusError(403));
    mocks.importRecipeFromWeb.mockResolvedValue({
      ok: true,
      recipe: RECIPE,
      sourceUrl: 'https://www.othersite.com/cowboy-soup/',
      foundVia: 'search',
      usage: {},
    });

    const res = await importUrl('https://www.allrecipes.com/cowboy-soup-recipe-8720981');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ...RECIPE,
      main: '',
      importedFrom: { url: 'https://www.othersite.com/cowboy-soup/', host: 'othersite.com' },
    });
    expect(mocks.importRecipeFromWeb).toHaveBeenCalledWith(
      'https://www.allrecipes.com/cowboy-soup-recipe-8720981',
      expect.objectContaining({ allowSearch: true })
    );
  });

  it('does not flag a fallback that read the original site', async () => {
    mocks.safeFetchText.mockRejectedValue(new HttpStatusError(403));
    mocks.importRecipeFromWeb.mockResolvedValue({
      ok: true,
      recipe: RECIPE,
      sourceUrl: 'https://budgetbytes.com/soup/',
      foundVia: 'page',
      usage: {},
    });
    const body = await (await importUrl('https://www.budgetbytes.com/soup/')).json();
    expect(body.importedFrom).toBeUndefined();
  });

  it('falls back when the page has no recipe Claude can find', async () => {
    mocks.safeFetchText.mockResolvedValue(JSON_LD_PAGE);
    mocks.parse.mockResolvedValue({
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
      parsed_output: { has_recipe: false, title: '', other: [], instructions: [] },
    });
    mocks.importRecipeFromWeb.mockResolvedValue({ ok: true, recipe: RECIPE, sourceUrl: 'https://example.com/soup', foundVia: 'page', usage: {} });
    expect((await importUrl('https://example.com/soup')).status).toBe(200);
    expect(mocks.importRecipeFromWeb).toHaveBeenCalled();
  });

  it("returns the original reason when both paths fail", async () => {
    mocks.safeFetchText.mockRejectedValue(new HttpStatusError(403));
    mocks.importRecipeFromWeb.mockResolvedValue({ ok: false, reason: 'no_recipe', usage: {} });
    const res = await importUrl('https://blocked.example.com/soup');
    expect(res.status).toBe(422);
    expect((await res.json()).message).toMatch(/blocked the request/i);
  });

  it('never sends unsafe (internal) addresses to the fallback', async () => {
    mocks.safeFetchText.mockRejectedValue(new UnsafeUrlError('private address'));
    const res = await importUrl('http://169.254.169.254/latest/meta-data/');
    expect(res.status).toBe(400);
    expect(mocks.importRecipeFromWeb).not.toHaveBeenCalled();
  });

  it('refuses before calling anything once the monthly budget is used up', async () => {
    mocks.checkAiBudget.mockResolvedValue({ allowed: false, spentUsd: 2.01, budgetUsd: 2 });
    const res = await importUrl('https://example.com/soup');
    expect(res.status).toBe(429);
    expect((await res.json()).message).toMatch(/budget has been used up.*January 1/);
    expect(mocks.safeFetchText).not.toHaveBeenCalled();
    expect(mocks.parse).not.toHaveBeenCalled();
  });

  it('skips the fallback if the direct attempt used up the budget', async () => {
    mocks.checkAiBudget
      .mockResolvedValueOnce({ allowed: true, spentUsd: 1.999, budgetUsd: 2 })
      .mockResolvedValueOnce({ allowed: false, spentUsd: 2.0, budgetUsd: 2 });
    mocks.safeFetchText.mockRejectedValue(new HttpStatusError(403));
    expect((await importUrl('https://example.com/soup')).status).toBe(429);
    expect(mocks.importRecipeFromWeb).not.toHaveBeenCalled();
  });

  it('says "temporarily unavailable" when the Anthropic account has no credit', async () => {
    mocks.safeFetchText.mockResolvedValue(JSON_LD_PAGE);
    mocks.parse.mockRejectedValue(
      new Anthropic.BadRequestError(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }, 'Your credit balance is too low to access the Anthropic API.', new Headers())
    );
    const res = await importUrl('https://example.com/soup');
    expect(res.status).toBe(503);
    expect((await res.json()).message).toMatch(/temporarily unavailable/);
  });
});

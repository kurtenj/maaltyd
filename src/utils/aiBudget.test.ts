// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store = vi.hoisted(() => new Map<string, number>());
vi.mock('./redisClient', () => ({
  redis: {
    get: async (key: string) => store.get(key) ?? null,
    incrbyfloat: async (key: string, by: number) => {
      const next = (store.get(key) ?? 0) + by;
      store.set(key, next);
      return next;
    },
    expire: async () => 1,
  },
}));
vi.mock('./serverLogger', () => ({ serverLogger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { costOfUsage, checkAiBudget, recordAiSpend, monthlyBudgetUsd, budgetResetDate } = await import('./aiBudget');

const DEC = new Date(Date.UTC(2026, 11, 14));
const JAN = new Date(Date.UTC(2027, 0, 2));

beforeEach(() => {
  store.clear();
  delete process.env.ANTHROPIC_MONTHLY_BUDGET_USD;
});
afterEach(() => {
  delete process.env.ANTHROPIC_MONTHLY_BUDGET_USD;
});

describe('costOfUsage', () => {
  it('prices a typical Haiku 5.5 import at about a tenth of a cent', () => {
    // Real numbers from a November import: 5.5K input, 1.1K cached, ~700 output tokens
    const cost = costOfUsage('claude-haiku-5-5', { input_tokens: 5486, cache_read_input_tokens: 1128, output_tokens: 725 });
    expect(cost).toBeCloseTo((5486 * 0.1 + 1128 * 0.01 + 725 * 0.5) / 1e6, 10);
    expect(cost).toBeLessThan(0.001);
  });

  it('adds $0.01 per web search and charges cache writes at 1.25x', () => {
    const cost = costOfUsage('claude-haiku-5-5', {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 1_000_000,
      server_tool_use: { web_search_requests: 2 },
    });
    expect(cost).toBeCloseTo(0.125 + 0.02, 10);
  });

  it('never under-counts an unknown model: it is charged at the most expensive rate', () => {
    const usage = { input_tokens: 1000, output_tokens: 1000 };
    expect(costOfUsage('some-future-model', usage)).toBe(costOfUsage('claude-opus-5-5', usage));
  });
});

describe('monthlyBudgetUsd', () => {
  it('defaults to $2 and reads ANTHROPIC_MONTHLY_BUDGET_USD', () => {
    expect(monthlyBudgetUsd()).toBe(2);
    process.env.ANTHROPIC_MONTHLY_BUDGET_USD = '0.5';
    expect(monthlyBudgetUsd()).toBe(0.5);
  });

  it('ignores invalid values', () => {
    process.env.ANTHROPIC_MONTHLY_BUDGET_USD = 'lots';
    expect(monthlyBudgetUsd()).toBe(2);
    process.env.ANTHROPIC_MONTHLY_BUDGET_USD = '-1';
    expect(monthlyBudgetUsd()).toBe(2);
  });

  it('allows 0 to switch imports off entirely', async () => {
    process.env.ANTHROPIC_MONTHLY_BUDGET_USD = '0';
    expect((await checkAiBudget(DEC)).allowed).toBe(false);
  });
});

describe('checkAiBudget / recordAiSpend', () => {
  it('allows calls until the month reaches the budget, then refuses', async () => {
    process.env.ANTHROPIC_MONTHLY_BUDGET_USD = '0.01';
    const usage = { input_tokens: 0, output_tokens: 8000 }; // $0.004 on Haiku 5.5

    for (let i = 0; i < 3; i++) {
      expect((await checkAiBudget(DEC)).allowed).toBe(true);
      await recordAiSpend('claude-haiku-5-5', usage, 'test', DEC);
    }
    const after = await checkAiBudget(DEC);
    expect(after.allowed).toBe(false);
    expect(after.spentUsd).toBeCloseTo(0.012, 10);
  });

  it('starts each month fresh', async () => {
    process.env.ANTHROPIC_MONTHLY_BUDGET_USD = '0.001';
    await recordAiSpend('claude-haiku-5-5', { input_tokens: 0, output_tokens: 8000 }, 'test', DEC);
    expect((await checkAiBudget(DEC)).allowed).toBe(false);
    expect((await checkAiBudget(JAN)).allowed).toBe(true);
  });

  it('reports when the budget resets', () => {
    expect(budgetResetDate(DEC).toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});

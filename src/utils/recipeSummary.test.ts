import { describe, it, expect } from 'vitest';
import { toRecipeSummary } from './recipeSummary';
import type { Recipe } from '../types/recipe';

const recipe = (overrides: Partial<Recipe> = {}): Recipe => ({
  id: 'r1',
  title: 'Pizza',
  main: 'Flour',
  imageUrl: 'https://img/full.webp',
  thumbnailUrl: 'https://img/thumb.webp',
  other: ['flour', 'water', 'salt', 'yeast'].map((name) => ({ name, quantity: 1 })),
  instructions: ['Mix', 'Bake'],
  ...overrides,
});

describe('toRecipeSummary', () => {
  it('keeps only what a card needs', () => {
    expect(toRecipeSummary(recipe())).toEqual({
      id: 'r1',
      title: 'Pizza',
      main: 'Flour',
      thumbnailUrl: 'https://img/thumb.webp',
      ingredientNames: ['flour', 'water', 'salt'],
      hasMoreIngredients: true,
    });
  });

  it('falls back to the full photo, then null, when there is no thumbnail', () => {
    expect(toRecipeSummary(recipe({ thumbnailUrl: null })).thumbnailUrl).toBe('https://img/full.webp');
    expect(toRecipeSummary(recipe({ thumbnailUrl: null, imageUrl: null })).thumbnailUrl).toBeNull();
  });

  it('flags more ingredients only past three', () => {
    const three = recipe({ other: recipe().other.slice(0, 3) });
    expect(toRecipeSummary(three).hasMoreIngredients).toBe(false);
  });
});

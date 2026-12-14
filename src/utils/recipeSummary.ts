import type { Recipe, RecipeSummary } from '../types/recipe';

/**
 * Just what a recipe card (and home-page search/filter) needs. The home page lists every
 * recipe, so sending full ingredients and instructions there roughly triples the page size
 * — they're sent twice, once in the HTML and once in React's data payload.
 */
export function toRecipeSummary(recipe: Recipe): RecipeSummary {
  return {
    id: recipe.id,
    title: recipe.title,
    main: recipe.main,
    thumbnailUrl: recipe.thumbnailUrl ?? recipe.imageUrl ?? null,
    ingredientNames: recipe.other.slice(0, 3).map((i) => i.name),
    hasMoreIngredients: recipe.other.length > 3,
  };
}

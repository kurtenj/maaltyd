import { STANDARD_UNITS } from '../utils/constants'; // Import the constant

// Define the standard unit type based on the constant array
type StandardUnit = typeof STANDARD_UNITS[number]; // Creates a union type from the array values

export interface Ingredient {
  name: string;
  quantity: number; // Enforce numeric quantity
  unit?: StandardUnit; // Use the specific union type, keep optional
}

export interface Recipe {
  id: string; // Unique identifier derived from the filename
  title: string;
  imageUrl?: string | null; // Optional URL for the recipe image
  thumbnailUrl?: string | null; // Small version of imageUrl for cards and previews
  main: string;
  other: Ingredient[]; // Changed to array of Ingredient objects
  instructions: string[];
}

/** Slim recipe for cards and lists — see toRecipeSummary() in src/utils/recipeSummary.ts */
export interface RecipeSummary {
  id: string;
  title: string;
  main: string;
  /** Card image: the thumbnail, or the full photo if no thumbnail exists */
  thumbnailUrl: string | null;
  /** First three ingredient names */
  ingredientNames: string[];
  hasMoreIngredients: boolean;
}

/** What the URL import returns for the user to review before saving */
export type ImportedRecipe = Omit<Recipe, 'id'> & {
  /** Set when the page couldn't be read and the recipe came from a different site */
  importedFrom?: { url: string; host: string };
};

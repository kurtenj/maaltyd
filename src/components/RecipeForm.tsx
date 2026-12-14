import React, { useState, useEffect } from "react";
import type { Recipe, Ingredient, ImportedRecipe } from "../types/recipe";
import Button from "./Button";
import Input from "./Input";
import { Trash2, Sparkles } from "lucide-react";
import CookingPotIcon from "./CookingPotIcon";
import RecipeImagePlaceholder from "./RecipeImagePlaceholder";
import { STANDARD_UNITS, NO_UNIT, RECIPE_THUMBNAIL_SIZE } from "../utils/constants";

interface RecipeFormProps {
  initialRecipe: Recipe;
  onSave: (recipe: Recipe) => Promise<void>;
  onCancel: () => void;
  isSaving: boolean;
  isDeleting: boolean;
  error: string | null;
  /** When true, form buttons (Cancel, Save) are not rendered - for use when parent renders them */
  hideFormButtons?: boolean;
  /** Form id for external submit button association */
  formId?: string;
  /** Callback to import a recipe from a URL. When provided, the URL import field is shown. */
  onImportUrl?: (url: string) => Promise<ImportedRecipe>;
  /** Generates and saves a new photo, resolving to its URL. When provided, a regenerate button is shown. */
  onRegenerateImage?: () => Promise<{ imageUrl: string; thumbnailUrl: string }>;
}

const RecipeForm: React.FC<RecipeFormProps> = ({
  initialRecipe,
  onSave,
  onCancel,
  isSaving,
  isDeleting,
  error,
  hideFormButtons = false,
  formId,
  onImportUrl,
  onRegenerateImage,
}) => {
  const [recipe, setRecipe] = useState<Recipe>(initialRecipe);
  const [importUrl, setImportUrl] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [hasImported, setHasImported] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  /** Host the recipe actually came from, when it isn't the site that was pasted */
  const [importedFromHost, setImportedFromHost] = useState<string | null>(null);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);

  // Update form when initialRecipe changes
  useEffect(() => {
    setRecipe(initialRecipe);
  }, [initialRecipe]);

  const handleImport = async () => {
    if (!onImportUrl || !importUrl.trim()) return;
    setIsImporting(true);
    setImportError(null);
    setImportedFromHost(null);
    try {
      const { importedFrom, ...imported } = await onImportUrl(importUrl.trim());
      setRecipe({ ...imported, id: recipe.id });
      setImportedFromHost(importedFrom?.host ?? null);
      setHasImported(true);
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : "Import failed. Try a different URL.",
      );
    } finally {
      setIsImporting(false);
    }
  };

  const handleRegenerateImage = async () => {
    if (!onRegenerateImage) return;
    setIsGeneratingImage(true);
    setImageError(null);
    try {
      const urls = await onRegenerateImage();
      setRecipe((prev) => ({ ...prev, ...urls }));
    } catch (err) {
      setImageError(err instanceof Error ? err.message : "Photo generation failed. Try again.");
    } finally {
      setIsGeneratingImage(false);
    }
  };

  // --- Helper functions for Edit Mode ---
  const handleIngredientChange = (
    index: number,
    field: keyof Omit<Ingredient, "id">,
    value: string | number,
  ) => {
    const updatedIngredients = [...recipe.other];
    let processedValue: string | number = value;

    if (field === "quantity") {
      // Attempt to parse quantity as a number
      const num = parseFloat(String(value)); // Ensure value is string for parseFloat
      processedValue = isNaN(num) ? 0 : num;
    } // No special processing needed for unit select value (it's already a string)

    updatedIngredients[index] = {
      ...updatedIngredients[index],
      [field]: processedValue,
    };
    setRecipe({ ...recipe, other: updatedIngredients });
  };

  const addIngredient = () => {
    setRecipe({
      ...recipe,
      other: [...recipe.other, { name: "", quantity: 1, unit: NO_UNIT }],
    });
  };

  const removeIngredient = (index: number) => {
    const updatedIngredients = recipe.other.filter((_, i) => i !== index);
    setRecipe({ ...recipe, other: updatedIngredients });
  };

  const handleInstructionChange = (index: number, value: string) => {
    const updatedInstructions = [...recipe.instructions];
    updatedInstructions[index] = value;
    setRecipe({ ...recipe, instructions: updatedInstructions });
  };

  const addInstruction = () => {
    setRecipe({ ...recipe, instructions: [...recipe.instructions, ""] });
  };

  const removeInstruction = (index: number) => {
    const updatedInstructions = recipe.instructions.filter(
      (_, i) => i !== index,
    );
    setRecipe({ ...recipe, instructions: updatedInstructions });
  };

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    await onSave(recipe);
  };

  return (
    <form id={formId} className="space-y-6" onSubmit={handleSubmit}>
      {/* Error Display */}
      {error && (
        <div className="p-3 text-sm text-red-700 bg-red-100 border border-red-300 rounded">
          Error: {error}
        </div>
      )}

      {/* URL Import Field */}
      {onImportUrl && (
        <div>
          <label
            htmlFor="importUrl"
            className="block uppercase text-xs font-bold text-stone-400 mb-1"
          >
            Import from URL (Optional)
          </label>
          <div className="flex items-center rounded-[10px] p-2 bg-neutral-200">
            <input
              type="url"
              id="importUrl"
              value={importUrl}
              onChange={(e) => {
                setImportUrl(e.target.value);
                if (hasImported) setHasImported(false);
              }}
              className="grow h-10 mr-2 rounded-lg py-1 px-3 bg-white text-sm text-stone-900 placeholder:text-stone-400/70 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed"
              placeholder="https://example.com/recipe"
              disabled={isSaving || isDeleting || isImporting}
            />
            <button
              type="button"
              onClick={handleImport}
              disabled={
                !importUrl.trim() || isSaving || isDeleting || isImporting
              }
              aria-label={hasImported ? "Re-import recipe" : "Import recipe"}
              className="flex items-center justify-center shrink-0 size-10 rounded-md bg-stone-900 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CookingPotIcon
                size={18}
                className="text-white"
                isAnimating={isImporting}
              />
            </button>
          </div>
          {importError && (
            <p className="mt-1 text-xs text-red-600">{importError}</p>
          )}
          {importedFromHost && (
            <p className="mt-1 text-xs text-amber-700" role="status">
              That page couldn&apos;t be read directly, so this version came from {importedFromHost}. Check it before saving.
            </p>
          )}
        </div>
      )}

      {/* Title Field */}
      <div>
        <label
          htmlFor="title"
          className="block uppercase text-xs font-bold text-stone-400 mb-1"
        >
          Title
        </label>
        <Input
          type="text"
          id="title"
          value={recipe.title}
          onChange={(e) => setRecipe({ ...recipe, title: e.target.value })}
          className="w-full"
          disabled={isSaving || isDeleting}
          required
        />
      </div>

      {/* Photo — always AI-generated; edit mode can regenerate it */}
      {onRegenerateImage ? (
        <div>
          <span className="block uppercase text-xs font-bold text-stone-400 mb-1">Photo</span>
          <div className="flex items-center gap-4">
            <div className="w-36 h-24 shrink-0 rounded-md overflow-hidden bg-stone-100">
              {recipe.thumbnailUrl || recipe.imageUrl ? (
                <img
                  src={recipe.thumbnailUrl ?? recipe.imageUrl ?? undefined}
                  {...RECIPE_THUMBNAIL_SIZE}
                  alt={`Photo of ${recipe.title}`}
                  className={`w-full h-full object-cover ${isGeneratingImage ? "opacity-50 animate-pulse" : ""}`}
                />
              ) : (
                <RecipeImagePlaceholder className="w-full h-full" />
              )}
            </div>
            <div className="flex flex-col items-start gap-1">
              <Button
                type="button"
                variant="secondary"
                className="px-3 py-1.5 text-sm"
                onClick={handleRegenerateImage}
                disabled={isSaving || isDeleting || isGeneratingImage}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles size={14} />
                  {isGeneratingImage ? "Generating photo…" : "Generate new photo"}
                </span>
              </Button>
              {imageError && <span className="text-sm text-red-600">{imageError}</span>}
            </div>
          </div>
        </div>
      ) : (
        <p className="flex items-center gap-1.5 text-sm text-stone-500">
          <Sparkles size={14} />
          A photo will be generated automatically when you save.
        </p>
      )}

      {/* Main Ingredient Field */}
      <div>
        <label
          htmlFor="mainIngredient"
          className="block uppercase text-xs font-bold text-stone-400 mb-1"
        >
          Main Ingredient
        </label>
        <Input
          type="text"
          id="mainIngredient"
          value={recipe.main}
          onChange={(e) => setRecipe({ ...recipe, main: e.target.value })}
          className="w-full"
          disabled={isSaving || isDeleting}
          required
        />
      </div>

      {/* Other Ingredients */}
      <div>
        <label className="block uppercase text-xs font-bold text-stone-400 mb-1">
          Other Ingredients
        </label>
        <div className="space-y-4">
          {recipe.other.map((ingredient, index) => {
            return (
              <div key={index} className="flex flex-wrap space-x-2 space-y-2">
                <Input
                  type="number"
                  step="any"
                  min="0.01"
                  placeholder="Qty"
                  value={ingredient.quantity === 0 ? "" : ingredient.quantity}
                  onChange={(e) =>
                    handleIngredientChange(index, "quantity", e.target.value)
                  }
                  className="w-20"
                  disabled={isSaving || isDeleting}
                  required
                />
                <div className="select-wrapper w-24 min-w-0 relative">
                  <select
                    value={ingredient.unit ?? NO_UNIT}
                    onChange={(e) => {
                      handleIngredientChange(index, "unit", e.target.value);
                      (e.target as HTMLSelectElement).blur();
                    }}
                    className="select-with-arrow appearance-none w-full h-10 px-3 py-1 pr-8 border border-stone-300 rounded-lg shadow-sm focus:ring-emerald-500 focus:border-emerald-500 sm:text-sm text-stone-900 bg-white disabled:opacity-50 disabled:cursor-not-allowed truncate"
                    disabled={isSaving || isDeleting}
                  >
                    {STANDARD_UNITS.map((unit) => (
                      <option key={unit} value={unit}>
                        {unit === NO_UNIT ? "(none)" : unit}
                      </option>
                    ))}
                  </select>
                </div>
                <Input
                  type="text"
                  placeholder="Ingredient Name"
                  value={ingredient.name}
                  onChange={(e) =>
                    handleIngredientChange(index, "name", e.target.value)
                  }
                  className="grow"
                  disabled={isSaving || isDeleting}
                  required
                />
                <Button
                  onClick={() => removeIngredient(index)}
                  variant="icon"
                  type="button"
                  className="flex items-center justify-center w-8 h-8 rounded bg-red-600 text-white hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-red-500 disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={isSaving || isDeleting || recipe.other.length <= 1}
                  aria-label="Remove Ingredient"
                >
                  <Trash2 className="h-4 w-4 text-white" strokeWidth={1.5} />
                </Button>
              </div>
            );
          })}
        </div>
        <Button
          onClick={addIngredient}
          variant="secondary"
          className="mt-2 text-sm px-4 py-2"
          disabled={isSaving || isDeleting}
          type="button"
        >
          Add Ingredient
        </Button>
      </div>

      {/* Instructions */}
      <div>
        <label className="block uppercase text-xs font-bold text-stone-400 mb-1">
          Instructions
        </label>
        <div className="space-y-2">
          {recipe.instructions.map((step, index) => (
            <div key={index} className="flex items-start space-x-2">
              <span className="pt-2 text-sm font-medium text-stone-500 text-left">
                {index + 1}.
              </span>
              <textarea
                value={step}
                onChange={(e) => handleInstructionChange(index, e.target.value)}
                rows={3}
                className="grow px-2 py-1 border border-stone-300 rounded-md shadow-sm sm:text-sm text-stone-900"
                disabled={isSaving || isDeleting}
                placeholder={`Step ${index + 1}`}
                required
              />
              <Button
                onClick={() => removeInstruction(index)}
                variant="icon"
                type="button"
                className="flex items-center justify-center w-8 h-8 rounded bg-red-600 text-white hover:bg-red-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-red-500 disabled:opacity-50 disabled:cursor-not-allowed"
                disabled={
                  isSaving || isDeleting || recipe.instructions.length <= 1
                }
                aria-label="Remove Instruction"
              >
                <Trash2 className="h-4 w-4 text-white" strokeWidth={1.5} />
              </Button>
            </div>
          ))}
        </div>
        <Button
          onClick={addInstruction}
          variant="secondary"
          className="mt-4 text-sm px-4 py-2"
          disabled={isSaving || isDeleting}
          type="button"
        >
          Add Instruction
        </Button>
      </div>

      {/* Form Buttons - hidden when parent renders them (e.g. edit mode) */}
      {!hideFormButtons && (
        <div className="flex justify-start space-x-3 pt-4 border-t border-stone-200">
          <Button
            onClick={onCancel}
            variant="secondary"
            className="px-4 py-2"
            disabled={isSaving || isDeleting}
            type="button"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            className="px-4 py-2"
            disabled={isSaving || isDeleting}
            isLoading={isSaving}
          >
            Save Recipe
          </Button>
        </div>
      )}
    </form>
  );
};

export default RecipeForm;

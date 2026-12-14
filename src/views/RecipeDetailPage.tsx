"use client";

import React, { useState, useEffect } from "react";
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import type { Recipe, RecipeSummary } from "../types/recipe";
import Button from "../components/Button";
import RecipeForm from "../components/RecipeForm";
import RecipeImagePlaceholder from "../components/RecipeImagePlaceholder";
import RecipeCard from "../components/RecipeCard";
import { recipeApi } from "../services/api";
import { logger } from "../utils/logger";
import { tryCatchAsync } from "../utils/errorHandling";
import { ROUTES } from "../utils/navigation";
import { recordRecentRecipe } from "../utils/recentRecipes";
import { RECIPE_IMAGE_SIZE } from "../utils/constants";
import { Check, ChevronLeft, Link, Sparkles } from "lucide-react";
import { Show, useAuth } from '@clerk/nextjs';

function deepCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

// --- Read-only recipe view ---

interface RecipeReadViewProps {
  recipe: Recipe;
  isGeneratingImage?: boolean;
}

const RecipeReadView: React.FC<RecipeReadViewProps> = ({ recipe, isGeneratingImage = false }) => {
  const [imageLoadError, setImageLoadError] = useState(false);
  const [shareState, setShareState] = useState<"idle" | "shared" | "copied" | "error">("idle");
  const [multiplier, setMultiplier] = useState<1 | 2 | 3>(1);

  const handleShare = async () => {
    const url = window.location.href;

    if (navigator.share) {
      try {
        await navigator.share({ title: recipe.title, url });
        setShareState("shared");
        setTimeout(() => setShareState("idle"), 2000);
      } catch (_error) {
        // User likely cancelled, no action needed
      }
    } else {
      try {
        await navigator.clipboard.writeText(url);
        setShareState("copied");
        setTimeout(() => setShareState("idle"), 2000);
      } catch (_error) {
        setShareState("error");
        setTimeout(() => setShareState("idle"), 2000);
      }
    }
  };

  const isSuccess = shareState === "shared" || shareState === "copied";

  return (
    <>
      <div className="w-full mb-6 rounded-md overflow-hidden bg-stone-100 flex items-center justify-center">
        {recipe.imageUrl && !imageLoadError ? (
          <img
            src={recipe.imageUrl}
            {...RECIPE_IMAGE_SIZE}
            alt={recipe.title}
            className="w-full h-44 object-cover object-center"
            onError={() => {
              logger.warn("RecipeDetailPage", `Image failed to load: ${recipe.imageUrl}`);
              setImageLoadError(true);
            }}
          />
        ) : isGeneratingImage ? (
          <div className="w-full h-44 bg-stone-200 flex flex-col items-center justify-center gap-2 text-stone-500 animate-pulse">
            <Sparkles size={24} />
            <span className="text-sm">Generating photo…</span>
          </div>
        ) : (
          <RecipeImagePlaceholder />
        )}
      </div>

      <h1 className="text-3xl font-bold mb-4 capitalize pb-2 text-stone-900 flex items-center gap-3">
        <span>{recipe.title}</span>
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleShare}
            className={`transition-colors p-0.5 ${isSuccess ? "text-green-500" : "text-stone-400 hover:text-stone-600"}`}
            aria-label="Share recipe"
            title="Share recipe"
          >
            {isSuccess ? <Check size={20} /> : <Link size={20} />}
          </button>
          {shareState === "copied" && (
            <span className="text-xs font-normal text-green-600">Copied!</span>
          )}
          {shareState === "error" && (
            <span className="text-xs font-normal text-red-500">Failed to copy</span>
          )}
        </div>
      </h1>

      <div className="flex items-center justify-between mt-6 mb-2">
        <h2 className="uppercase text-xs font-bold text-stone-400">
          Ingredients
        </h2>
        <div className="flex gap-1">
          {([1, 2, 3] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMultiplier(m)}
              className={`px-2.5 py-0.5 rounded text-sm font-medium transition-colors ${
                multiplier === m
                  ? "bg-stone-800 text-white"
                  : "text-stone-400 hover:text-stone-600"
              }`}
            >
              {m}x
            </button>
          ))}
        </div>
      </div>
      {recipe.other.length > 0 && (
        <div className="mb-3">
          <div className="text-stone-700">
            {recipe.other.map((ingredient, index) => {
              const qty = ingredient.quantity
                ? parseFloat((ingredient.quantity * multiplier).toFixed(2))
                : null;
              return (
                <div key={index} className="mb-1">
                  <span className="font-bold capitalize">{ingredient.name}</span>
                  {qty && ingredient.unit && (
                    <span className="text-stone-400">{` ${qty} ${ingredient.unit}`}</span>
                  )}
                  {qty && !ingredient.unit && (
                    <span className="text-stone-400">{` ${qty}`}</span>
                  )}
                  {!qty && ingredient.unit && (
                    <span className="text-stone-400">{` ${ingredient.unit}`}</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <h2 className="uppercase text-xs font-bold mb-2 mt-6 text-stone-400">
        Instructions
      </h2>
      <ol className="list-decimal list-inside mb-6 space-y-4">
        {recipe.instructions.map((instruction, index) => (
          <li key={index} className="text-stone-900">
            {instruction}
          </li>
        ))}
      </ol>
    </>
  );
};

// --- Main page component ---

interface RecipeDetailPageProps {
  initialRecipe: Recipe;
  relatedRecipes: RecipeSummary[];
  /** True right after creation, while the photo is generated in the background */
  awaitingImage?: boolean;
}

const IMAGE_POLL_INTERVAL_MS = 3000;
const IMAGE_POLL_MAX_ATTEMPTS = 20; // ~1 minute

const RecipeDetailPage: React.FC<RecipeDetailPageProps> = ({ initialRecipe, relatedRecipes, awaitingImage = false }) => {
  const recipeId = initialRecipe.id;

  const router = useRouter();
  const { isSignedIn, isLoaded, getToken } = useAuth();

  const [recipe, setRecipe] = useState<Recipe>(initialRecipe);

  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [editableRecipe, setEditableRecipe] = useState<Recipe>(() => deepCopy(initialRecipe));
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [isAwaitingImage, setIsAwaitingImage] = useState(awaitingImage);

  useEffect(() => {
    recordRecentRecipe(recipeId);
  }, [recipeId]);

  // Poll for the background-generated photo of a just-created recipe
  useEffect(() => {
    if (!isAwaitingImage) return;
    let attempts = 0;
    let cancelled = false;

    const timer = setInterval(async () => {
      attempts += 1;
      const [latest] = await tryCatchAsync(
        () => recipeApi.getById(recipeId),
        "RecipeDetailPage",
        "Failed to check for generated photo"
      );
      if (cancelled) return;

      if (latest?.imageUrl) {
        const urls = { imageUrl: latest.imageUrl, thumbnailUrl: latest.thumbnailUrl };
        setRecipe((prev) => ({ ...prev, ...urls }));
        setEditableRecipe((prev) => ({ ...prev, ...urls }));
      }
      if (latest?.imageUrl || attempts >= IMAGE_POLL_MAX_ATTEMPTS) {
        clearInterval(timer);
        setIsAwaitingImage(false);
        router.replace(ROUTES.RECIPE_DETAIL(recipeId), { scroll: false });
      }
    }, IMAGE_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isAwaitingImage, recipeId, router]);

  const handleRegenerateImage = async () => {
    const urls = await recipeApi.regenerateImage(recipeId, getToken);
    // Saved server-side already; keep the read view in sync (the form updates its own copy)
    setRecipe((prev) => ({ ...prev, ...urls }));
    return urls;
  };

  const handleEdit = () => {
    setEditableRecipe(deepCopy(recipe));
    setIsEditing(true);
    setEditError(null);
  };

  const handleCancel = () => {
    setIsEditing(false);
    setEditableRecipe(deepCopy(recipe));
    setEditError(null);
  };

  const handleSave = async (updatedRecipe: Recipe) => {
    if (!isLoaded) {
      setEditError('Please wait for authentication to load.');
      return;
    }

    if (!isSignedIn) {
      setEditError('You must be signed in to update recipes.');
      return;
    }

    setIsSaving(true);
    setEditError(null);

    const [result, error] = await tryCatchAsync(
      () => recipeApi.update(recipeId, updatedRecipe, getToken),
      "RecipeDetailPage",
      "Failed to update recipe"
    );

    if (error) {
      logger.error("RecipeDetailPage", "Save error:", error);
      setEditError(error.message);
    } else if (result) {
      setRecipe(result);
      setEditableRecipe(result);
      setIsEditing(false);
    }

    setIsSaving(false);
  };

  const handleDelete = async () => {
    if (!isLoaded) {
      setEditError('Please wait for authentication to load.');
      return;
    }

    if (!isSignedIn) {
      setEditError('You must be signed in to delete recipes.');
      return;
    }

    if (window.confirm("Are you sure you want to delete this recipe? This cannot be undone.")) {
      setIsDeleting(true);
      setEditError(null);

      const [, error] = await tryCatchAsync(
        () => recipeApi.delete(recipe.id, getToken),
        "RecipeDetailPage",
        "Failed to delete recipe"
      );

      if (error) {
        logger.error("RecipeDetailPage", "Delete error:", error);
        setEditError(error.message);
        setIsDeleting(false);
      } else {
        router.push(ROUTES.HOME);
      }
    }
  };

  return (
    <div className="min-h-screen">
      <div className="max-w-2xl mx-auto p-1">
        {!isEditing && (
          <NextLink
            href={ROUTES.HOME}
            className="inline-flex items-center text-stone-500 hover:text-stone-800 mb-4 group text-sm"
          >
            <ChevronLeft size={16} className="mr-1 group-hover:-translate-x-1 transition-transform" />
            Back to Recipes
          </NextLink>
        )}

        <div className="bg-white p-5 rounded-xl">
          {isEditing ? (
              <RecipeForm
                initialRecipe={editableRecipe}
                onSave={handleSave}
                onCancel={handleCancel}
                isSaving={isSaving}
                isDeleting={isDeleting}
                error={editError}
                hideFormButtons
                formId="recipe-edit-form"
                onRegenerateImage={handleRegenerateImage}
              />
            ) : (
              <RecipeReadView recipe={recipe} isGeneratingImage={isAwaitingImage} />
            )}
        </div>

        <Show when="signed-in">
          <div className="flex justify-start space-x-2 pt-4">
            {!isEditing && (
              <Button onClick={handleEdit} variant="primary" className="px-4 py-2">
                Edit
              </Button>
            )}
            {isEditing && (
              <>
                <Button
                  onClick={handleCancel}
                  variant="secondary"
                  className="px-4 py-2"
                  disabled={isSaving || isDeleting}
                  type="button"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  form="recipe-edit-form"
                  variant="primary"
                  className="px-4 py-2"
                  disabled={isSaving || isDeleting}
                  isLoading={isSaving}
                >
                  Save Recipe
                </Button>
              </>
            )}
            <Button
              onClick={handleDelete}
              variant="danger"
              className="px-4 py-2"
              isLoading={isDeleting}
            >
              Delete
            </Button>
          </div>
        </Show>

        {!isEditing && relatedRecipes.length > 0 && (
          <div className="mt-10">
            <h2 className="text-2xl font-semibold text-stone-900 mb-4">Related Recipes</h2>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {relatedRecipes.map((related, index) => (
                <div key={related.id} className={index > 0 ? 'hidden lg:block' : undefined}>
                  <RecipeCard recipe={related} />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default RecipeDetailPage;

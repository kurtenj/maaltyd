'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRecipes } from '../hooks/useRecipes';
import RecipeCard from '../components/RecipeCard';
import { ROUTES } from '../utils/navigation';
import { readRecentRecipeIds } from '../utils/recentRecipes';

import Button from '../components/Button';
import Input from '../components/Input';
import type { RecipeSummary } from '../types/recipe';

interface HomePageProps {
  initialRecipes: RecipeSummary[];
  /** Recently viewed IDs, read from the cookie on the server so "Last Viewed" is right on first paint */
  initialRecentIds: string[];
}

const HomePage: React.FC<HomePageProps> = ({ initialRecipes, initialRecentIds }) => {
  const {
    allRecipes,
    error,
    filteredRecipes,
    searchTerm,
    setSearchTerm,
    selectedMainIngredient,
    availableMainIngredients,
    handleMainIngredientChange,
  } = useRecipes(initialRecipes);

  const [recentIds, setRecentIds] = useState<string[]>(initialRecentIds);

  // Adopt fresh server values after a refresh (useState only reads its initial value once)
  useEffect(() => {
    setRecentIds(initialRecentIds);
  }, [initialRecentIds]);

  // Going "back" to this page restores a cached render from before the last recipe view,
  // so re-read the cookie once mounted and update only if it actually changed.
  useEffect(() => {
    const latest = readRecentRecipeIds();
    setRecentIds((current) => (latest.join(',') === current.join(',') ? current : latest));
  }, []);

  const recentRecipes = useMemo(() => {
    if (!allRecipes.length) return [];
    return recentIds
      .map((id) => allRecipes.find((r) => r.id === id))
      .filter((r): r is NonNullable<typeof r> => r !== undefined);
  }, [allRecipes, recentIds]);

  return (
    <div className="min-h-screen">
      {/* Last Viewed — server-rendered from the recent-recipes cookie */}
      {recentRecipes.length > 0 && (
        <div className="mb-10">
          <h2 className="text-2xl font-semibold text-stone-900 mb-4">Last Viewed</h2>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {recentRecipes.slice(0, 3).map((recipe, index) => (
              <div key={recipe.id} className={index > 0 ? 'hidden lg:block' : undefined}>
                <RecipeCard recipe={recipe} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* All Recipes Header */}
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-2xl font-semibold text-stone-900">All Recipes</h2>
      </div>

      {/* Search Input and Recipe List Area */}
      <div className="mt-8">
        {/* Filter Controls: Search and Main Ingredient Select */}
        <div className="flex flex-col gap-3 mb-6">
          <div className="flex gap-2 items-center">
            <Input
              type="text"
              placeholder="Search recipes..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="flex-2 min-w-0"
            />
            <div className="select-wrapper flex-1 min-w-0 relative">
              <select
                value={selectedMainIngredient || ""}
                onChange={(e) => {
                  handleMainIngredientChange(e.target.value || null);
                  (e.target as HTMLSelectElement).blur();
                }}
                className="select-with-arrow appearance-none w-full h-10 px-3 py-1 pr-8 border border-stone-300 rounded-lg focus:ring-emerald-500 focus:border-emerald-500 sm:text-sm text-stone-900 bg-white disabled:opacity-50 disabled:cursor-not-allowed truncate"
              >
                <option value="">All</option>
                {availableMainIngredients.map((ingredient) => (
                  <option key={ingredient} value={ingredient}>
                    {ingredient}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Error Display */}
        {error && (
          <div className="mb-4 p-4 text-center text-red-800 bg-red-100 border border-red-300 rounded">
            Error loading recipes: {error}
          </div>
        )}

        {/* Recipe List */}
        {filteredRecipes.length === 0 ? (
          <div className="text-center py-8">
            <p className="text-stone-500 mb-4">
              {searchTerm || selectedMainIngredient
                ? 'No recipes match your search criteria.'
                : 'No recipes found. Add your first recipe to get started!'
              }
            </p>
            {!searchTerm && !selectedMainIngredient && (
              <Link href={ROUTES.ADD_RECIPE}>
                <Button variant="primary">Add Your First Recipe</Button>
              </Link>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredRecipes.map((recipe) => (
              <RecipeCard key={recipe.id} recipe={recipe} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default HomePage;

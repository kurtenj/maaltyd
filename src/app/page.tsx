import { cookies } from 'next/headers';
import { SkeletonSuspense } from 'skullet/react';
import HomePage from '../views/HomePage';
import PullToRefresh from '../components/PullToRefresh';
import { fetchAllRecipes } from '../utils/recipeFetcher';
import { SAMPLE_RECIPES } from '../utils/sampleRecipes';
import { toRecipeSummary } from '../utils/recipeSummary';
import { RECENT_RECIPES_COOKIE, parseRecentRecipeIds } from '../utils/recentRecipes';

// Recipes live in Redis, so render per request rather than at build time
export const dynamic = 'force-dynamic';

async function HomeContent() {
  const [recipes, cookieStore] = await Promise.all([fetchAllRecipes('app/page'), cookies()]);
  const recentIds = parseRecentRecipeIds(cookieStore.get(RECENT_RECIPES_COOKIE)?.value);
  // Cards only need a summary; full recipes would roughly triple the page size
  return <HomePage initialRecipes={recipes.map(toRecipeSummary)} initialRecentIds={recentIds} />;
}

export default function Page() {
  return (
    <PullToRefresh>
      <SkeletonSuspense id="home" label="Loading recipes" skeleton={<HomePage initialRecipes={SAMPLE_RECIPES.map(toRecipeSummary)} initialRecentIds={[]} />}>
        <HomeContent />
      </SkeletonSuspense>
    </PullToRefresh>
  );
}

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev           # Next.js dev server (pages + API routes)
npm run build         # Production build (also type-checks)
npm run start         # Serve the production build
npm run lint          # ESLint with eslint.config.mjs
npm run typecheck     # tsc --noEmit
npm run test          # Vitest in watch mode
npm run test:coverage # Tests with coverage report
```

To run a single test file:
```bash
npx vitest run src/components/Header.test.tsx
```

## Architecture

**Maaltyd** is a recipe management app built on **Next.js 16 (App Router)**, deployed on Vercel. Everything lives under `src/`.

### Routes (`src/app/`)

- `layout.tsx` — root layout: `ClerkProvider`, `next/font` Bricolage Grotesque (`--font-bricolage`), `Header` + `PageTransition` + `Footer`, site metadata.
- `page.tsx` (`/`) — server component; loads recipes with `fetchAllRecipes()` and passes **summaries** (`toRecipeSummary()` in `src/utils/recipeSummary.ts`: id, title, main, thumbnail, first 3 ingredient names) to the `HomePage` view — full recipes would be sent twice (HTML + RSC payload) for every recipe. `RecipeCard`, `useRecipes` and related-recipe cards all take `RecipeSummary`.
- `recipe/[recipeId]/page.tsx` — server component; loads the recipe + related recipes, sets `generateMetadata` (title / Open Graph image) and calls `notFound()` for missing IDs.
- `add-recipe/page.tsx` — renders the `AddRecipePage` view.
- `error.tsx`, `not-found.tsx` — error boundary, 404. (No `loading.tsx` — see Skeletons below.)
- Recipe pages use `export const dynamic = 'force-dynamic'` because Redis reads don't go through `fetch` and would otherwise be frozen at build time.

### Views (`src/views/`)

Client components (`'use client'`) holding the interactive page UI: `HomePage`, `RecipeDetailPage`, `AddRecipePage`. The folder is deliberately **not** called `pages/` — Next would treat `src/pages` as the Pages Router.

- `RecipeDetailPage` takes `initialRecipe` and `relatedRecipes` props from the server page and handles read and edit mode inline (no separate edit route). The server page renders it with `key={recipe.id}` so edit state resets between recipes.
- `RecipeForm` is shared between create (`AddRecipePage`) and edit (`RecipeDetailPage`).
- **State:** `src/hooks/useRecipes.ts` manages the list (filter by `main`, debounced title search). Pass `initialRecipes` to start populated and skip the client fetch.
- **API client:** `src/services/api.ts` — `recipeApi` wraps `fetch` calls to `/api/*` for mutations and import. Mutation methods take `getToken` from Clerk's `useAuth()` and send `Authorization: Bearer <token>`.
- **Navigation:** use `next/link` / `useRouter` from `next/navigation`, with paths from `ROUTES` in `src/utils/navigation.ts`.
- Anything reading `localStorage` must run in an effect, not during render, to avoid hydration mismatches. Prefer a cookie when the server should render it (see Recent recipes).

### API routes (`src/app/api/`)

Next.js route handlers (`export async function GET/POST/PUT/DELETE`; dynamic `params` is a Promise):

- `api/recipes/route.ts` — `GET` (list) and `POST` (create).
- `api/recipe/[id]/route.ts` — `GET`, `PUT` (update-only, `xx`; 404 if missing), `DELETE`.
- `api/import-recipe/route.ts` — `POST`: accepts `{ url }` and imports in two steps (see AI / URL Import). Auth required. `jsdom` is listed in `serverExternalPackages` in `next.config.ts`.

Server data access goes through `src/utils/recipeFetcher.ts`: `fetchAllRecipes()` (Redis `SCAN` for `recipe:*` + `MGET`, validated against `RecipeSchema`, then sorted alphabetically by title via `sortRecipesByTitle()` in `src/utils/recipeSort.ts` — SCAN order is effectively random) and `fetchRecipeById()`. Both are wrapped in React `cache()` so `generateMetadata` and the page share one read. `getRelatedRecipes()` in `src/utils/relatedRecipes.ts` ranks related recipes by TF-IDF cosine similarity over title (weight 3), ingredient (1) and instruction (0.5) terms, plus a 0.15 bonus for the same `main`, with a 0.12 minimum score. Weights were tuned by comparing every recipe's top matches on the real collection — re-check them that way if you change anything.

### Data & Auth

- **Storage:** Upstash Redis (`@upstash/redis`). Keys use prefix `recipe:` followed by UUID. See `src/utils/redisClient.ts`.
- **Auth:** Clerk via `@clerk/nextjs` (Core 3). `src/proxy.ts` runs `clerkMiddleware()` (Next 16 renamed `middleware.ts` to `proxy.ts`). Use `<Show when="signed-in">` / `<Show when="signed-out">` — `SignedIn`/`SignedOut` were removed in Core 3 and throw. API routes verify the Bearer token with `verifyToken` from `@clerk/backend` in `src/utils/auth.ts`. Mutations (POST/PUT/DELETE) require auth; GET is public.
- **Validation:** Zod schemas in `src/utils/apiSchemas.ts` (`RecipeSchema`, `RecipeCreateSchema`, `RecipeUpdateSchema`) are shared between frontend types and API handlers. `unit` on ingredients is validated against the `STANDARD_UNITS` enum from `src/utils/constants.ts`.

### Key Types

`src/types/recipe.ts` defines the central `Recipe` interface: `{ id, title, imageUrl?: string | null, main, other: Ingredient[], instructions: string[] }`. `main` is the primary ingredient (used for filtering); `other` is an array of `{ name, quantity, unit? }`.

### RecipeForm props

`RecipeForm` is used in both create and edit flows. Key props:
- `onImportUrl?: (url: string) => Promise<Omit<Recipe, 'id'>>` — when provided, renders a URL import field above the title. On success it populates the form; the user reviews and saves manually. Only passed from `AddRecipePage`, not the edit flow.
- `hideFormButtons` / `formId` — used by the edit flow in `RecipeDetailPage` where the parent renders the action buttons externally.

### AI / URL Import

**Two steps.** (1) `importDirectly()` in the route: our server fetches the page (`safeFetchText`), extracts JSON-LD → Readability → raw text, and Claude adapts it — ~3–4s, ~0.1¢. (2) Only if that fails in a retryable way (blocked/HTTP error, timeout, too large, thin page, no recipe found, invalid output): `importRecipeFromWeb()` (`src/utils/importRecipeFromWeb.ts`) lets Claude read the URL itself with Anthropic's server-side `web_fetch_20260309`, and `web_search_20260209` only if the page itself fails — ~10–20s, ~0.5–1¢; handles `pause_turn`. Never retried: unsafe URLs, refusals, account problems, exhausted budget. When the recipe came from a different site than the one pasted, the response includes `importedFrom: { url, host }` and `RecipeForm` shows "this version came from …, check it before saving". Tested Dec 2026 on 9 sites: 9/9, median 4.4s, average ~0.3¢. Tests: `src/app/api/import-recipe/route.test.ts`.

`src/app/api/import-recipe/route.ts` uses the Anthropic SDK with **structured outputs** (`client.messages.parse` + `zodOutputFormat`) — the response must match `ClaudeRecipeOutputSchema`, whose `unit` is an enum of `STANDARD_UNITS`; the stricter `ExtractedRecipeSchema` then validates the result. Default model is `ANTHROPIC_MODEL` in `src/utils/constants.ts` (`claude-haiku-5-5`, overridable via the `ANTHROPIC_MODEL` env var), at `effort: 'low'`. Haiku 5.5 thinks by default and thinking counts toward `max_tokens`, hence the 16000 cap. A `stop_reason: "refusal"` is mapped to a 422. The system prompt uses `cache_control: ephemeral`; usage (incl. cache reads) is logged per import. Never send `temperature`/`top_p`/`top_k` or an assistant prefill — both return 400 on this model.

**Spending cap:** `src/utils/aiBudget.ts` computes each Claude response's real cost from its `usage` (per-model price table; unknown models are charged at the highest rate) and adds it to a per-month Redis counter (`ai-spend:anthropic:YYYY-MM`). Imports check `checkAiBudget()` before calling Claude and return 429 once the month reaches `ANTHROPIC_MONTHLY_BUDGET_USD` (default $2; `0` disables imports). Anthropic account problems (no credits, bad key) map to a 503 "temporarily unavailable" with a loud `ANTHROPIC ACCOUNT PROBLEM` log, not the generic retry message. Keep the Console balance prepaid with auto-reload off for a hard ceiling.

URL fetching goes through `safeFetchText` (`src/utils/safeFetch.ts`): http(s) on default ports only, DNS-resolves and rejects private/loopback/link-local addresses, re-validates every redirect hop, caps bodies at 3 MB. Imports are rate-limited to 10/hour per user (`@upstash/ratelimit`, prefix `ratelimit:import`).

The content pipeline tries three sources in order: (1) `findRecipeJsonLd()` scans `<script type="application/ld+json">` tags for a `@type: "Recipe"` node (direct or inside `@graph`); (2) `@mozilla/readability` text extraction; (3) raw HTML tag-stripping. Claude always runs regardless of source — its role is adaptation (flatten ingredient groups, simplify techniques, consolidate steps), not just extraction. `main` and `imageUrl` are intentionally omitted from Claude's output.

### AI recipe photos

`src/utils/recipeImage.ts` generates recipe photos with OpenAI (`gpt-image-2.6-flare` by default, overridable via `OPENAI_IMAGE_MODEL`; 1536×1024 WebP, ~$0.02 and ~8s each), uploads them to Vercel Blob under `recipe-images/` together with a 576×384 thumbnail (`<name>-thumb.webp`, ~20–25KB via `sharp`), and stores both as `imageUrl` / `thumbnailUrl` on the recipe. Cards and the edit preview use `thumbnailUrl` (falling back to `imageUrl`) and lazy-load; only the detail page loads the full photo. **Photos are only ever AI-generated** — there is no image URL field, `POST /api/recipes` ignores any client `imageUrl`/`thumbnailUrl`, and `PUT /api/recipe/:id` keeps the stored ones.

**Style consistency:** `buildImagePrompt()` = dish description + the shared `IMAGE_STYLE` constant, which pins camera angle, surface (light oak), vessel (matte off-white plate, or bowl for liquid dishes), light, grade, and props so only the food varies. If you change `IMAGE_STYLE`, run `npm run backfill:images -- --all` so existing photos match.

- **Automatic:** `POST /api/recipes` always schedules generation with `after()`, so saving isn't slowed down. `AddRecipePage` then navigates to `ROUTES.RECIPE_DETAIL_AWAITING_IMAGE(id)` (`?photo=generating`), and `RecipeDetailPage` polls `GET /api/recipe/:id` every 3s (up to ~1 min) and shows "Generating photo…" meanwhile.
- **Regenerate:** `POST /api/recipe/:id/image` (auth, 10/hour per user, prefix `ratelimit:image`), exposed as "Generate new photo" in `RecipeForm` via the `onRegenerateImage` prop (edit mode only, shown with a photo preview). It saves immediately, independent of the form's Save.
- **Backfill:** `npm run backfill:images` (`scripts/backfill-recipe-images.ts`, via `tsx` with `.env.local`) regenerates photos for recipes without an AI photo; `--all` does every recipe, `--dry-run` lists only, `--limit N` caps it. It writes previous image URLs to `scripts/backfill-output/` (gitignored) before changing anything. Note `.env.local` points at the production Redis.
- **Thumbnail backfill:** `npm run backfill:thumbnails` (`scripts/backfill-thumbnails.ts`) creates missing thumbnails from existing photos — no regeneration, no OpenAI cost; `--dry-run` lists only. Safe to re-run.
- `attachGeneratedImage()` re-reads the recipe after generating so concurrent edits aren't lost, never replaces a user-supplied image in automatic mode, cleans up the uploaded blob if the recipe disappeared, and deletes the previous image on regenerate **only** if it's one of ours (Blob `recipe-images/`).

### Button component

`Button` (`src/components/Button.tsx`) supports four variants: `primary` (emerald), `secondary` (stone), `danger` (red), `icon` (unstyled). **Padding is not included in any variant** — always pass it via `className` (e.g. `className="px-4 py-2"`). The `isLoading` prop replaces children with a spinner and "Processing…" text.

### RecipeDetailPage structure

`RecipeDetailPage` contains a private `RecipeReadView` sub-component (read-only display with 1×/2×/3× ingredient multiplier and share/copy-link button). When `isEditing` is true, it renders `RecipeForm` with `hideFormButtons` and `formId="recipe-edit-form"`; the parent renders Cancel/Save/Delete buttons outside the form, with the Save button wired via `form="recipe-edit-form"`.

### Skeletons (Skullet)

Loading states use [Skullet](https://skullet.lochie.me/docs), which renders the **real component with sample data** invisibly, measures it, and draws a skeleton in that exact shape — there are no hand-built skeleton components.

- `SkeletonProvider` (`src/components/SkeletonProvider.tsx`, client component) sets the app-wide look in the root layout: `mode="light"`, `theme={{ animation: 'none' }}`, `reveal={{ ...smart, hold: 400, enter: { translate: '0 8px' } }}` ("smart" reveal with a "rise" entrance). `hold: 400` keeps skeletons off normal loads, whose data lands ~80–140ms after the shell; the 150ms default caused a flash on phones.
- Pages wrap their async data in `<SkeletonSuspense id=… skeleton={<View …sampleData />}>` (see `src/app/page.tsx`, `src/app/recipe/[recipeId]/page.tsx`). Sample data lives in `src/utils/sampleRecipes.ts`; sample ids are `sample-*` and `recordRecentRecipe` ignores them, since the skeleton's effects really run.
- Don't wrap content whose *size* varies per visit in a remembered-shape `<Skeleton>` — a stale shape reserves space that then collapses. Render it on the server instead (as "Last Viewed" does via the cookie).
- `id` makes Skullet remember the real shape for repeat visits. Add `?skullet-debug` to a URL to see whether reveals move the page.

### Service worker (PWA)

`public/sw.js` (plain JS, no build step) is registered by `ServiceWorkerRegistrar` in the root layout, production only, as `/sw.js?v=<NEXT_PUBLIC_BUILD_ID>` — each deploy installs a new worker, which drops pages cached by older builds. Pages: stale-while-revalidate, then it posts `maaltyd:page-updated` so the registrar calls `router.refresh()`. `/_next/static`: cache-first (shared across builds so open pages survive a deploy). Clerk `/npm/` scripts: stale-while-revalidate (the dev instance serves them `no-store`). Blob photos: cache-first, capped. Never cached: non-GET, `/api/*`, RSC requests (`RSC` header / `_rsc`), `?photo=generating` pages, Clerk's session API. `next.config.ts` serves `/sw.js` with `Cache-Control: no-cache`. Tests in `src/serviceWorker.test.ts` run the file in a `vm` sandbox. If it ever needs disabling, deploy a `sw.js` that calls `self.registration.unregister()`.

### Pull to refresh

`PullToRefresh` (`src/components/PullToRefresh.tsx`) wraps the home page in `src/app/page.tsx` (outside `SkeletonSuspense`, so the skeleton's sample render doesn't get its own copy). Pulling down from the top past 70px and releasing calls `router.refresh()` in a transition, re-running the server component; the animated `CookingPotIcon` shows meanwhile. It's custom because iOS home-screen apps have no native pull-to-refresh and `globals.css` sets `overscroll-behavior: none`. Views that copy server props into state (`useRecipes`, `HomePage` recents) must re-sync when those props change, or a refresh is silently ignored.

### Animations

`motion` (formerly Framer Motion, imported as `motion/react`) is the animation library. Page transitions live in `src/components/PageTransition.tsx` (`LazyMotion` + `m.div` keyed by pathname): an enter-only slide whose direction comes from `useNavigationDirection`. There is no exit animation, because the App Router swaps route content before an `AnimatePresence` exit could play. `CookingPotIcon` (`src/components/CookingPotIcon.tsx`) is the pattern to follow for imperative animation: it uses `useAnimation()` controls driven by an `isAnimating` prop, with `motion.g` elements and named variant states (`normal` / `animate`). New animated icons should follow this same shape.

### Utility Patterns

- **Error handling:** `tryCatchAsync(fn, module, errorMessage?)` from `src/utils/errorHandling.ts` returns `[result, error]` tuples — used throughout pages and hooks instead of bare try/catch.
- **Logging:** `logger` from `src/utils/logger.ts` — logs are suppressed when `NODE_ENV === 'production'`; can be re-enabled at runtime via `localStorage.setItem('debug', 'true')`. Server-side uses `serverLogger` from `src/utils/serverLogger.ts`.
- **Recent recipes:** `src/utils/recentRecipes.ts` — last 5 viewed recipe IDs in the `recent-recipes` cookie (migrated from the old `localStorage` key on first write). `src/app/page.tsx` reads it with `cookies()` so "Last Viewed" is server-rendered with no layout jump; `HomePage` re-reads it after mount only to catch back-navigation to a cached render.

### Deployment

`vercel.json` pins `"framework": "nextjs"`. The app is light-only: `:root` in `globals.css` uses `color-scheme: light` and the stone-100 background, matching `background_color` (`#f5f5f4`) in `public/manifest.webmanifest`, so launching the installed PWA never flashes white or dark — keep them in sync. The app version shown in the footer comes from `package.json` via `NEXT_PUBLIC_APP_VERSION` (set in `next.config.ts`).

## Environment Variables

Required in `.env.local` for local development:
- `KV_REST_API_URL` / `KV_REST_API_TOKEN` — Upstash Redis
- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` — Clerk (frontend; read automatically by `ClerkProvider`)
- `CLERK_SECRET_KEY` — Clerk (backend JWT verification)
- `ANTHROPIC_API_KEY` — Anthropic API (URL import feature)
- `ANTHROPIC_MODEL` — (optional) override the default Claude model
- `ANTHROPIC_MONTHLY_BUDGET_USD` — (optional) monthly Claude spending cap, default 2
- `OPENAI_API_KEY` — OpenAI (recipe photo generation)
- `OPENAI_IMAGE_MODEL` — (optional) override the image model
- `BLOB_READ_WRITE_TOKEN` — Vercel Blob (generated photo storage)

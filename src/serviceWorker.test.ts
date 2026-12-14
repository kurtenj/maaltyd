// @vitest-environment node
/**
 * Runs public/sw.js in a sandbox with in-memory stand-ins for the browser's Cache Storage,
 * clients and network, and checks its routing and page caching behaviour.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ORIGIN = 'https://www.maaltyd.com';
const SOURCE = readFileSync('public/sw.js', 'utf8');

type Listener = (event: unknown) => void;

function createWorker(fetchImpl: (req: Request) => Promise<Response>) {
  const stores = new Map<string, Map<string, Response>>();
  const keyOf = (req: Request | string) => (typeof req === 'string' ? new URL(req, ORIGIN).href : req.url);
  const caches = {
    async open(name: string) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        match: async (req: Request | string) => store.get(keyOf(req))?.clone(),
        put: async (req: Request | string, res: Response) => void store.set(keyOf(req), res),
        keys: async () => [...store.keys()].map((k) => new Request(k)),
        delete: async (req: Request) => store.delete(keyOf(req)),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  const posted: unknown[] = [];
  const listeners: Record<string, Listener> = {};
  const self = {
    location: new URL(`${ORIGIN}/sw.js?v=build1`),
    addEventListener: (type: string, fn: Listener) => (listeners[type] = fn),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined, get: async () => ({ postMessage: (m: unknown) => posted.push(m) }) },
    __route: undefined as unknown as (req: Request) => string | null,
  };
  vm.runInNewContext(SOURCE, { self, caches, fetch: fetchImpl, URL, Response, Request, Promise, console });

  async function dispatch(request: Request) {
    let responded: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    listeners.fetch({
      request,
      clientId: 'c1',
      resultingClientId: 'c1',
      respondWith: (p: Promise<Response>) => (responded = p),
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    const response = responded ? await responded : undefined;
    await Promise.all(waits);
    return response;
  }

  return { route: (req: Request) => self.__route(req), dispatch, stores, posted };
}

/** A page navigation (Node won't construct mode: 'navigate' itself, browsers do). */
const nav = (path: string) => {
  const r = new Request(`${ORIGIN}${path}`);
  Object.defineProperty(r, 'mode', { value: 'navigate' });
  return r;
};

describe('service worker routing', () => {
  const { route } = createWorker(async () => new Response('x'));
  const req = (url: string, init: RequestInit & { destination?: string } = {}) => {
    const r = new Request(url, init);
    if (init.destination) Object.defineProperty(r, 'destination', { value: init.destination });
    return r;
  };

  it.each([
    ['home page', nav('/'), 'page'],
    ['recipe page', nav('/recipe/abc'), 'page'],
    ['app files', req(`${ORIGIN}/_next/static/chunks/app.js`), 'static'],
    ['recipe thumbnails', req('https://x.public.blob.vercel-storage.com/recipe-images/a-thumb.webp', { destination: 'image' }), 'image'],
    ['Clerk scripts', req('https://winning-serval-91.clerk.accounts.dev/npm/@clerk/clerk-js@6/dist/clerk.browser.js'), 'lib'],
  ])('caches %s', (_name, request, expected) => {
    expect(route(request)).toBe(expected);
  });

  it.each([
    ['API calls', req(`${ORIGIN}/api/recipes`)],
    ['writes', req(`${ORIGIN}/api/recipes`, { method: 'POST', body: '{}' })],
    ['React Server Component requests', req(`${ORIGIN}/recipe/abc`, { headers: { RSC: '1' } })],
    ['RSC prefetches by query', req(`${ORIGIN}/?_rsc=abc`)],
    ['a just-created recipe page', nav('/recipe/abc?photo=generating')],
    ["Clerk's session API", req('https://winning-serval-91.clerk.accounts.dev/v1/client')],
    ['other sites', req('https://example.com/script.js')],
  ])('never caches %s', (_name, request) => {
    expect(route(request)).toBeNull();
  });
});

/** Browsers mark same-origin responses as type "basic"; Node uses "default". */
const sameOrigin = (res: Response) => {
  Object.defineProperty(res, 'type', { value: 'basic' });
  return res;
};

describe('service worker pages', () => {
  let networkHtml: string;
  let fetchImpl: ReturnType<typeof vi.fn<(req: Request) => Promise<Response>>>;
  let worker: ReturnType<typeof createWorker>;

  beforeEach(() => {
    networkHtml = 'fresh v1';
    fetchImpl = vi.fn<(req: Request) => Promise<Response>>(async () => sameOrigin(new Response(networkHtml, { status: 200 })));
    worker = createWorker(fetchImpl);
  });

  it('fetches and saves a page the first time, without asking it to refresh', async () => {
    const res = await worker.dispatch(nav('/'));
    expect(await res!.text()).toBe('fresh v1');
    expect(worker.posted).toEqual([]);
  });

  it('serves the saved copy instantly, then saves the fresh one and tells the page to refresh', async () => {
    await worker.dispatch(nav('/'));
    networkHtml = 'fresh v2';

    const res = await worker.dispatch(nav('/'));
    expect(await res!.text()).toBe('fresh v1'); // instant, from the saved copy
    expect(worker.posted).toEqual([{ type: 'maaltyd:page-updated', path: '/' }]);

    const next = await worker.dispatch(nav('/'));
    expect(await next!.text()).toBe('fresh v2'); // the background refresh was saved
  });

  it('shows an offline page when there is no network and nothing saved', async () => {
    fetchImpl.mockRejectedValue(new TypeError('offline'));
    const res = await worker.dispatch(nav('/recipe/never-seen'));
    expect(await res!.text()).toContain("You're offline");
  });

  it('keeps serving a saved page while offline', async () => {
    await worker.dispatch(nav('/recipe/abc'));
    fetchImpl.mockRejectedValue(new TypeError('offline'));
    const res = await worker.dispatch(nav('/recipe/abc'));
    expect(await res!.text()).toBe('fresh v1');
  });

  it('does not save error pages', async () => {
    fetchImpl.mockResolvedValue(sameOrigin(new Response('boom', { status: 500 })));
    await worker.dispatch(nav('/'));
    expect(worker.stores.get('pages-build1')?.size ?? 0).toBe(0);
  });

  it('keys pages by path, so query strings share one saved copy', async () => {
    await worker.dispatch(nav('/?utm_source=x'));
    expect([...worker.stores.get('pages-build1')!.keys()]).toEqual([`${ORIGIN}/`]);
  });
});

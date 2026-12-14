import type { NextConfig } from 'next';
import { readFileSync } from 'fs';

const { version } = JSON.parse(readFileSync('./package.json', 'utf-8'));

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_APP_VERSION: version,
    // Versions the service worker (/sw.js?v=…) so each deploy installs a fresh one
    NEXT_PUBLIC_BUILD_ID: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? Date.now().toString(36),
  },
  async headers() {
    return [
      {
        // Phones must always check for a new worker rather than reuse a cached one
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, max-age=0' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ];
  },
  // jsdom uses dynamic requires that break when bundled; load it from node_modules at runtime
  serverExternalPackages: ['jsdom'],
};

export default nextConfig;

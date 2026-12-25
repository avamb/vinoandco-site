import { getViteConfig } from 'astro/config';

// Unit tests: the builder (builder/test) and the browser logic of the islands
// and the platform boundary (src/**/*.test.ts). Network is always mocked; no
// test may call the live platform (checkout/start creates real holds).
// Component tests opt into jsdom with a `@vitest-environment jsdom` comment.
// Astro's Vite config compiles .astro and .svelte files.
export default getViteConfig({
  resolve: process.env.VITEST ? { conditions: ['browser'] } : undefined,
  test: {
    include: ['builder/test/**/*.test.mjs', 'src/**/*.test.ts'],
    environment: 'node',
  },
});

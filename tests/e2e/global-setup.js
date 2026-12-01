/**
 * Vitest global setup for the `e2e` project: starts the real app (Vite + SvelteKit, same config as
 * `pnpm dev`) in-process on a free port, warms every route the e2e specs visit, and shares the base
 * URL with the specs through `provide('baseUrl', ...)`.
 *
 * Warming matters: on a cold dev server Vite may re-optimize dependencies the first time a route is
 * loaded, which reloads the page under test and makes the first spec flaky.
 */

import net from 'node:net';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROUTES = [
  '/json-validator',
  '/markdown-preview',
  '/diff-checker',
  '/agent-trajectory-viewer',
  '/stopwatch'
];

/** @returns {Promise<number>} */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * @param {import('vitest/node').TestProject} project
 */
export default async function setup(project) {
  const port = await freePort();
  const server = await createServer({
    logLevel: 'error',
    server: { host: '127.0.0.1', port, strictPort: true }
  });
  await server.listen();
  const baseUrl = `http://127.0.0.1:${port}`;

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    for (const route of ROUTES) {
      await page.goto(baseUrl + route, { waitUntil: 'networkidle' });
    }
  } finally {
    await browser.close();
  }

  // Cast: Vitest's provided-context keys are declared via TS module augmentation, which this
  // JS-only project doesn't use.
  /** @type {any} */ (project).provide('baseUrl', baseUrl);

  return async () => {
    await server.close();
  };
}

/**
 * End-to-end persistence specs: "close the window, come back, it's still there".
 *
 * Every "visit" is a brand-new browser process on the same temporary profile directory, so this is
 * a genuine close/reopen - something the in-page `client` Vitest project can't do. Waits are always
 * `expect.poll` on something observable, never a fixed sleep.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, inject, it } from 'vitest';
import { chromium } from 'playwright';

const BASE = /** @type {string} */ (/** @type {any} */ (inject)('baseUrl'));

const JSON_INPUT = 'textarea[placeholder="Paste your JSON here..."]';
const MARKDOWN_INPUT = 'textarea[placeholder="Type your markdown here..."]';
const CLOCK = /^\d{2}:\d{2}:\d{2}$/;

/** @type {string[]} */
const profiles = [];

afterEach(() => {
  for (const dir of profiles.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A fresh, empty browser profile (= a user who has never visited). */
function newProfile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dat-tools-e2e-'));
  profiles.push(dir);
  return dir;
}

/**
 * One visit: launches a new browser on `profile`, runs `fn`, then closes the whole browser.
 * @template T
 * @param {string} profile
 * @param {(page: import('playwright').Page) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function visit(profile, fn) {
  const context = await chromium.launchPersistentContext(profile, { headless: true });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    return await fn(page);
  } finally {
    await context.close();
  }
}

/**
 * Reads a tool's saved draft. Checks the database exists first: opening it here would create it
 * without the object store and break the app's own upgrade.
 * @param {import('playwright').Page} page
 * @param {string} tool
 * @returns {Promise<Record<string, any> | null>}
 */
function readDraft(page, tool) {
  return page.evaluate(async (toolName) => {
    const databases = await indexedDB.databases();
    if (!databases.some((d) => d.name === 'DatToolsDrafts')) return null;
    return new Promise((resolve) => {
      const open = indexedDB.open('DatToolsDrafts');
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('drafts')) return resolve(null);
        const get = db.transaction('drafts').objectStore('drafts').get(toolName);
        get.onsuccess = () => resolve(get.result?.data ?? null);
        get.onerror = () => resolve(null);
      };
    });
  }, tool);
}

/**
 * @param {import('playwright').Page} page
 * @param {string} route
 */
async function open(page, route) {
  // 'networkidle' (not a fixed sleep): the route's modules have loaded and the app has hydrated,
  // so clicks and fills below can't land on the prerendered, not-yet-interactive page.
  await page.goto(BASE + route, { waitUntil: 'networkidle' });
}

describe('JSON Validator', () => {
  it('shows the sample on a first visit, then restores edits and keeps Clear after a close/reopen', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await open(page, '/json-validator');
      await expect.poll(() => page.inputValue(JSON_INPUT)).not.toBe('');
      await page.fill(JSON_INPUT, '{"persisted": 42}');
      await expect
        .poll(async () => (await readDraft(page, 'json-validator'))?.input)
        .toBe('{"persisted": 42}');
    });

    await visit(profile, async (page) => {
      await open(page, '/json-validator');
      await expect.poll(() => page.inputValue(JSON_INPUT)).toBe('{"persisted": 42}');
      await page.getByRole('button', { name: 'Clear' }).click();
      await expect.poll(async () => (await readDraft(page, 'json-validator'))?.input).toBe('');
    });

    await visit(profile, async (page) => {
      await open(page, '/json-validator');
      // Before the restore lands the prerendered sample is showing, so this only passes once the
      // saved empty state has been applied - and would time out if the sample were re-injected.
      await expect.poll(() => page.inputValue(JSON_INPUT)).toBe('');
    });
  });

  it('keeps the Wrap setting off after a close/reopen', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await open(page, '/json-validator');
      const wrap = page.getByRole('button', { name: 'Wrap', exact: true });
      await expect.poll(() => wrap.getAttribute('aria-pressed')).toBe('true');
      await wrap.click();
      await expect.poll(() => wrap.getAttribute('aria-pressed')).toBe('false');
    });

    await visit(profile, async (page) => {
      await open(page, '/json-validator');
      const wrap = page.getByRole('button', { name: 'Wrap', exact: true });
      await expect.poll(() => wrap.getAttribute('aria-pressed')).toBe('false');
    });
  });

  it('saves an edit made immediately before the tab is closed', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await open(page, '/json-validator');
      await expect.poll(() => page.inputValue(JSON_INPUT)).not.toBe('');
      await page.fill(JSON_INPUT, '{"fast": true}');
      // Closed the way the tab's close button does it, well inside the 500 ms save debounce.
      const context = page.context();
      await page.close({ runBeforeUnload: true });
      // Closing a tab doesn't kill the browser, so give the flush's write the same chance to
      // commit: confirm it from a second page rather than racing `context.close()` against it.
      const other = await context.newPage();
      await open(other, '/json-validator');
      await expect
        .poll(async () => (await readDraft(other, 'json-validator'))?.input)
        .toBe('{"fast": true}');
    });

    await visit(profile, async (page) => {
      await open(page, '/json-validator');
      await expect.poll(() => page.inputValue(JSON_INPUT)).toBe('{"fast": true}');
    });
  });

  it('saves an edit made immediately before navigating away', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await open(page, '/json-validator');
      await expect.poll(() => page.inputValue(JSON_INPUT)).not.toBe('');
      await page.fill(JSON_INPUT, '{"navigated": true}');
      // A full (non-SPA) navigation inside the debounce window: `pagehide` alone fires too late
      // for an async IndexedDB write to commit, so this guards the `beforeunload` flush.
      await page.goto('about:blank');
      await open(page, '/json-validator');
      await expect.poll(() => page.inputValue(JSON_INPUT)).toBe('{"navigated": true}');
    });
  });
});

describe('Markdown Preview', () => {
  it('restores the text and renders it after a close/reopen', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await open(page, '/markdown-preview');
      await expect.poll(() => page.inputValue(MARKDOWN_INPUT)).not.toBe('');
      await page.fill(MARKDOWN_INPUT, '# Persisted heading\n\nbody text');
      await expect
        .poll(async () => (await readDraft(page, 'markdown-preview'))?.markdown)
        .toBe('# Persisted heading\n\nbody text');
    });

    await visit(profile, async (page) => {
      await open(page, '/markdown-preview');
      await expect
        .poll(() => page.inputValue(MARKDOWN_INPUT))
        .toBe('# Persisted heading\n\nbody text');
      await expect
        .poll(() => page.getByRole('heading', { name: 'Persisted heading', level: 1 }).count())
        .toBe(1);
    });
  });
});

describe('Diff Checker', () => {
  it('reopens in the diff view with both texts after a close/reopen', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await open(page, '/diff-checker');
      const textareas = page.locator('textarea');
      await expect.poll(() => textareas.count()).toBe(2);
      await textareas.nth(0).fill('alpha\nbeta');
      await textareas.nth(1).fill('alpha\ngamma');
      await page.getByRole('button', { name: 'Find Difference' }).click();
      await expect.poll(async () => (await readDraft(page, 'diff-checker'))?.mode).toBe('diff');
    });

    await visit(profile, async (page) => {
      await open(page, '/diff-checker');
      // Straight into the read-only diff view: no editors, the changed line is visible.
      await expect.poll(() => page.getByText('gamma').count()).toBeGreaterThan(0);
      await expect.poll(() => page.locator('textarea').count()).toBe(0);

      await page.getByRole('button', { name: 'Edit Texts' }).click();
      await expect
        .poll(() =>
          page
            .locator('textarea')
            .evaluateAll((els) => els.map((e) => /** @type {HTMLTextAreaElement} */ (e).value))
        )
        .toEqual(['alpha\nbeta', 'alpha\ngamma']);
    });
  });

  it('keeps the Wrap setting off after a close/reopen', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await open(page, '/diff-checker');
      const wrap = page.getByRole('button', { name: 'Wrap', exact: true }).first();
      await expect.poll(() => wrap.getAttribute('aria-pressed')).toBe('true');
      await wrap.click();
      await expect.poll(() => wrap.getAttribute('aria-pressed')).toBe('false');
    });

    await visit(profile, async (page) => {
      await open(page, '/diff-checker');
      const wrap = page.getByRole('button', { name: 'Wrap', exact: true }).first();
      await expect.poll(() => wrap.getAttribute('aria-pressed')).toBe('false');
    });
  });
});

describe('Agent Trajectory Viewer', () => {
  it('restores the loaded trajectory and the selected step, and "New JSON" discards it', async () => {
    const profile = newProfile();
    const steps = '[data-step-index]';

    await visit(profile, async (page) => {
      await open(page, '/agent-trajectory-viewer');
      await page.getByRole('button', { name: 'Load example' }).click();
      await expect.poll(() => page.locator(steps).count()).toBe(6);
      await page.locator('[data-step-index="3"]').first().click();
      await expect
        .poll(async () => (await readDraft(page, 'agent-trajectory-viewer'))?.selectedIndex)
        .toBe(3);
    });

    await visit(profile, async (page) => {
      await open(page, '/agent-trajectory-viewer');
      await expect.poll(() => page.locator(steps).count()).toBe(6);
      await expect
        .poll(async () => (await readDraft(page, 'agent-trajectory-viewer'))?.selectedIndex)
        .toBe(3);
      await page.getByRole('button', { name: 'New JSON' }).click();
      await expect.poll(async () => await readDraft(page, 'agent-trajectory-viewer')).toBeNull();
    });

    await visit(profile, async (page) => {
      await open(page, '/agent-trajectory-viewer');
      await expect.poll(() => page.getByRole('button', { name: 'Load example' }).count()).toBe(1);
      expect(await page.locator(steps).count()).toBe(0);
    });
  });
});

describe('Stopwatch', () => {
  /** @param {import('playwright').Page} page */
  const clock = (page) => page.getByRole('heading', { name: CLOCK });

  /**
   * Starts the stopwatch and waits until it has actually ticked past zero.
   * @param {import('playwright').Page} page
   */
  async function startAndTick(page) {
    await open(page, '/stopwatch');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect.poll(() => clock(page).innerText()).not.toBe('00:00:00');
  }

  it('resumes a paused session, with its laps, after a close/reopen', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await startAndTick(page);
      await page.getByRole('button', { name: 'Lap', exact: true }).click();
      await page.getByRole('button', { name: 'Pause', exact: true }).click();
      await expect.poll(() => page.getByRole('button', { name: 'Continue' }).count()).toBe(1);
    });

    await visit(profile, async (page) => {
      await open(page, '/stopwatch');
      await expect.poll(() => page.getByText('Resumed from a pause').count()).toBe(1);
      await expect.poll(() => page.getByRole('button', { name: 'Continue' }).count()).toBe(1);
      await expect.poll(() => page.getByText(/Lap 1:/).count()).toBe(1);
      expect(await clock(page).innerText()).not.toBe('00:00:00');
    });
  });

  it('recovers a running session from its autosave after a close/reopen', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await startAndTick(page);
      // A lap checkpoints immediately; the browser is then closed without ever pausing.
      await page.getByRole('button', { name: 'Lap', exact: true }).click();
      await expect.poll(() => page.getByText(/Lap 1:/).count()).toBe(1);
    });

    await visit(profile, async (page) => {
      await open(page, '/stopwatch');
      await expect.poll(() => page.getByText('Recovered from an autosave').count()).toBe(1);
      await expect.poll(() => page.getByText(/Lap 1:/).count()).toBe(1);
    });
  });

  it('keeps a stopped session as a record and clears the resume state', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      await startAndTick(page);
      await page.getByRole('button', { name: 'Stop', exact: true }).click();
      await expect
        .poll(() => page.getByRole('button', { name: 'Clear All Records' }).count())
        .toBe(1);
    });

    await visit(profile, async (page) => {
      await open(page, '/stopwatch');
      await expect
        .poll(() => page.getByRole('button', { name: 'Clear All Records' }).count())
        .toBe(1);
      expect(await page.getByText('No records yet').count()).toBe(0);
      expect(await page.getByText(/Resumed from a pause|Recovered from an autosave/).count()).toBe(
        0
      );
      expect(await page.getByRole('button', { name: 'Start', exact: true }).count()).toBe(1);
    });
  });
});

describe('Privacy', () => {
  it('makes no request to any other origin while editing', async () => {
    const profile = newProfile();

    await visit(profile, async (page) => {
      /** @type {string[]} */
      const external = [];
      page.on('request', (request) => {
        const url = request.url();
        if (!url.startsWith(BASE) && !url.startsWith('data:') && !url.startsWith('blob:')) {
          external.push(url);
        }
      });
      await open(page, '/json-validator');
      await expect.poll(() => page.inputValue(JSON_INPUT)).not.toBe('');
      await page.fill(JSON_INPUT, '{"secret": "nda"}');
      await expect
        .poll(async () => (await readDraft(page, 'json-validator'))?.input)
        .toBe('{"secret": "nda"}');
      expect(external).toEqual([]);
    });
  });
});

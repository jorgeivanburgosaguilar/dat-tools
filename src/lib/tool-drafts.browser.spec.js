import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadDraft, saveDraft, clearDraft, createDraftSaver } from './tool-drafts.js';

const TOOL = 'test-tool';

describe('tool-drafts', () => {
  beforeEach(async () => {
    await clearDraft(TOOL);
    await clearDraft('other-tool');
  });

  afterEach(async () => {
    vi.useRealTimers();
    await clearDraft(TOOL);
    await clearDraft('other-tool');
  });

  it('returns null when nothing has been saved', async () => {
    expect(await loadDraft(TOOL)).toBeNull();
  });

  it('round-trips a saved draft', async () => {
    await saveDraft(TOOL, { text: 'hello', n: 3 });
    expect(await loadDraft(TOOL)).toEqual({ text: 'hello', n: 3 });
  });

  it('keeps an empty string distinct from "no draft"', async () => {
    await saveDraft(TOOL, { text: '' });
    expect(await loadDraft(TOOL)).toEqual({ text: '' });
  });

  it('replaces the previous draft and keeps tools separate', async () => {
    await saveDraft(TOOL, { text: 'one' });
    await saveDraft('other-tool', { text: 'other' });
    await saveDraft(TOOL, { text: 'two' });
    expect(await loadDraft(TOOL)).toEqual({ text: 'two' });
    expect(await loadDraft('other-tool')).toEqual({ text: 'other' });
  });

  it('clears a draft', async () => {
    await saveDraft(TOOL, { text: 'x' });
    await clearDraft(TOOL);
    expect(await loadDraft(TOOL)).toBeNull();
  });

  it('stores multi-megabyte text', async () => {
    const big = 'a'.repeat(8 * 1024 * 1024);
    await saveDraft(TOOL, { text: big });
    const loaded = await loadDraft(TOOL);
    expect(loaded?.text.length).toBe(big.length);
  });

  describe('createDraftSaver', () => {
    it('writes only the latest value queued within the delay window', async () => {
      const saver = createDraftSaver(TOOL, 20);
      saver.schedule({ text: 'a' });
      saver.schedule({ text: 'b' });
      saver.schedule({ text: 'c' });
      await expect.poll(() => loadDraft(TOOL), { timeout: 3000 }).toEqual({ text: 'c' });
      saver.destroy();
    });

    it('does not write before the delay elapses', async () => {
      const saver = createDraftSaver(TOOL, 60_000);
      saver.schedule({ text: 'later' });
      expect(await loadDraft(TOOL)).toBeNull();
      saver.cancel();
      saver.destroy();
    });

    it('flush() writes immediately', async () => {
      const saver = createDraftSaver(TOOL, 60_000);
      saver.schedule({ text: 'now' });
      await saver.flush();
      expect(await loadDraft(TOOL)).toEqual({ text: 'now' });
      saver.destroy();
    });

    it('cancel() drops the queued value', async () => {
      const saver = createDraftSaver(TOOL, 60_000);
      saver.schedule({ text: 'dropped' });
      saver.cancel();
      await saver.flush();
      expect(await loadDraft(TOOL)).toBeNull();
      saver.destroy();
    });

    it('flushes pending data on beforeunload (full navigation away)', async () => {
      const saver = createDraftSaver(TOOL, 60_000);
      saver.schedule({ text: 'on-unload' });
      window.dispatchEvent(new Event('beforeunload'));
      await expect.poll(() => loadDraft(TOOL), { timeout: 3000 }).toEqual({ text: 'on-unload' });
      saver.destroy();
    });

    it('flushes pending data when the page is hidden', async () => {
      const saver = createDraftSaver(TOOL, 60_000);
      saver.schedule({ text: 'on-hide' });
      window.dispatchEvent(new Event('pagehide'));
      await expect.poll(() => loadDraft(TOOL), { timeout: 3000 }).toEqual({ text: 'on-hide' });
      saver.destroy();
    });
  });
});

import { describe, it, expect, afterEach, vi } from 'vitest';
import { copyText } from './clipboard.js';

describe('copyText', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // Drops any own-property override so the prototype's real `clipboard` getter shows again.
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('writes the exact text and reports success', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);

    await expect(copyText('exact\n  payload')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('exact\n  payload');
  });

  it('reports failure instead of throwing when permission is denied', async () => {
    const denied = new DOMException('denied', 'NotAllowedError');
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(denied);

    await expect(copyText('x')).resolves.toBe(false);
  });

  it('reports failure when the clipboard API is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });

    await expect(copyText('x')).resolves.toBe(false);
  });
});

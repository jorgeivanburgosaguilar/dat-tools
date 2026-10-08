/**
 * Writes text to the clipboard without ever throwing.
 * `navigator.clipboard` is missing on insecure origins (e.g. a self-hosted copy served over plain
 * HTTP on a LAN) and `writeText` rejects when permission is denied, so callers get a boolean to
 * show feedback with instead of an unhandled rejection.
 * @param {string} text
 * @returns {Promise<boolean>} Whether the text was copied.
 */
export async function copyText(text) {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

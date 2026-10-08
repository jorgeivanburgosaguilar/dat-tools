import DOMPurify from 'dompurify';

/**
 * Sanitizer for HTML that is rendered into the live document (Markdown preview, trajectory rich
 * text). DOMPurify removes script execution, but a plain `<img src="https://…">` is legal markup
 * and makes the browser request that URL the moment the node is inserted - leaking the viewer's
 * address and anything embedded in the URL. This wrapper additionally drops every resource
 * reference that would leave the page; only `data:`, `blob:` and relative (same-origin) URLs stay.
 *
 * It uses a dedicated DOMPurify instance, so the hook never affects the HTML-import converters
 * (`html-to-markdown.js` etc.), which must keep remote URLs to write them into Markdown text.
 */

const RESOURCE_ATTRS = ['src', 'srcset', 'poster', 'background'];

/** @type {ReturnType<typeof DOMPurify> | null} */
let purifier = null;

/**
 * @param {string} value
 * @returns {boolean} Whether loading this URL would stay on the page's own origin / inline data.
 */
function isLocalUrl(value) {
  const url = value.trim();
  if (url.startsWith('//')) return false;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return true; // relative
  return /^(data|blob):/i.test(url);
}

/** @param {string} srcset */
function isLocalSrcset(srcset) {
  return srcset
    .split(',')
    .map((candidate) => candidate.trim().split(/\s+/)[0])
    .filter(Boolean)
    .every(isLocalUrl);
}

/** @returns {ReturnType<typeof DOMPurify>} */
function getPurifier() {
  if (purifier) return purifier;
  purifier = DOMPurify(window);
  purifier.addHook('afterSanitizeAttributes', (node) => {
    for (const attr of RESOURCE_ATTRS) {
      const value = node.getAttribute?.(attr);
      if (value === null || value === undefined) continue;
      const allowed = attr === 'srcset' ? isLocalSrcset(value) : isLocalUrl(value);
      if (allowed) continue;
      node.removeAttribute(attr);
      if (node.tagName === 'IMG') {
        const alt = node.getAttribute('alt') ?? '';
        node.setAttribute('alt', `Blocked external image${alt ? `: ${alt}` : ''}`);
        node.setAttribute('data-blocked-resource', 'true');
      }
    }
    // Inline styles can pull in remote resources through url(…) / @import.
    const style = node.getAttribute?.('style');
    if (style && /url\s*\(|@import|image-set\s*\(/i.test(style)) node.removeAttribute('style');
  });
  return purifier;
}

/**
 * Sanitizes HTML for display. In an environment without a DOM (SSR / prerender) the input is
 * returned unchanged, matching how callers previously guarded on `DOMPurify.isSupported` - that
 * path only ever sees the app's own trusted default content.
 * @param {string} html
 * @param {import('dompurify').Config} [config]
 * @returns {string}
 */
export function sanitizeHtml(html, config = {}) {
  if (!DOMPurify.isSupported) return html;
  return String(getPurifier().sanitize(html, config));
}

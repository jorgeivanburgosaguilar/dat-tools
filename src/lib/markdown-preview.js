import { marked, Renderer } from 'marked';
import { sanitizeHtml } from './sanitize-html.js';

// marked's stock renderer, used to produce correctly escaped <pre><code> markup for fenced
// code blocks. Only the data-line attribute below is ours — escaping of the code body and
// the language class stays marked's job so it can't drift out of sync on upgrade.
const baseRenderer = new Renderer();

// Inline SVG data URI — no network request, renders entirely in the browser.
const EXAMPLE_IMAGE_SRC = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="200">` +
    `<rect width="700" height="200" fill="#bfdbfe"/>` +
    `<rect y="140" width="700" height="60" fill="#bbf7d0"/>` +
    `<polygon points="60,140 190,45 320,140" fill="#9ca3af"/>` +
    `<polygon points="230,140 390,20 550,140" fill="#6b7280"/>` +
    `<polygon points="450,140 570,65 690,140" fill="#9ca3af"/>` +
    `<circle cx="80" cy="42" r="24" fill="#fde68a"/>` +
    `</svg>`
)}`;

export const DEFAULT_CONTENT = `# Markdown Preview

> **Privacy-first:** Everything you type stays entirely in your browser — no data ever leaves your machine.

Write your markdown on the left and see the live preview update in real time on the right.

---

## Text Formatting

You can write **bold**, *italic*, ***bold and italic***, ~~strikethrough~~, and \`inline code\`.

## Links

Inline link: [SvelteKit Documentation](https://kit.svelte.dev)

Reference-style links keep source readable when you reuse the same URL: [Svelte][svelte-home] and [Vite][vite-home].

[svelte-home]: https://svelte.dev
[vite-home]: https://vite.dev

## Images

![A mountain landscape](${EXAMPLE_IMAGE_SRC})

*Images render inline — paste any URL or local path.*

## Blockquotes

> "The best way to predict the future is to invent it."
> — Alan Kay

Quotes nest too:

> Outer context
>
> > Inner quote — useful for threading conversations or citing sources.

## Lists

**Unordered:**
- Item one
- Item two
  - Nested item
  - Another nested item
- Item three

**Ordered:**
1. First step
2. Second step
3. Third step

**Task list:**
- [x] Create the editor
- [x] Add live preview
- [x] Copy rendered HTML
- [ ] Add syntax highlighting
- [ ] PDF export

## Code

Inline: prefer \`const\` over \`var\`, and \`===\` over \`==\`.

\`\`\`javascript
async function fetchUser(id) {
  const res = await fetch(\`/api/users/\${id}\`)
  if (!res.ok) throw new Error(\`HTTP \${res.status}\`)
  return res.json()
}
\`\`\`

\`\`\`bash
# Install and run
pnpm install
pnpm dev
\`\`\`

\`\`\`json
{
  "name": "my-project",
  "version": "1.0.0",
  "private": true
}
\`\`\`

\`\`\`html
<div class="card">
  <p>Raw HTML inside a fence stays literal text — it isn't rendered.</p>
</div>
\`\`\`

## Tables

| Language   | Released | Typing   | Primary use          |
| ---------- | -------- | -------- | -------------------- |
| JavaScript | 1995     | Dynamic  | Web, Node.js         |
| Python     | 1991     | Dynamic  | Data, scripting      |
| Rust       | 2010     | Static   | Systems, WebAssembly |
| Go         | 2009     | Static   | Backend, CLI tools   |
| TypeScript | 2012     | Static   | Web, Node.js         |

## HTML Embeds

Markdown passes raw HTML through — handy for elements with no markdown equivalent:

<details>
<summary>Click to expand a collapsible section</summary>

Hidden content revealed on click. Great for FAQs or long explanations in technical docs.

</details>

Keyboard shortcuts: <kbd>Ctrl</kbd> + <kbd>S</kbd> to save, <kbd>Ctrl</kbd> + <kbd>Z</kbd> to undo.

---

*Clear this content and start writing — your work stays private.*
`;

/**
 * Returns a data-line attribute string for a token.
 * Accepts any so the custom _lineStart property doesn't cause type errors.
 * @param {any} token
 * @returns {string}
 */
function dataLine(token) {
  return `data-line="${token._lineStart ?? ''}"`;
}

// One-time renderer setup: block elements get a data-line attribute so the
// scroll sync can find the element that corresponds to the keyboard cursor.
// The _lineStart property is added to each token by renderMarkdown() before
// calling marked.parser(), so it is always present when these functions run.
marked.use({
  renderer: {
    heading(token) {
      const text = this.parser.parseInline(token.tokens);
      return `<h${token.depth} ${dataLine(token)}>${text}</h${token.depth}>\n`;
    },
    paragraph(token) {
      const text = this.parser.parseInline(token.tokens);
      return `<p ${dataLine(token)}>${text}</p>\n`;
    },
    code(token) {
      // Delegate to marked's stock code renderer for correct escaping of the code body and
      // the language class (see baseRenderer above), then inject our data-line attribute.
      return baseRenderer.code(token).replace('<pre>', `<pre ${dataLine(token)}>`);
    },
    blockquote(token) {
      const body = this.parser.parse(token.tokens);
      return `<blockquote ${dataLine(token)}>\n${body}</blockquote>\n`;
    },
    table(token) {
      const headerCells = token.header
        .map((cell, i) => {
          const align = token.align[i] ? ` align="${token.align[i]}"` : '';
          return `<th${align}>${this.parser.parseInline(cell.tokens)}</th>`;
        })
        .join('');
      const rows = token.rows
        .map((row) => {
          const cells = row
            .map((cell, i) => {
              const align = token.align[i] ? ` align="${token.align[i]}"` : '';
              return `<td${align}>${this.parser.parseInline(cell.tokens)}</td>`;
            })
            .join('');
          return `<tr>${cells}</tr>`;
        })
        .join('\n');
      return (
        `<table ${dataLine(token)}>` +
        `<thead><tr>${headerCells}</tr></thead>` +
        `<tbody>\n${rows}\n</tbody></table>\n`
      );
    },
    hr(token) {
      return `<hr ${dataLine(token)}>\n`;
    },
    list(token) {
      return baseRenderer.list.call(this, token).replace(/^<(ul|ol)/, `<$1 ${dataLine(token)}`);
    },
    listitem(token) {
      return baseRenderer.listitem.call(this, token).replace(/^<li/, `<li ${dataLine(token)}`);
    }
  }
});

/** @param {{ raw?: string }} token */
function newlineCount(token) {
  return (token.raw?.match(/\n/g) ?? []).length;
}

/**
 * Stamps `_lineStart` on every block token, recursing into blockquotes and list items so nested
 * blocks get an accurate source line too (not just top-level ones).
 * @param {any[]} tokens
 * @param {number} startLine
 */
function annotateLines(tokens, startLine) {
  let line = startLine;
  for (const token of tokens) {
    token._lineStart = line;
    if (token.type === 'blockquote' && Array.isArray(token.tokens)) {
      annotateLines(token.tokens, line);
    } else if (token.type === 'list' && Array.isArray(token.items)) {
      let itemLine = line;
      for (const item of token.items) {
        item._lineStart = itemLine;
        if (Array.isArray(item.tokens)) annotateLines(item.tokens, itemLine);
        itemLine += newlineCount(item);
      }
    }
    line += newlineCount(token);
  }
}

/**
 * Parse markdown to sanitized HTML. DOMPurify is imported statically. During SSR/
 * prerendering there is no `window` global at all, so DOMPurify.isSupported is false
 * and sanitize() is never defined — that path only ever runs against this module's own
 * trusted DEFAULT_CONTENT, since real user input is entered and rendered entirely
 * client-side, where `window` always exists and sanitize() always runs.
 *
 * Tokens are annotated with _lineStart before parsing so the custom renderer can
 * embed data-line attributes used by the scroll sync feature.
 *
 * A leading zero-width character (e.g. a BOM some editors prepend to files) is stripped
 * before lexing, per marked's documented input caveat: https://github.com/markedjs/marked/issues/2139
 *
 * @param {string} markdown
 * @returns {string}
 */
export function renderMarkdown(markdown) {
  // Zero-width space, ZWNJ, ZWJ, LRM, RLM, BOM/ZWNBSP — written as escapes (not the
  // literal invisible characters) so the source stays legible; six distinct single-character
  // alternatives, not a combined grapheme cluster.
  // eslint-disable-next-line no-misleading-character-class
  const source = markdown.replace(/^[\u200b\u200c\u200d\u200e\u200f\ufeff]/, '');
  const tokens = marked.lexer(source);
  annotateLines(tokens, 1);
  const raw = /** @type {string} */ (marked.parser(tokens));
  // ADD_ATTR ensures data-line survives DOMPurify sanitization
  return sanitizeHtml(raw, { ADD_ATTR: ['data-line'] });
}

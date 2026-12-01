/**
 * Turns trajectory JSON text into a ready-to-display `TrajectoryLoadResult`: parse, normalize, then
 * prepare the syntax highlighter. Shared by the loader UI and by the viewer's "restore last session"
 * path so both go through exactly the same steps. Kept out of `agent-trajectory.js` because that
 * module is deliberately pure and DOM-free, while this one pulls in the highlighter's dynamic
 * import - so it must only ever be called from a click/drop handler or `onMount`, never from module
 * scope or an unconditional effect (SvelteKit's prerender pass).
 */

import { parseJson } from './json-parser.js';
import { normalizeTrajectory } from './agent-trajectory.js';
import { ensureHighlighter } from './syntax-highlight.js';

/**
 * @param {string} content - Trajectory JSON text.
 * @returns {Promise<
 *   { ok: true, result: import('./agent-trajectory.js').TrajectoryLoadResult } |
 *   { ok: false, reason: string }
 * >}
 */
export async function prepareTrajectory(content) {
  const parsed = parseJson(content);
  if (!parsed.success) return { ok: false, reason: parsed.errors[0]?.message ?? 'Invalid JSON' };

  const normalized = normalizeTrajectory(parsed.data);
  if (!normalized.ok) return { ok: false, reason: normalized.reason };

  // Syntax highlighting is an enhancement: if it can't load, show plain content.
  /** @type {Awaited<ReturnType<typeof ensureHighlighter>> | null} */
  let lowlight;
  try {
    lowlight = await ensureHighlighter();
  } catch {
    lowlight = null;
  }
  // `json` is the original text, so "Download JSON" never rewrites numbers or whitespace.
  return { ok: true, result: { trajectory: normalized, lowlight, json: content } };
}

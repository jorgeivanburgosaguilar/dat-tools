/**
 * localStorage persistence for a paused or autosaved stopwatch session.
 * Privacy-first: state never leaves the browser. Written when the user
 * pauses, and periodically as a rolling checkpoint while running (see
 * `reason` below) so a crash loses at most a few minutes of progress.
 * Stopping explicitly clears it since a stopped session is final.
 */

const STORAGE_KEY = 'dat-tools:stopwatch:paused-session';

/**
 * @typedef {Object} PausedSessionLap
 * @property {number} id - Sequential lap number
 * @property {number} startTimestamp - Wall-clock start of the lap segment
 * @property {number} endTimestamp - Wall-clock end of the lap segment
 * @property {number} elapsedMinutes - Lap duration in whole minutes
 */

/**
 * @typedef {Object} PausedSession
 * @property {number} elapsedTime - Elapsed time in milliseconds at the moment of pause
 * @property {number} sessionStartTime - Timestamp when the current session started
 * @property {PausedSessionLap[]} laps - Recorded laps for the current session
 * @property {number} lastLapElapsed - Elapsed time at the last recorded lap
 * @property {number} lastLapTimestamp - Wall-clock timestamp of the last recorded lap
 * @property {number} pausedAt - Wall-clock timestamp when the pause/autosave happened
 * @property {'pause'|'autosave'} [reason] - Why the snapshot was written; absent on older entries
 */

/**
 * Saves the current paused session so it can be restored on the next visit.
 * @param {PausedSession} session
 */
export function savePausedSession(session) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // localStorage unavailable (private browsing, disabled storage, etc.) - ignore
  }
}

/** @param {unknown} value */
const isNonNegativeNumber = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Validates parsed storage contents: parseable JSON of the wrong shape must not seed the timer
 * with undefined/NaN values. Returns null for anything unusable.
 * @param {any} value
 * @returns {PausedSession | null}
 */
function normalizeSession(value) {
  if (!value || typeof value !== 'object') return null;
  const { elapsedTime, sessionStartTime, lastLapElapsed, lastLapTimestamp, pausedAt } = value;
  if (
    !isNonNegativeNumber(elapsedTime) ||
    !isNonNegativeNumber(sessionStartTime) ||
    !isNonNegativeNumber(pausedAt)
  ) {
    return null;
  }
  return {
    elapsedTime,
    sessionStartTime,
    laps: Array.isArray(value.laps) ? value.laps : [],
    lastLapElapsed: isNonNegativeNumber(lastLapElapsed) ? lastLapElapsed : 0,
    lastLapTimestamp: isNonNegativeNumber(lastLapTimestamp) ? lastLapTimestamp : 0,
    pausedAt,
    reason: value.reason === 'autosave' ? 'autosave' : 'pause'
  };
}

/**
 * Loads a previously saved paused session, if one exists.
 * @returns {PausedSession | null}
 */
export function loadPausedSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return normalizeSession(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * Clears the saved paused session. Called when the user stops the stopwatch,
 * since stopping is final and nothing should be resumed afterwards.
 */
export function clearPausedSession() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

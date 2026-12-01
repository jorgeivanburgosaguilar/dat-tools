<script>
  import { onMount } from 'svelte';
  import DiffLayout from './DiffLayout.svelte';
  import TrajectoryLoader from './TrajectoryLoader.svelte';
  import TrajectoryStepList from './TrajectoryStepList.svelte';
  import TrajectoryStepDetail from './TrajectoryStepDetail.svelte';
  import PopoutSatelliteBar from './PopoutSatelliteBar.svelte';
  import TrajectoryInfo from './TrajectoryInfo.svelte';
  import { createPopoutSync } from '$lib/popout-sync.js';
  import {
    trajectoryStats,
    buildSearchIndex,
    filterSteps,
    countOccurrences
  } from '$lib/agent-trajectory.js';
  import { ensureHighlighter } from '$lib/syntax-highlight.js';
  import { prepareTrajectory } from '$lib/trajectory-load.js';
  import { loadDraft, clearDraft, createDraftSaver } from '$lib/tool-drafts.js';

  const TOOL = 'agent-trajectory-viewer';

  /**
   * @typedef {Object} AgentTrajectoryViewerProps
   * @property {(satellite: boolean, paneLabel?: string) => void} [onsatellite] - Fired once this
   *   window's role is known, so the route page can hide its "Back to Tools" header chrome in a
   *   satellite window and title the window/tab after the pane it's showing.
   */

  /** @type {AgentTrajectoryViewerProps} */
  let { onsatellite = () => {} } = $props();

  // Grouped into one $state object so `applyPatch` from `popout.js` can mutate it directly by key.
  // `trajectory` is shipped whole (see the dedicated $effect below) rather than recomputed by a
  // satellite, since it's the *source* data, not something pure to derive from anything smaller -
  // unlike Diff Checker's `diff`, nothing here has a non-deterministic recompute to avoid; this is
  // the same "ship data, not inputs" reasoning applied to a different kind of value. Both the
  // 'steps' and 'detail' satellites receive the full trajectory rather than a pane-specific slice
  // (the plan's original aspiration) because the sync engine's handshake always sends the whole
  // `shared` snapshot to whichever pane asks - splitting that would mean widening `popout-sync.js`
  // itself, which no other tool needs. Trajectory logs are modest JSON, not the multi-MB case that
  // would make this worth doing.
  let shared = $state({
    trajectory: /** @type {import('$lib/agent-trajectory.js').Trajectory | null} */ (null),
    selectedIndex: 0,
    matchOffsetInStep: 0,
    query: '',
    sourceFilter: 'all',
    toolFilter: 'all',
    issueFilter: /** @type {'all' | 'issues' | 'errors' | 'warnings'} */ ('all')
  });

  // Not structured-cloneable, so never part of `shared` - a satellite loads its own instance (see
  // the effect below).
  /** @type {import('$lib/syntax-highlight.js').Lowlight | null} */
  let lowlight = $state(null);
  let highlightLoading = $state(false);

  // The exact JSON that produced `shared.trajectory`, for "Download JSON" - owner-only local UI
  // state, same reasoning as `lowlight`: it's not part of the pop-out sync contract because the
  // download button only ever renders in the owner window's own `actions()` snippet, never in a
  // satellite (see `PopoutSatelliteBar`'s `actions` prop below, which passes `searchAndFilters`
  // only, not the full `actions()` snippet).
  let loadedJson = $state('');

  /** @type {HTMLInputElement | null} */
  let searchInputEl = $state(null);

  // --- Pop-out sync -----------------------------------------------------------------------------

  /** @type {ReturnType<typeof createPopoutSync> | null} */
  let sync = null;
  let syncReady = $state(false);
  // Set from `sync.isSatelliteRequest` as soon as `sync` exists - see popout-sync.js's doc comment
  // on why ownership checks must gate on this, not merely on `isSatellite`.
  let isSatelliteRequest = $state(false);

  /** Owner only: pane ids ('steps' | 'detail') currently confirmed popped out. */
  let poppedIds = $state(/** @type {string[]} */ ([]));
  /** Whether the owner's handshake reply has arrived and this window is showing just one pane. */
  let isSatellite = $state(false);
  /** Satellite only: which pane this window is showing. */
  let satellitePaneId = $state(/** @type {'steps' | 'detail' | null} */ (null));
  /** Satellite only: whether the owner window is currently reachable. */
  let connected = $state(false);
  let popoutBlockedHint = $state(false);

  let canSend = $derived(syncReady && (isSatelliteRequest ? isSatellite : true));
  let isOwnerWindow = $derived(syncReady && !isSatelliteRequest);
  let satellitePaneLabel = $derived(satellitePaneId === 'steps' ? 'Steps' : 'Detail');

  // Unlike the other three tools, neither synced value here is *editable* text tied to one
  // specific pane - the step list and the detail view are both read-only displays over the same
  // shared selection/search state. Only the window currently hosting the Steps pane ever renders
  // the controls that write `selectedIndex`/`query`/the filters (the search box and the step list
  // itself both live inside the Steps pane's own markup), so a plain `canSend` gate is enough:
  // the other window's own effect, if it fires at all, only ever re-broadcasts a value it just
  // *received* - which `applyPatch`'s `===` skip already turns into a no-op, without needing a
  // `hostsPane()`-style per-pane write guard the way Markdown/JSON/Diff's *editable* panes do.
  $effect(() => {
    if (!isOwnerWindow) return;
    sync?.send({ trajectory: shared.trajectory });
  });
  $effect(() => {
    if (!canSend) return;
    sync?.send({
      selectedIndex: shared.selectedIndex,
      matchOffsetInStep: shared.matchOffsetInStep,
      query: shared.query,
      sourceFilter: shared.sourceFilter,
      toolFilter: shared.toolFilter,
      issueFilter: shared.issueFilter
    });
  });

  // A satellite needs its own highlighter instance for TrajectoryStepDetail's code blocks -
  // `lowlight` isn't structured-cloneable, so it can never be part of `shared`. Only ever runs
  // post-handshake in a real browser, never during SvelteKit's prerender pass.
  $effect(() => {
    if (!isSatellite || !shared.trajectory || lowlight || highlightLoading) return;
    highlightLoading = true;
    ensureHighlighter()
      .then((instance) => {
        lowlight = instance;
      })
      .finally(() => {
        highlightLoading = false;
      });
  });

  // --- Draft persistence (IndexedDB, this browser only) -------------------------------------------
  // Only the owner window loads/saves: it's the one that holds `loadedJson` (the exact text that
  // produced the trajectory). The draft is that text plus the selection/search/filters, and only
  // exists while a trajectory is loaded; `reset()` discards it. `draftRestored` keeps the empty
  // initial state from being treated as "nothing to keep" before the async load resolves.
  const saver = createDraftSaver(TOOL);
  let draftRestored = $state(false);

  $effect(() => {
    if (!isOwnerWindow || !draftRestored || !loadedJson) return;
    saver.schedule({
      json: loadedJson,
      selectedIndex: shared.selectedIndex,
      query: shared.query,
      sourceFilter: shared.sourceFilter,
      toolFilter: shared.toolFilter,
      issueFilter: shared.issueFilter
    });
  });

  /**
   * Restores the last loaded trajectory and the view state around it. Runs from `onMount` (post-
   * hydration), so the highlighter's dynamic import is safe here.
   * @param {Record<string, any> | null} draft
   * @returns {Promise<boolean>} Whether the draft was usable.
   */
  async function restoreDraft(draft) {
    if (typeof draft?.json !== 'string' || !draft.json) return false;
    const prepared = await prepareTrajectory(draft.json);
    if (!prepared.ok) return false;
    // The user loaded something themselves while this was in flight - theirs wins.
    if (shared.trajectory) return true;
    handleLoad(prepared.result);
    const lastStep = prepared.result.trajectory.steps.length - 1;
    if (Number.isInteger(draft.selectedIndex)) {
      shared.selectedIndex = Math.min(Math.max(draft.selectedIndex, 0), Math.max(lastStep, 0));
    }
    if (typeof draft.query === 'string') shared.query = draft.query;
    if (typeof draft.sourceFilter === 'string') shared.sourceFilter = draft.sourceFilter;
    if (typeof draft.toolFilter === 'string') shared.toolFilter = draft.toolFilter;
    if (['all', 'issues', 'errors', 'warnings'].includes(draft.issueFilter)) {
      shared.issueFilter = draft.issueFilter;
    }
    return true;
  }

  onMount(() => {
    sync = createPopoutSync({
      tool: TOOL,
      shared,
      callbacks: {
        onSatelliteReady: (paneId) => {
          isSatellite = true;
          satellitePaneId = /** @type {'steps' | 'detail'} */ (paneId);
          onsatellite(true, paneId === 'steps' ? 'Steps' : 'Detail');
        },
        onConnectionChange: (value) => {
          connected = value;
        },
        onOwnerPoppedChange: (ids) => {
          poppedIds = ids;
        },
        onPopoutBlocked: () => {
          popoutBlockedHint = true;
          setTimeout(() => (popoutBlockedHint = false), 4000);
        }
      }
    });
    isSatelliteRequest = sync.isSatelliteRequest;
    syncReady = true;

    let active = true;
    if (!sync.isSatelliteRequest) {
      loadDraft(TOOL)
        .then((draft) => (draft ? restoreDraft(draft) : true))
        .then((usable) => {
          // An unreadable draft (e.g. saved by an older schema) is dropped rather than retried forever.
          if (!usable) clearDraft(TOOL);
        })
        .catch(() => clearDraft(TOOL))
        .finally(() => {
          if (active) draftRestored = true;
        });
    }

    return () => {
      active = false;
      saver.destroy();
      sync?.destroy();
    };
  });

  // .by(() => ...) rather than bare $derived(...) for anything beyond a trivial expression -
  // matches DiffChecker.svelte's convention, and keeps narrowing on `shared.trajectory` (a
  // nullable $state property) working as plain TS control flow inside a real function body. Pure
  // functions of `shared.*`, so both the owner and either satellite compute identical results
  // independently - nothing beyond `trajectory`/`selectedIndex`/`query`/the filters ever needs to
  // travel over the channel.
  let stats = $derived.by(() => (shared.trajectory ? trajectoryStats(shared.trajectory) : null));
  let searchIndex = $derived.by(() =>
    shared.trajectory ? buildSearchIndex(shared.trajectory.steps) : []
  );
  let visibleIndices = $derived.by(() =>
    shared.trajectory
      ? filterSteps(shared.trajectory.steps, searchIndex, {
          query: shared.query,
          source: shared.sourceFilter,
          tool: shared.toolFilter,
          issueFilter: shared.issueFilter
        })
      : []
  );
  // If a filter change hides the currently-selected step, the *effective* selection follows to
  // the first still-visible one, without ever writing back into `shared.selectedIndex` itself -
  // clicking a row or pressing j/k always sets the real selection directly, so there's no derived-
  // vs-effect tug-of-war over who owns it.
  let effectiveSelectedIndex = $derived.by(() =>
    visibleIndices.includes(shared.selectedIndex)
      ? shared.selectedIndex
      : (visibleIndices[0] ?? shared.selectedIndex)
  );
  let selectedStep = $derived.by(() => shared.trajectory?.steps[effectiveSelectedIndex] ?? null);

  let issueIndices = $derived.by(() => {
    if (!shared.trajectory) return [];
    return visibleIndices.filter((idx) => {
      const step = shared.trajectory?.steps[idx];
      return step?.level === 'err' || step?.level === 'warn';
    });
  });

  function jumpToNextIssue() {
    if (issueIndices.length === 0) return;
    const current = effectiveSelectedIndex;
    const next = issueIndices.find((idx) => idx > current);
    shared.selectedIndex = next !== undefined ? next : issueIndices[0];
    shared.matchOffsetInStep = 0;
  }

  // "Findings" are individual keyword occurrences, not just matching steps - a step with the
  // query showing up 3 times counts as 3 findings. Counted from `searchIndex`, the same haystack
  // `filterSteps()` already searches, which deliberately excludes a step's Raw JSON view (see
  // `buildSearchIndex()`'s doc comment) since it's a full re-serialization of the step and would
  // otherwise double-count every match. Raw JSON still gets highlighted when expanded (`applyHighlight`
  // in TrajectoryStepDetail.svelte covers the whole rendered step), it's just never a place Next/Prev
  // stops - see that component's own doc comment on `data-search-scope="raw"`.
  let stepMatchCounts = $derived.by(() => {
    const q = shared.query.trim().toLowerCase();
    if (!q) return [];
    return visibleIndices.map((idx) => countOccurrences(searchIndex[idx] ?? '', q));
  });
  let matchCount = $derived(stepMatchCounts.reduce((a, b) => a + b, 0));

  // Which occurrence *within the currently-selected step* is focused. Reset to 0 by every state
  // change that isn't Next/Prev itself (a fresh query, a manually-picked step, "Next issue") - see
  // the effect below and the `onselect`/`jumpToNextIssue` call sites - so those always land on
  // that step's first match rather than some stale offset left over from earlier navigation.

  $effect(() => {
    shared.query;
    shared.matchOffsetInStep = 0;
  });

  let matchPosition = $derived.by(() => {
    if (matchCount === 0) return 0;
    const pos = visibleIndices.indexOf(effectiveSelectedIndex);
    if (pos === -1) return 0;
    const before = stepMatchCounts.slice(0, pos).reduce((a, b) => a + b, 0);
    const clampedOffset = Math.min(shared.matchOffsetInStep, Math.max(stepMatchCounts[pos] - 1, 0));
    return before + clampedOffset + 1;
  });

  function goToNextMatch() {
    if (matchCount === 0) return;
    const pos = visibleIndices.indexOf(effectiveSelectedIndex);
    const current = pos === -1 ? 0 : pos;
    if (shared.matchOffsetInStep + 1 < stepMatchCounts[current]) {
      shared.matchOffsetInStep += 1;
      return;
    }
    const next = (current + 1) % visibleIndices.length;
    shared.matchOffsetInStep = 0;
    shared.selectedIndex = visibleIndices[next];
  }

  function goToPreviousMatch() {
    if (matchCount === 0) return;
    const pos = visibleIndices.indexOf(effectiveSelectedIndex);
    const current = pos === -1 ? 0 : pos;
    if (shared.matchOffsetInStep > 0) {
      shared.matchOffsetInStep -= 1;
      return;
    }
    const prev = (current - 1 + visibleIndices.length) % visibleIndices.length;
    shared.matchOffsetInStep = Math.max(stepMatchCounts[prev] - 1, 0);
    shared.selectedIndex = visibleIndices[prev];
  }

  /** @param {KeyboardEvent} e */
  function onSearchKeydown(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (e.shiftKey) goToPreviousMatch();
    else goToNextMatch();
  }

  /** @param {KeyboardEvent} e */
  function onWindowKeydown(e) {
    // Guard on `searchInputEl` existing first - a Detail-only satellite window renders no search
    // box at all, so there's nothing to focus and '/' should fall through untouched.
    if (!searchInputEl || e.key !== '/' || document.activeElement === searchInputEl) return;
    const tag = document.activeElement?.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea') return;
    e.preventDefault();
    searchInputEl.focus();
  }

  /** @param {import('$lib/agent-trajectory.js').TrajectoryLoadResult} result */
  function handleLoad(result) {
    shared.trajectory = result.trajectory;
    lowlight = result.lowlight;
    loadedJson = result.json;
    shared.selectedIndex = 0;
    shared.query = '';
    shared.sourceFilter = 'all';
    shared.toolFilter = 'all';
    shared.issueFilter = 'all';
  }

  function reset() {
    shared.trajectory = null;
    shared.selectedIndex = 0;
    lowlight = null;
    loadedJson = '';
    // Cancel first so a still-pending debounced save can't re-write what was just discarded.
    saver.cancel();
    clearDraft(TOOL);
  }

  // Saves exactly what's currently loaded, not a re-serialization of the normalized/derived
  // `Trajectory` (which would drop unknown fields folded into `metadata` and reorder keys) - so a
  // trajectory produced by "Import HTML Tool Calls" or "Import HTML Trajectory" can be downloaded
  // once and reloaded later without re-pasting or re-converting the original HTML.
  function downloadJson() {
    if (!loadedJson) return;
    const sessionId = shared.trajectory?.sessionId?.replace(/[^\w.-]+/g, '-');
    const filename = sessionId ? `trajectory-${sessionId}.json` : 'trajectory.json';
    const url = URL.createObjectURL(new Blob([loadedJson], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#snippet stepsPane()}
  <div class="flex h-full flex-col">
    <div class="border-b border-gray-200 px-3 py-2 dark:border-gray-700">
      <span
        class="text-[1em] font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400"
        >Steps</span
      >
    </div>
    <TrajectoryStepList
      steps={shared.trajectory?.steps ?? []}
      selectedIndex={effectiveSelectedIndex}
      {visibleIndices}
      query={shared.query}
      onselect={(i) => {
        shared.selectedIndex = i;
        shared.matchOffsetInStep = 0;
      }}
    />
  </div>
{/snippet}

{#snippet detailPane()}
  <div class="flex h-full flex-col">
    <div class="border-b border-gray-200 px-3 py-2 dark:border-gray-700">
      <span
        class="text-[1em] font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400"
        >Step Detail</span
      >
    </div>
    <TrajectoryStepDetail
      step={selectedStep}
      {lowlight}
      query={shared.query}
      matchOffset={shared.matchOffsetInStep}
    />
  </div>
{/snippet}

{#snippet searchAndFilters()}
  <input
    bind:this={searchInputEl}
    type="search"
    placeholder="Search steps..."
    bind:value={shared.query}
    onkeydown={onSearchKeydown}
    class="w-44 rounded border border-gray-200 bg-white px-2 py-1 text-[1em] text-gray-900 outline-none focus:border-blue-400 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
  />
  {#if shared.query.trim()}
    <div
      class="flex items-center gap-1 text-[1em] whitespace-nowrap text-gray-500 dark:text-gray-400"
    >
      <span class="font-mono tabular-nums" aria-live="polite">
        {matchCount > 0 ? `${matchPosition} / ${matchCount}` : 'No matches'}
      </span>
      <button
        type="button"
        onclick={goToPreviousMatch}
        disabled={matchCount === 0}
        title="Previous match (Shift+Enter)"
        aria-label="Previous matching step"
        class="rounded px-1.5 py-0.5 font-medium transition-colors {matchCount > 0
          ? 'hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-gray-700 dark:hover:text-gray-100'
          : 'cursor-not-allowed text-gray-300 dark:text-gray-600'}"
      >
        &uarr;
      </button>
      <button
        type="button"
        onclick={goToNextMatch}
        disabled={matchCount === 0}
        title="Next match (Enter)"
        aria-label="Next matching step"
        class="rounded px-1.5 py-0.5 font-medium transition-colors {matchCount > 0
          ? 'hover:bg-gray-100 hover:text-gray-900 dark:hover:bg-gray-700 dark:hover:text-gray-100'
          : 'cursor-not-allowed text-gray-300 dark:text-gray-600'}"
      >
        &darr;
      </button>
    </div>
  {/if}
  <select
    bind:value={shared.issueFilter}
    aria-label="Filter by issue"
    class="min-w-[8.5rem] rounded border border-gray-200 bg-white px-1.5 py-1 text-[1em] text-gray-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400"
  >
    <option value="all">All steps</option>
    <option value="issues">Warnings + errors</option>
    <option value="errors">Errors only</option>
    <option value="warnings">Warnings only</option>
  </select>
  <select
    bind:value={shared.sourceFilter}
    aria-label="Filter by source"
    class="min-w-[7rem] rounded border border-gray-200 bg-white px-1.5 py-1 text-[1em] text-gray-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400"
  >
    <option value="all">All sources</option>
    {#each Object.keys(stats?.bySource ?? {}) as source (source)}
      <option value={source}>{source}</option>
    {/each}
  </select>
  <select
    bind:value={shared.toolFilter}
    aria-label="Filter by tool"
    class="min-w-[6.5rem] rounded border border-gray-200 bg-white px-1.5 py-1 text-[1em] text-gray-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400"
  >
    <option value="all">All tools</option>
    {#each stats?.tools ?? [] as tool (tool)}
      <option value={tool}>{tool}</option>
    {/each}
  </select>
  <button
    type="button"
    onclick={jumpToNextIssue}
    disabled={issueIndices.length === 0}
    title="Jump to next warning or error step"
    class="rounded px-2 py-1 text-[1em] font-medium whitespace-nowrap transition-colors {issueIndices.length >
    0
      ? 'text-amber-600 hover:bg-amber-50 hover:text-amber-700 dark:text-amber-400 dark:hover:bg-amber-950/40'
      : 'cursor-not-allowed text-gray-300 dark:text-gray-600'}"
  >
    Next issue &darr;
  </button>
{/snippet}

{#snippet actions()}
  {#if popoutBlockedHint}
    <span class="text-[1em] text-red-500 dark:text-red-400">Pop-up blocked by the browser</span>
  {/if}
  {@render searchAndFilters()}
  <TrajectoryInfo trajectory={shared.trajectory} />
  <button
    onclick={downloadJson}
    class="rounded px-2 py-1 text-[1em] font-medium whitespace-nowrap text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
  >
    Download JSON
  </button>
  <button
    onclick={reset}
    class="rounded px-2 py-1 text-[1em] font-medium whitespace-nowrap text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
  >
    New JSON
  </button>
{/snippet}

{#snippet status()}
  {#if shared.trajectory}
    <span class="text-[1em]">
      Showing {visibleIndices.length} of {shared.trajectory.steps.length} steps
      {#if stats && stats.issueCount > 0}
        &middot;
        {#if stats.errorCount > 0}
          <span class="font-medium text-red-600 dark:text-red-400">
            {stats.errorCount}
            {stats.errorCount === 1 ? 'error' : 'errors'}
          </span>
        {/if}
        {#if stats.errorCount > 0 && stats.warningCount > 0}<span>, </span>{/if}
        {#if stats.warningCount > 0}
          <span class="font-medium text-amber-600 dark:text-amber-400">
            {stats.warningCount}
            {stats.warningCount === 1 ? 'warning' : 'warnings'}
          </span>
        {/if}
      {/if}
      {#if stats && stats.totals.length > 0}
        &middot;
        {#each stats.totals as t, i (t.key)}{i > 0 ? ' · ' : ''}{t.key}: {t.display}{/each}
      {/if}
    </span>
  {/if}
{/snippet}

{#if isSatellite}
  <div class="flex h-full flex-col">
    <PopoutSatelliteBar
      label={satellitePaneLabel}
      {connected}
      actions={satellitePaneId === 'steps' ? searchAndFilters : undefined}
      onreturn={() => sync?.returnHome()}
    />
    {#if !shared.trajectory}
      <!-- New JSON (which writes `trajectory`) is owner-only, so a satellite that outlives the
           owner's reset just waits rather than offering its own (nonexistent) loader. -->
      <p class="p-4 text-[1.125em] text-gray-500 dark:text-gray-400">
        Waiting for the main window to load a trajectory…
      </p>
    {:else if satellitePaneId === 'steps'}
      {@render stepsPane()}
    {:else}
      {@render detailPane()}
    {/if}
  </div>
{:else if !shared.trajectory}
  <TrajectoryLoader onload={handleLoad} />
{:else}
  <DiffLayout
    panes={[
      { id: 'detail', label: 'Detail', render: detailPane },
      { id: 'steps', label: 'Steps', render: stepsPane }
    ].filter((p) => !poppedIds.includes(p.id))}
    onpopout={(id) => sync?.requestPopout(id)}
    {actions}
    {status}
  />
{/if}

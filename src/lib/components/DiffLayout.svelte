<script>
  /**
   * Diff-owned layout for 2 or 3 panes, generalizing the two-pane `SplitView` used by the other
   * tools. `SplitView` itself stays untouched (JsonParser / MarkdownPreview only ever need two
   * panes with a simple swap), so this component owns its own segmented control, pane ordering
   * and resizable dividers instead of trying to grow `SplitView` into something it isn't used for
   * elsewhere.
   */

  import PopoutButton from './PopoutButton.svelte';

  /**
   * @typedef {Object} LayoutPane
   * @property {string} id - Stable key; also the focus-mode identity.
   * @property {string} label - Segmented-control label.
   * @property {import('svelte').Snippet} render
   */

  /**
   * @typedef {Object} DiffLayoutProps
   * @property {LayoutPane[]} panes - 2 or 3 entries. The parent is responsible for excluding any
   *   pane that's currently popped out into its own window - this component has no concept of that
   *   state, only of however many panes it's handed.
   * @property {import('svelte').Snippet} [primary] - Centered primary action.
   * @property {import('svelte').Snippet} [actions] - Right-aligned toolbar controls.
   * @property {import('svelte').Snippet} [status] - Status bar content.
   * @property {number} [minRatio] - Lower clamp for a pane's size fraction.
   * @property {(paneId: string) => void} [onpopout] - Pop a pane out into its own window. Omit to
   *   hide the pop-out controls entirely (e.g. when BroadcastChannel isn't supported).
   */

  /** @type {DiffLayoutProps} */
  let { panes, primary, actions, status, minRatio = 0.15, onpopout } = $props();

  // Pane-order permutations, keyed by pane count. Cycling through these is what "Swap" does;
  // for 3 panes it goes source-first -> reversed -> source-in-the-middle, per the layout the
  // Diff Checker asked for (Source / Original / Changed).
  const CYCLES = /** @type {Record<number, number[][]>} */ ({
    2: [
      [0, 1],
      [1, 0]
    ],
    3: [
      [0, 1, 2],
      [2, 1, 0],
      [1, 0, 2]
    ]
  });

  let layout = $state(/** @type {'horizontal' | 'vertical'} */ ('horizontal'));
  let focus = $state(/** @type {string | null} */ (null));
  let order = $state(0);

  /** @type {HTMLDivElement | null} */
  let panesEl = $state(null);
  let draggingIndex = $state(/** @type {number | null} */ (null));

  // A focus id from before a pane was removed (e.g. the Source pane toggled off) simply stops
  // matching here, so the view falls back to split with no reset logic needed.
  let focusedPane = $derived(panes.find((p) => p.id === focus) ?? null);

  let cycle = $derived(
    CYCLES[panes.length] ?? [panes.map((/** @type {unknown} */ _, /** @type {number} */ i) => i)]
  );
  let perm = $derived(cycle[order % cycle.length]);
  let displayPanes = $derived(perm.map((i) => panes[i]));

  /** @param {number} n */
  function equalSizes(n) {
    return Array.from({ length: n }, () => 1 / n);
  }

  // Kept in *pane order* (not display order) so a pane keeps its width across a Swap. Resets to
  // equal fractions automatically whenever the pane count changes, via this fallback rather than
  // an effect - any explicit drag write below always produces an array of the current length.
  let sizesState = $state(/** @type {number[]} */ ([]));
  let sizes = $derived(sizesState.length === panes.length ? sizesState : equalSizes(panes.length));
  let displaySizes = $derived(perm.map((i) => sizes[i]));

  /**
   * @param {PointerEvent} e
   * @param {number} d
   */
  function onDividerPointerDown(e, d) {
    e.preventDefault();
    draggingIndex = d;
    /** @type {HTMLElement} */ (e.currentTarget).setPointerCapture(e.pointerId);
  }

  /**
   * Drags the boundary between display panes `d` and `d+1` only - every other pane's size is
   * left untouched, so a middle divider never disturbs panes it doesn't border.
   * @param {PointerEvent} e
   * @param {number} d
   */
  function onDividerPointerMove(e, d) {
    if (draggingIndex !== d || !panesEl) return;
    const rect = panesEl.getBoundingClientRect();
    const fraction =
      layout === 'vertical'
        ? (e.clientY - rect.top) / rect.height
        : (e.clientX - rect.left) / rect.width;

    const prevBoundary = displaySizes.slice(0, d).reduce((a, b) => a + b, 0);
    const pairSpan = displaySizes[d] + displaySizes[d + 1];
    if (pairSpan <= 0) return;
    setBoundary(d, (fraction - prevBoundary) / pairSpan);
  }

  /**
   * Places the boundary between display panes `d` and `d+1` at `local` (0-1) of their combined
   * span, clamped so neither pane drops below `minRatio`. Shared by pointer drags and the keyboard.
   * @param {number} d
   * @param {number} local
   */
  function setBoundary(d, local) {
    const pairSpan = displaySizes[d] + displaySizes[d + 1];
    if (pairSpan <= 0) return;
    const minLocal = Math.min(0.5, minRatio / pairSpan);
    const clamped = Math.min(1 - minLocal, Math.max(minLocal, local));
    const newSizes = sizes.slice();
    newSizes[perm[d]] = clamped * pairSpan;
    newSizes[perm[d + 1]] = pairSpan - newSizes[perm[d]];
    sizesState = newSizes;
  }

  const KEY_STEP = 0.05;

  /**
   * @param {KeyboardEvent} e
   * @param {number} d
   */
  function onDividerKeydown(e, d) {
    const pairSpan = displaySizes[d] + displaySizes[d + 1];
    if (pairSpan <= 0) return;
    const local = displaySizes[d] / pairSpan;
    const [back, forward] =
      layout === 'vertical' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    if (e.key === back) setBoundary(d, local - KEY_STEP);
    else if (e.key === forward) setBoundary(d, local + KEY_STEP);
    else if (e.key === 'Home') setBoundary(d, 0);
    else if (e.key === 'End') setBoundary(d, 1);
    else return;
    e.preventDefault();
  }

  /** @param {number} d */
  function dividerPercent(d) {
    const pairSpan = displaySizes[d] + displaySizes[d + 1];
    return pairSpan > 0 ? Math.round((displaySizes[d] / pairSpan) * 100) : 50;
  }

  /** @param {PointerEvent} e */
  function onDividerPointerUp(e) {
    draggingIndex = null;
    const target = /** @type {HTMLElement} */ (e.currentTarget);
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
  }

  // A cancelled gesture (touch interrupted by the OS) or a lost capture never delivers pointerup.
  function onDividerPointerEnd() {
    draggingIndex = null;
  }

  /** @param {boolean} active */
  function segClass(active) {
    return active
      ? 'bg-gray-100 text-gray-900 dark:bg-gray-700 dark:text-gray-100'
      : 'text-gray-500 hover:bg-gray-50 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200';
  }

  let nextOrderTitle = $derived(
    `Show: ${cycle[(order + 1) % cycle.length].map((i) => panes[i]?.label).join(' · ')}`
  );
</script>

<div class="flex h-full flex-col">
  <!-- Toolbar: 3-column grid keeps the primary action centered regardless of how wide either side is -->
  <div
    class="grid shrink-0 grid-cols-1 items-center gap-2 border-b border-gray-200 px-3 py-2 md:grid-cols-[1fr_auto_1fr] md:gap-3 dark:border-gray-700"
  >
    <div class="flex flex-wrap items-center gap-2 md:gap-3">
      <div class="flex overflow-hidden rounded border border-gray-200 text-xs dark:border-gray-700">
        <button
          onclick={() => (focus = null)}
          class="px-2.5 py-1 font-medium transition-colors {segClass(focusedPane === null)}"
        >
          Split
        </button>
        {#each panes as pane (pane.id)}
          <button
            onclick={() => (focus = pane.id)}
            class="border-l border-gray-200 px-2.5 py-1 font-medium transition-colors dark:border-gray-700 {segClass(
              focusedPane?.id === pane.id
            )}"
          >
            {pane.label}
          </button>
        {/each}
      </div>

      {#if onpopout && panes.length > 1}
        <!-- One per pane, not per-pane-header, since a pane's own render() is an opaque snippet
             this component doesn't own the markup of. Hidden when only one pane remains - popping
             the last visible pane would leave this window empty. -->
        <div class="flex items-center gap-1">
          {#each panes as pane (pane.id)}
            <PopoutButton label={pane.label} onclick={() => onpopout(pane.id)} />
          {/each}
        </div>
      {/if}

      {#if focusedPane === null}
        <button
          onclick={() => (layout = layout === 'horizontal' ? 'vertical' : 'horizontal')}
          title={layout === 'horizontal'
            ? 'Switch to stacked layout'
            : 'Switch to side-by-side layout'}
          class="rounded border border-gray-200 px-2 py-1 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
        >
          {layout === 'horizontal' ? '↕ Stack' : '↔ Side by side'}
        </button>

        {#if panes.length > 1}
          <button
            onclick={() => (order = order + 1)}
            title={nextOrderTitle}
            class="rounded border border-gray-200 px-2 py-1 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:border-gray-700 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
          >
            {layout === 'horizontal' ? '⇄ Swap' : '⇅ Swap'}
          </button>
        {/if}
      {/if}
    </div>

    <div class="justify-self-start md:justify-self-center">
      {@render primary?.()}
    </div>

    <!-- `overflow-x-auto` + `[&>*]:shrink-0` so a wide toolbar (many filters/buttons) scrolls
         horizontally instead of the browser shrinking each control below its own text's natural
         width, which otherwise wraps button/label text onto multiple lines mid-word. -->
    <div
      class="flex flex-wrap items-center gap-1 justify-self-start md:flex-nowrap md:justify-self-end md:overflow-x-auto [&>*]:shrink-0"
    >
      {@render actions?.()}
    </div>
  </div>

  <!-- Panes container -->
  <div
    bind:this={panesEl}
    class="flex min-h-0 flex-1 {focusedPane === null && layout === 'vertical' ? 'flex-col' : ''}"
  >
    {#if focusedPane}
      <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {@render focusedPane.render()}
      </div>
    {:else}
      {#each displayPanes as pane, i (pane.id)}
        <div
          class="flex min-h-0 min-w-0 flex-col overflow-hidden"
          style="flex: {displaySizes[i]} 1 0%"
        >
          {@render pane.render()}
        </div>
        {#if i < displayPanes.length - 1}
          <!-- ARIA window-splitter pattern: a focusable separator operated by arrow keys. -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
          <div
            role="separator"
            aria-orientation={layout === 'horizontal' ? 'vertical' : 'horizontal'}
            aria-label="Resize panes"
            tabindex="0"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={dividerPercent(i)}
            onpointerdown={(e) => onDividerPointerDown(e, i)}
            onpointermove={(e) => onDividerPointerMove(e, i)}
            onpointerup={onDividerPointerUp}
            onpointercancel={onDividerPointerEnd}
            onlostpointercapture={onDividerPointerEnd}
            onkeydown={(e) => onDividerKeydown(e, i)}
            class="shrink-0 touch-none bg-gray-200 transition-colors outline-none hover:bg-blue-400 focus-visible:bg-blue-400 dark:bg-gray-700 dark:hover:bg-blue-500 dark:focus-visible:bg-blue-500
              {layout === 'horizontal' ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize'}
              {draggingIndex === i ? 'bg-blue-400 dark:bg-blue-500' : ''}"
          ></div>
        {/if}
      {/each}
    {/if}
  </div>

  {#if status}
    <div
      class="flex items-center gap-3 border-t border-gray-200 px-4 py-1.5 text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400"
    >
      {@render status()}
    </div>
  {/if}
</div>

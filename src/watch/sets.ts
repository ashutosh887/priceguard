/**
 * The watcher sets, named in one place.
 *
 * Five watchers ship, and seven places compose them: two blocks of `npm run replay`, two of the
 * site build, `watch:once`, the heal loop's diagnosis, and the held-out walk. Every one of those
 * was a hand-written array literal with nothing asserting they agreed, which was survivable with
 * two watchers and stops being survivable with four. The failure mode is silent and it is the
 * worst kind: a block whose column is missing measures a claim nobody made.
 *
 * ## Why names rather than a factory
 *
 * The obvious fix is `createWatchers(options)` returning ready-built instances. It is the wrong
 * fix here, because the sets differ for reasons that are *load-bearing* rather than accidental:
 *
 * - **Block 1 is frozen.** The pre-registered pair is the number registered before any of it was
 *   measured. A factory that helpfully added the newer watchers to it would quietly redefine the
 *   denominator the registration exists to protect.
 * - **`value-plausibility` is not schema-generic.** It reads `price`, `sku` and `retailer` by
 *   name, so on a foreign schema it cannot run at all, `watch:once` composes it separately,
 *   behind a row validator, and prints "did not run" instead of "plausible". A factory handing it
 *   opaque rows would produce a confident verdict about nothing.
 * - **Two of the five need rows from another snapshot**, through their own factory options: peer
 *   rows for the plausibility rule, the previous capture for the freshness rule. Those arrive from
 *   different places at every call site, the store, a chronology walk, a replay trial.
 *
 * So what is shared is the *membership decision*, and that is what this file holds. The sets are
 * declared here with the argument for each, and `tests/watcher-sets.test.ts` reads every watcher
 * array literal out of `src/` and fails unless it is one of them. A new combination is then a
 * deliberate entry in this file rather than a divergence nobody noticed.
 */

/** Every watcher this repo ships, in the order reports print them. */
export const WATCHER_NAMES = [
  'status-polling',
  'row-drift',
  'value-plausibility',
  'row-freshness',
  'row-expiry',
] as const;

export type WatcherName = (typeof WATCHER_NAMES)[number];

/**
 * The pre-registered pair: the naive status poller and the null-rate drift watcher.
 *
 * Block 1 of the replay, the held-out chronological walk, and the site's rendering of both. Frozen
 *, nothing built after 19 Aug 2026 belongs in a set scored against a number registered before it.
 */
export const PRE_REGISTERED_WATCHERS: readonly WatcherName[] = ['status-polling', 'row-drift'];

/**
 * The pair plus the value-plausibility signal.
 *
 * Block 2, where the claim is that the first two cannot see a wrong-but-populated value. Both are
 * present precisely so that claim is visible in the table rather than asserted beside it.
 */
export const VALUE_WATCHERS: readonly WatcherName[] = [
  'status-polling',
  'row-drift',
  'value-plausibility',
];

/**
 * The three that are generic over `DriftSchema`, and therefore the three `watch:once` can run on a
 * domain declared in a JSON file.
 *
 * `value-plausibility` is the omission and the reason this set exists: it is the one watcher that
 * reads field names, so it is composed at the call site behind a row validator and reports that it
 * did not run rather than reporting a verdict it could not have earned.
 *
 * `row-expiry` is also schema-generic but absent here, for a different stated reason: it judges
 * only schemas that declare an `expiryField`, and these sets score the price board, whose
 * built-in schema declares none. A schema file may declare one (`expiryField` in the JSON), and
 * `watch:once --schema <file>` composes the watcher itself when it does; the composition
 * decision sits with the caller, where the domain is actually known.
 */
export const SCHEMA_GENERIC_WATCHERS: readonly WatcherName[] = [
  'status-polling',
  'row-drift',
  'row-freshness',
];

/**
 * The four that were the full ship before the expiry signal arrived.
 *
 * Replay block 3, the site's break explorer and the site's proof page compose exactly these, and
 * all three were built and reported against the price board, whose schema declares no expiry
 * field. Widening them to five would put a permanently "not applicable" column into tables whose
 * denominators were already published; `row-expiry` instead gets its own block (block 4), where
 * beating all four of these on shapes that carry an expiry field is the gate. Frozen the way
 * block 1 is frozen: by the claims already made about its columns.
 */
export const PRICE_BOARD_WATCHERS: readonly WatcherName[] = [
  'status-polling',
  'row-drift',
  'value-plausibility',
  'row-freshness',
];

/**
 * All five. Block 4's composition, where four of them scoring zero *is* the result being reported.
 */
export const ALL_WATCHERS: readonly WatcherName[] = [...WATCHER_NAMES];

/**
 * Every combination any call site is allowed to build, by name.
 *
 * The guard the divergence test reads. An array literal in `src/` that is not one of these is
 * either a mistake or a new decision, and both should be made here rather than in a CLI.
 */
export const NAMED_WATCHER_SETS: Readonly<Record<string, readonly WatcherName[]>> = {
  PRE_REGISTERED_WATCHERS,
  VALUE_WATCHERS,
  SCHEMA_GENERIC_WATCHERS,
  PRICE_BOARD_WATCHERS,
  ALL_WATCHERS,
};

/**
 * The constructor each name is reached through, for the source scan.
 *
 * Kept beside the names so that renaming a watcher's factory and forgetting the set it belongs to
 * fails a test instead of quietly emptying the scan's view of the code.
 */
export const WATCHER_CONSTRUCTORS: Readonly<Record<string, WatcherName>> = {
  statusWatcher: 'status-polling',
  createDriftWatcher: 'row-drift',
  createPlausibilityWatcher: 'value-plausibility',
  createStalenessWatcher: 'row-freshness',
  createExpiryWatcher: 'row-expiry',
};

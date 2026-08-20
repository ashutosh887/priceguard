/**
 * The ledger, as the site is allowed to read it.
 *
 * MongoDB is load-bearing off the request path: Bright Data deletes batch results after 16 days
 * and judging runs into September, so the nights that define "normal" are ones the platform has
 * already thrown away. The archive holds them, and it holds an event per night watched and per
 * heal run.
 *
 * The site cannot reach any of that directly. A disqualifying preflight check walks the import
 * graph from `src/cli/site.ts` and fails if it lands under `src/archive/`, which is the property
 * that keeps a database off the build and off the request path. So the ledger arrives the same way
 * every capture does: as bytes committed to the repository, exported by
 * `npm run archive -- --events --json fixtures/ledger/events.json`.
 *
 * That is why the shape is declared here rather than imported from `src/archive/`. The export is a
 * file this module parses, not a type this module shares with the driver, and the check that keeps
 * them apart is worth more than the deduplication.
 */

/** The fields the page reads. An export carries more; anything unlisted is ignored. */
export interface LedgerEvent {
  kind: 'night' | 'heal';
  collectorId: string;
  night: string;
  recordedAt: string;
  /** night: what the watchers concluded. `quiet` when none of them fired. */
  classification?: string;
  rowCount?: number;
  /** heal: the gate it stopped at, what happened, and the thesis. */
  gate?: string;
  outcome?: string;
  collectorIdChanged?: boolean;
  pageLoads?: number;
  pageLoadsBasis?: string;
  trigger?: string;
}

export interface LedgerView {
  /** When the export was taken. Printed, so nobody reads the page as live. */
  exportedAt: string;
  events: readonly LedgerEvent[];
  nights: number;
  quietNights: number;
  heals: number;
  /** Heals after which the collector id was different. The whole thesis is that this is zero. */
  idChanged: number;
  /** Page loads the recorded heals billed, where the ledger measured rather than inferred them. */
  measuredPageLoads: number;
}

/** Parsed defensively: an export with an unexpected shape yields no view rather than a bad one. */
export function projectLedger(raw: unknown): LedgerView | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as { exportedAt?: unknown; events?: unknown };
  if (typeof record.exportedAt !== 'string' || !Array.isArray(record.events)) return null;

  const events = record.events.filter(
    (event): event is LedgerEvent =>
      typeof event === 'object' &&
      event !== null &&
      ((event as LedgerEvent).kind === 'night' || (event as LedgerEvent).kind === 'heal'),
  );
  if (events.length === 0) return null;

  const heals = events.filter((event) => event.kind === 'heal');
  return {
    exportedAt: record.exportedAt,
    events,
    nights: events.length - heals.length,
    quietNights: events.filter((e) => e.kind === 'night' && e.classification === 'quiet').length,
    heals: heals.length,
    idChanged: heals.filter((event) => event.collectorIdChanged === true).length,
    measuredPageLoads: heals
      .filter((event) => event.pageLoadsBasis === 'measured')
      .reduce((total, event) => total + (event.pageLoads ?? 0), 0),
  };
}

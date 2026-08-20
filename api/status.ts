/**
 * `GET /api/status`: what data the page is showing, and whether the archive is reachable.
 *
 * This answers 200 in every case that is not a broken function. It used to answer 503 whenever the
 * MongoDB connection failed, and the consequence was the opposite of informative: the page's client
 * script took its failure branch, hid the refresh control and threw an error toast at every single
 * visitor. An Atlas access list that had not been opened turned into a site that looked broken and
 * offered nobody a way to try anything.
 *
 * So an unreachable archive is a field, not a status code. `archive` says `ready`, `unavailable` or
 * `unconfigured`, `reason` says why in a sentence, and `source` says which store the numbers came
 * from: the archive, or the captures committed under `fixtures/live/` and bundled with this function.
 * Non-200 is reserved for this handler itself failing, which is a bug rather than a condition.
 *
 * The hour-long lock is a MongoDB document, not a cookie or an in-memory counter, which is the
 * point: a serverless function has no memory between calls and a per-visitor limit is not a limit at
 * all. One document, one clock, shared by everybody. It only exists on the archive path, because the
 * fixtures path reads files and spends nothing.
 */

export const config = { maxDuration: 15 };

export default async function handler(_request: unknown, response: ResponseLike): Promise<void> {
  try {
    // Imported inside the handler, not at module scope, so a failure to resolve or evaluate
    // anything in this graph comes back as JSON the page can read rather than as
    // FUNCTION_INVOCATION_FAILED, which tells a visitor nothing.
    const { readLiveStatus } = await import('../src/live/status.js');
    const status = await readLiveStatus();
    response.setHeader('cache-control', 'no-store');
    response.status(200).json(status);
  } catch (error) {
    // Only reachable if this function is itself broken: `readLiveStatus` falls back to the
    // committed captures rather than throwing when a store is missing.
    response.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'the status endpoint failed',
    });
  }
}

/** The subset of Vercel's response object this uses, so nothing is imported to describe it. */
interface ResponseLike {
  status(code: number): ResponseLike;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
}

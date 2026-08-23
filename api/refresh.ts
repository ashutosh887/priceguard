/**
 * `POST /api/refresh`: recompute the board, and return the board.
 *
 * What this does not do is scrape. A Bright Data run over the three collectors takes about two
 * minutes and a serverless function is capped at sixty seconds, so an endpoint that claimed to
 * scrape would time out halfway and leave a half-ingested night behind. Capturing stays where a
 * two-minute job belongs: `npm run capture`, and the nightly script. Neither path through here loads
 * a retailer page, so neither spends a Bright Data credit.
 *
 * What it does is make the page live against a store. On the archive path it takes an hour-long lock
 * in MongoDB and recomputes the board from the freshest snapshots the archive holds; Bright Data
 * deletes batch results after 16 days, so the archive is the only place those nights exist. On the
 * fallback path, when the cluster is unreachable or unconfigured, it recomputes from the captures
 * committed under `fixtures/live/` and bundled with this function. The reply says which one it used.
 *
 * The lock is global on purpose. A per-visitor limit is not a limit: one person with a loop is the
 * whole budget. It is only on the archive path, because the fallback reads files and protects
 * nothing by refusing.
 *
 * The reply carries the recomputed board, trimmed to what the grid draws, so the page can patch the
 * cells it already rendered. An endpoint that returned only counters made "refresh" a claim.
 */

export const config = { maxDuration: 60 };

export default async function handler(request: RequestLike, response: ResponseLike): Promise<void> {
  if (request.method !== 'POST') {
    response.status(405).json({ ok: false, error: 'POST only' });
    return;
  }

  try {
    // Imported inside the handler, not at module scope. A failure to resolve or evaluate anything
    // in this graph used to take the whole function down with FUNCTION_INVOCATION_FAILED, which
    // told a visitor nothing; now it comes back as JSON the page can put in a toast.
    const { refreshLive } = await import('../src/live/refresh.js');
    const result = await refreshLive();
    response.setHeader('cache-control', 'no-store');
    // Three answers, three codes. 429 for a refusal, because the caller did nothing wrong and the
    // hour is simply not up. 503 when neither store had a capture: that is this deployment's
    // problem, not the request's, and it is temporary by nature. 200 otherwise.
    response.status(statusFor(result)).json(result);
  } catch (error) {
    response.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : 'the refresh endpoint failed',
    });
  }
}

/** The status code each shape of answer deserves. */
function statusFor(result: { ok: boolean; reason?: string }): number {
  if (result.ok) return 200;
  return result.reason === 'no-captures' ? 503 : 429;
}

interface RequestLike {
  method?: string | undefined;
}

interface ResponseLike {
  status(code: number): ResponseLike;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
}

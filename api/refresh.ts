/**
 * `POST /api/refresh` — pull the newest captures the archive holds, at most once an hour.
 *
 * What this does not do is scrape. A Bright Data run over the three collectors takes about two
 * minutes and a serverless function is capped at sixty seconds, so an endpoint that claimed to
 * scrape would time out halfway and leave a half-ingested night behind. Capturing stays where a
 * two-minute job belongs: `npm run capture`, and the nightly script.
 *
 * What it does is make the page live against the store. It takes an hour-long lock in MongoDB,
 * recomputes the board from the freshest snapshots the archive holds, records the refresh as a
 * ledger event, and hands the numbers back. Bright Data deletes batch results after 16 days, so
 * the archive is the only place those nights exist.
 *
 * The lock is global on purpose. A per-visitor limit is not a limit: one person with a loop is the
 * whole budget.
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
    const { refreshFromArchive } = await import('../src/live/refresh.js');
    const result = await refreshFromArchive();
    response.setHeader('cache-control', 'no-store');
    // 429 rather than an error: the caller did nothing wrong, the hour is simply not up.
    response.status(result.ok ? 200 : 429).json(result);
  } catch (error) {
    response.status(503).json({
      ok: false,
      error: error instanceof Error ? error.message : 'the archive did not answer',
    });
  }
}

interface RequestLike {
  method?: string | undefined;
}

interface ResponseLike {
  status(code: number): ResponseLike;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
}

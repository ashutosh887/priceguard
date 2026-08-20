/**
 * `GET /api/status` — what the board is showing, and whether a refresh is allowed yet.
 *
 * The only live read on this site. Everything rendered at build time is a function of committed
 * files; this says how those files compare to what the archive holds right now, so a visitor can
 * tell whether they are looking at the newest data without spending anything to find out.
 *
 * The lock is a MongoDB document, not a cookie or an in-memory counter, which is the point: a
 * serverless function has no memory between calls and a per-visitor limit is not a limit at all.
 * One document, one clock, shared by everybody.
 */

export const config = { maxDuration: 15 };

export default async function handler(_request: unknown, response: ResponseLike): Promise<void> {
  try {
    const { readArchiveStatus } = await import('../src/live/status.js');
    const status = await readArchiveStatus();
    response.setHeader('cache-control', 'no-store');
    response.status(200).json(status);
  } catch (error) {
    response.status(503).json({
      ok: false,
      error: error instanceof Error ? error.message : 'the archive did not answer',
    });
  }
}

/** The subset of Vercel's response object this uses, so nothing is imported to describe it. */
interface ResponseLike {
  status(code: number): ResponseLike;
  json(body: unknown): void;
  setHeader(name: string, value: string): void;
}

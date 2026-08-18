/**
 * The local server: `node:http`, one route, no dependencies.
 *
 * The page is rebuilt on every request rather than served from memory. That is the demo's
 * final beat — the collector is healed, a new capture lands in the store, the buyer hits
 * refresh and the board is correct again — and it is also the only honest behaviour for a
 * board whose entire claim is that it shows you when its numbers were last confirmed.
 */

import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface BoardServerOptions {
  /** Builds the document. Called per request, so a fresh capture needs no restart. */
  page: () => Promise<string>;
  /** Where failures go. Defaults to stderr. */
  onError?: (error: unknown) => void;
}

export function createBoardServer(options: BoardServerOptions): Server {
  const report = options.onError ?? ((error: unknown) => process.stderr.write(`board: ${String(error)}\n`));

  return createServer((request, response) => {
    const url = request.url ?? '/';
    const path = url.split('?')[0] ?? '/';

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      send(response, 405, 'text/plain; charset=utf-8', 'Only GET.\n');
      return;
    }

    // The browser asks unprompted; answering "nothing here" beats a 404 in the log.
    if (path === '/favicon.ico') {
      response.writeHead(204, { 'cache-control': 'no-store' }).end();
      return;
    }

    if (path !== '/' && path !== '/index.html') {
      send(response, 404, 'text/plain; charset=utf-8', 'The board is at /.\n');
      return;
    }

    options
      .page()
      .then((html) => send(response, 200, 'text/html; charset=utf-8', html))
      .catch((error: unknown) => {
        report(error);
        send(
          response,
          500,
          'text/plain; charset=utf-8',
          // Never a half-rendered grid: a board that cannot be built says so in words.
          `The board could not be built.\n\n${error instanceof Error ? error.message : String(error)}\n`,
        );
      });
  });
}

/** Binds the server and returns the URL to open. */
export async function startBoardServer(
  options: BoardServerOptions & { host: string; port: number },
): Promise<{ server: Server; url: string }> {
  const server = createBoardServer(options);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo | null;
  const port = address?.port ?? options.port;
  return { server, url: `http://${formatHost(options.host)}:${port}/` };
}

function formatHost(host: string): string {
  if (host === '0.0.0.0' || host === '::') return 'localhost';
  return host.includes(':') ? `[${host}]` : host;
}

/**
 * `no-store` on every response.
 *
 * A cached copy of a price board is the exact failure this product exists to prevent: it
 * would show yesterday's grid with yesterday's confirmation times looking perfectly current.
 */
function send(
  response: ServerResponse,
  status: number,
  contentType: string,
  body: string,
): void {
  response.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

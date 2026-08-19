#!/usr/bin/env node
/**
 * `npm run heldout` — the detector against a break nobody here authored.
 *
 * Every other number in this repository is measured against a mutation we wrote. This one is
 * measured against Croma migrating its own product pages off a microdata template onto a JSON-LD
 * one, with the label counted out of the archived HTML. It costs zero Bright Data credits and
 * touches no network: the detector reads stored rows, and the rows were extracted once and
 * committed.
 *
 * This file is the CLI and nothing else — it loads, prints and exits. The score comes from
 * `heldOutReport()` in `summary.ts` and the text from `formatHeldOut()` in `format.ts`, both of
 * which the website also calls, so the page and the terminal cannot disagree about a number.
 */

import path from 'node:path';
import { parseArgs } from 'node:util';

import { formatHeldOut, formatHeldOutVerdict } from './format.js';
import { heldOutReport } from './summary.js';

const USAGE = `npm run heldout — score the detector against a real archived layout change

  Reads the committed held-out corpus under fixtures/heldout/ and walks it chronologically:
  Croma's own product pages either side of Croma's own platform migration, with the ground-truth
  label counted out of the archived HTML rather than assigned by anyone here.

  Offline. No API key, no network, zero Bright Data credits.

  Exits non-zero if the drift watcher stops beating status polling, or if its false-alarm rate on
  the pre-migration months goes over the ceiling. A corpus with no post-migration bucket prints
  INCOMPLETE rather than FAIL: there was no break in it to catch.

Options
  --help    print this and exit

See also
  fixtures/heldout/README.md      the corpus, the marker rule and every caveat
  npm run heldout:build           re-derive the corpus from the Internet Archive
`;

async function main(): Promise<number> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { help: { type: 'boolean', default: false } },
    strict: true,
  });
  if (values.help === true) {
    process.stdout.write(USAGE);
    return 0;
  }

  const repoRoot = process.cwd();
  const report = await heldOutReport(repoRoot);
  if (report.snapshotCount === 0) {
    process.stderr.write(
      `No held-out corpus under ${path.join(repoRoot, 'fixtures/heldout')}. Run npm run heldout:build.\n`,
    );
    return 2;
  }

  process.stdout.write(formatHeldOut(report));
  const verdict = formatHeldOutVerdict(report);
  if (report.gate.status === 'fail') {
    process.stderr.write(verdict);
    return 1;
  }
  process.stdout.write(verdict);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`heldout failed: ${(error as Error).message}\n`);
    process.exitCode = 2;
  });

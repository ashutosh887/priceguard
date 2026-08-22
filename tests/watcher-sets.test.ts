/**
 * The guard on watcher composition.
 *
 * Seven places in `src/` build a set of watchers, and until this file existed nothing checked that
 * they agreed. The failure mode is silent: a block that quietly loses a column reports a claim
 * nobody made, and a block that quietly gains one reports a number nobody registered.
 *
 * So every watcher array literal in `src/` is read out of the source and checked against the sets
 * declared in `src/watch/sets.ts`. Adding a fifth watcher, or wiring an existing one into one block
 * and forgetting its twin, fails here with the file that did it named.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  ALL_WATCHERS,
  NAMED_WATCHER_SETS,
  PRE_REGISTERED_WATCHERS,
  PRICE_BOARD_WATCHERS,
  SCHEMA_GENERIC_WATCHERS,
  VALUE_WATCHERS,
  WATCHER_CONSTRUCTORS,
  WATCHER_NAMES,
} from '../src/watch/sets.js';
import {
  createDriftWatcher,
  createExpiryWatcher,
  createPlausibilityWatcher,
  createStalenessWatcher,
  statusWatcher,
} from '../src/watch/index.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      found.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry)) {
      found.push(full);
    }
  }
  return found;
}

/**
 * Watcher array literals in one file, as lists of watcher names.
 *
 * Deliberately a source scan and not a runtime one. What is being checked is what the code *says*,
 * in files whose call sites are async CLIs reading a store, importing them to inspect their
 * composition would mean running them.
 */
function watcherSetsIn(source: string): string[][] {
  const tokens = Object.keys(WATCHER_CONSTRUCTORS).join('|');
  const literal = new RegExp(`\\[\\s*(?:${tokens})[^\\]]*\\]`, 'g');
  const sets: string[][] = [];

  for (const match of source.match(literal) ?? []) {
    const names = [...match.matchAll(new RegExp(`\\b(${tokens})\\b`, 'g'))].map(
      (found) => WATCHER_CONSTRUCTORS[found[1] ?? ''] ?? '',
    );
    if (names.length > 0) sets.push(names);
  }
  return sets;
}

describe('the watcher registry describes the watchers that exist', () => {
  it('names every watcher, and each name is the name its constructor reports', () => {
    const built = [
      statusWatcher,
      createDriftWatcher(),
      createPlausibilityWatcher(),
      createStalenessWatcher(),
      createExpiryWatcher(),
    ];
    expect(built.map((watcher) => watcher.name)).toEqual([...WATCHER_NAMES]);
    expect(Object.values(WATCHER_CONSTRUCTORS).sort()).toEqual([...WATCHER_NAMES].sort());
  });

  it('has no duplicate names, which would collide in every tally', () => {
    expect(new Set(WATCHER_NAMES).size).toBe(WATCHER_NAMES.length);
  });

  it('keeps every named set a subset of the watchers that exist, in report order', () => {
    for (const [label, set] of Object.entries(NAMED_WATCHER_SETS)) {
      expect(set.length, label).toBeGreaterThan(0);
      for (const name of set) expect(WATCHER_NAMES, label).toContain(name);
      const ordered = WATCHER_NAMES.filter((name) => set.includes(name));
      expect(set, label).toEqual([...ordered]);
    }
  });

  it('keeps the frozen pair frozen, and the full set full', () => {
    // Block 1's denominator was registered against exactly these two. If this ever grows, the
    // pre-registration is gone and the README's headline number means something else.
    expect(PRE_REGISTERED_WATCHERS).toEqual(['status-polling', 'row-drift']);
    expect(ALL_WATCHERS).toEqual([...WATCHER_NAMES]);
    // The two intermediate sets exist for stated reasons, not by accident of history.
    expect(VALUE_WATCHERS).not.toContain('row-freshness');
    expect(SCHEMA_GENERIC_WATCHERS).not.toContain('value-plausibility');
  });

  it('keeps row-expiry out of the sets whose claims predate it', () => {
    // Block 3 and the site's break explorer were built and reported as four columns over a
    // schema with no expiry field; widening them would rewrite published denominators.
    expect(PRICE_BOARD_WATCHERS).not.toContain('row-expiry');
    expect(SCHEMA_GENERIC_WATCHERS).not.toContain('row-expiry');
    // And its only home is the full set, i.e. block 4.
    expect(ALL_WATCHERS).toContain('row-expiry');
  });
});

describe('no call site invents a watcher set the registry does not name', () => {
  const files = sourceFiles(SRC);

  it('finds the call sites at all, so a green run cannot mean the scan matched nothing', () => {
    const withSets = files.filter((file) => watcherSetsIn(readFileSync(file, 'utf8')).length > 0);
    expect(withSets.length).toBeGreaterThanOrEqual(3);
  });

  it.each(files.map((file) => [path.relative(SRC, file), file] as const))(
    'src/%s',
    (label, file) => {
      const named = Object.entries(NAMED_WATCHER_SETS);

      for (const set of watcherSetsIn(readFileSync(file, 'utf8'))) {
        const match = named.find(
          ([, candidate]) =>
            candidate.length === set.length && candidate.every((name, index) => name === set[index]),
        );

        expect(
          match?.[0],
          `src/${label} composes [${set.join(', ')}], which is not a set named in ` +
            'src/watch/sets.ts. Either use one of ' +
            `${named.map(([name]) => name).join(', ')}, or add this combination there with the ` +
            'argument for why it is its own set.',
        ).toBeDefined();
      }
    },
  );
});

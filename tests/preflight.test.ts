/**
 * The precautions are only worth anything if they actually fire. Each case below is a way
 * this submission could realistically have been lost, reproduced as a value.
 *
 * preflight:contains-counterexamples — this file holds a fake API key, a bearer header, a
 * wrong version pin and an unlabelled count on purpose. The marker is what keeps preflight
 * from flagging its own test suite, and every run prints that this file claimed it.
 */

import { describe, expect, it } from 'vitest';

import {
  ALL_CHECKS,
  PINNED_CLI_VERSION,
  REPRODUCE_COMMAND,
  runPreflight,
} from '../src/preflight/index.js';
import {
  COUNTEREXAMPLE_MARKER,
  PLACEHOLDER_SEVERITY,
  SPONSOR_QUOTE,
  cliVersionIsPinnedConsistently,
  dependenciesStayEmpty,
  everyReadmeCommandExists,
  noReadmePlaceholderIsUnfilled,
  theBuildNeverReachesTheArchive,
  theArchiveIsReachedOnlyDynamically,
  theDriverIsNotImportedOutsideTheArchive,
  theReadmeTestCountMatchesTheSuite,
  committedEvidenceSurvivesClone,
  envExampleDocumentsEveryKey,
  headlineNumberIsReproducible,
  internalDocsAreNotTracked,
  legacyOutputIsNotUsed,
  noSecretIsTracked,
  sponsorQuoteIsVerbatim,
  syntheticNumbersAreLabelled,
} from '../src/preflight/checks.js';
import type { RepoFacts } from '../src/preflight/index.js';

/** A repo with nothing wrong with it. Every test starts here and breaks one thing. */
function cleanRepo(overrides: Partial<RepoFacts> = {}): RepoFacts {
  const trackedText = new Map<string, string>([
    ['README.md', `> ${SPONSOR_QUOTE}\n\nRun \`${REPRODUCE_COMMAND}\` to reproduce. SYNTHETIC corpus: 60/80 caught.`],
    ['src/brightdata/cli.ts', `const CLI = '@brightdata/cli@${PINNED_CLI_VERSION}';`],
    ['.env.example', 'BRIGHTDATA_API_KEY=\nBRIGHTDATA_COLLECTOR_ID='],
    ['fixtures/snapshots/DEMO/a.json', '{"rows":[]}'],
  ]);

  return {
    trackedFiles: [...trackedText.keys()],
    trackedText,
    ignoredPaths: new Set(['.env']),
    envKeys: ['BRIGHTDATA_API_KEY', 'BRIGHTDATA_COLLECTOR_ID'],
    envExampleKeys: ['BRIGHTDATA_API_KEY', 'BRIGHTDATA_COLLECTOR_ID'],
    manifest: {
      dependencies: {},
      optionalDependencies: { mongodb: '^7.5.0' },
      scripts: { build: 'tsx src/cli/site.ts --out public', replay: 'tsx src/cli/replay.ts', test: 'vitest run' },
    },
    testCount: 42,
    resolvedCliVersion: PINNED_CLI_VERSION,
    cliReadme: `The heal docs say: **${SPONSOR_QUOTE}** and more.`,
    ...overrides,
  };
}

/** Adds one tracked file to an otherwise clean repo. */
function withFile(path: string, contents: string): RepoFacts {
  const base = cleanRepo();
  base.trackedText.set(path, contents);
  base.trackedFiles = [...base.trackedText.keys()];
  return base;
}

describe('the clean baseline', () => {
  it('passes every check, so a later failure means the repo changed and not the fixture', () => {
    const report = runPreflight(cleanRepo());
    const failures = report.results.filter((r) => !r.passed).map((r) => r.id);

    expect(failures).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.results).toHaveLength(ALL_CHECKS.length);
  });
});

describe('noSecretIsTracked', () => {
  it('catches a uuid-shaped token committed inside a fixture', () => {
    const result = noSecretIsTracked(
      withFile('fixtures/snapshots/DEMO/b.json', '{"token":"3f8a1c2e-9b4d-4f6a-8e1c-77d2b0a5e913"}'),
    );

    expect(result.passed).toBe(false);
    expect(result.severity).toBe('disqualifying');
    expect(result.evidence[0]).toContain('fixtures/snapshots/DEMO/b.json:1');
  });

  it('catches an assigned api key in a script', () => {
    const result = noSecretIsTracked(withFile('scripts/run.sh', 'BRIGHTDATA_API_KEY=abcd1234efgh5678'));
    expect(result.passed).toBe(false);
  });

  it('catches a bearer header pasted into a doc', () => {
    const result = noSecretIsTracked(
      withFile('NOTES.md', 'curl -H "Authorization: Bearer sk-live-0123456789abcdef" ...'),
    );
    expect(result.passed).toBe(false);
  });

  it('does not flag .env.example, which documents key names with empty values', () => {
    const facts = cleanRepo();
    facts.trackedText.set('.env.example', 'BRIGHTDATA_API_KEY=3f8a1c2e-9b4d-4f6a-8e1c-77d2b0a5e913');
    expect(noSecretIsTracked(facts).passed).toBe(true);
  });

  it('does not flag lockfile integrity hashes', () => {
    const facts = cleanRepo();
    facts.trackedText.set('package-lock.json', '{"integrity":"' + 'a'.repeat(64) + '"}');
    facts.trackedFiles = [...facts.trackedText.keys()];
    expect(noSecretIsTracked(facts).passed).toBe(true);
  });

  it('fails when .env is untracked but not ignored, because that is one git add away', () => {
    const result = noSecretIsTracked(cleanRepo({ ignoredPaths: new Set() }));

    expect(result.passed).toBe(false);
    expect(result.evidence.join(' ')).toContain('not matched by .gitignore');
  });

  it('tells you to rotate the key, not just to delete the line', () => {
    const result = noSecretIsTracked(withFile('a.ts', 'BRIGHTDATA_API_KEY=abcd1234efgh5678'));
    expect(result.remedy).toContain('rotate');
  });
});

describe('internalDocsAreNotTracked', () => {
  it('catches the internal working folder being committed', () => {
    const facts = cleanRepo();
    facts.trackedFiles = [...facts.trackedFiles, 'docs/notes/FINAL.md'];

    const result = internalDocsAreNotTracked(facts);
    expect(result.passed).toBe(false);
    expect(result.evidence).toContain('docs/notes/FINAL.md');
  });

  it('does not confuse a path that merely starts with the same letters', () => {
    const facts = cleanRepo();
    facts.trackedFiles = [...facts.trackedFiles, 'docsite/index.html'];
    expect(internalDocsAreNotTracked(facts).passed).toBe(true);
  });
});

describe('committedEvidenceSurvivesClone', () => {
  it('catches the real bug: a fixture tracked today but matched by an ignore rule', () => {
    const facts = cleanRepo({ ignoredPaths: new Set(['.env', 'fixtures/snapshots/DEMO/a.json']) });

    const result = committedEvidenceSurvivesClone(facts);
    expect(result.passed).toBe(false);
    expect(result.remedy).toContain('Root-anchor');
  });

  it('fails when there are no fixtures at all, because the number is then unreproducible', () => {
    const facts = cleanRepo();
    facts.trackedText.delete('fixtures/snapshots/DEMO/a.json');
    facts.trackedFiles = [...facts.trackedText.keys()];

    expect(committedEvidenceSurvivesClone(facts).passed).toBe(false);
  });

  it('reports how many survived, so the count can be eyeballed against expectation', () => {
    expect(committedEvidenceSurvivesClone(cleanRepo()).evidence[0]).toContain('1 fixture');
  });
});

describe('cliVersionIsPinnedConsistently', () => {
  it('catches a README pinning a different version from the code', () => {
    const result = cliVersionIsPinnedConsistently(
      withFile('README.md', 'npx -p @brightdata/cli@0.2.9 bdata scraper run'),
    );

    expect(result.passed).toBe(false);
    expect(result.evidence.join(' ')).toContain('0.2.9');
  });

  it('catches the machine having resolved a version other than the pin', () => {
    const result = cliVersionIsPinnedConsistently(cleanRepo({ resolvedCliVersion: '0.4.0' }));

    expect(result.passed).toBe(false);
    expect(result.evidence.join(' ')).toContain('0.4.0');
  });

  it('treats an unresolvable CLI as nothing to contradict, since a fresh clone has none', () => {
    expect(cliVersionIsPinnedConsistently(cleanRepo({ resolvedCliVersion: null })).passed).toBe(true);
  });
});

describe('legacyOutputIsNotUsed', () => {
  it('catches --legacy-output in a code path', () => {
    const result = legacyOutputIsNotUsed(withFile('src/brightdata/heal.ts', "args.push('--legacy-output');"));

    expect(result.passed).toBe(false);
    expect(result.evidence).toContain('src/brightdata/heal.ts');
  });

  it('allows a source comment that warns against the flag', () => {
    // The real case that made this rule specific: src/brightdata/snapshot.ts documents that
    // we never pass it, and the first version of the check flagged that comment.
    const facts = withFile('src/brightdata/snapshot.ts', '/** We never pass `--legacy-output`. */');
    expect(legacyOutputIsNotUsed(facts).passed).toBe(true);
  });

  it('allows documentation to name the flag while warning against it', () => {
    expect(legacyOutputIsNotUsed(withFile('README.md', 'Never pass --legacy-output.')).passed).toBe(true);
  });
});

describe('envExampleDocumentsEveryKey', () => {
  it('catches a key the code reads but the example never mentions', () => {
    const result = envExampleDocumentsEveryKey(
      cleanRepo({ envKeys: ['BRIGHTDATA_API_KEY', 'BRIGHTDATA_UNLOCKER_ZONE'] }),
    );

    expect(result.passed).toBe(false);
    expect(result.evidence.join(' ')).toContain('BRIGHTDATA_UNLOCKER_ZONE');
  });

  it('does not mind the example documenting more than is currently set', () => {
    expect(envExampleDocumentsEveryKey(cleanRepo({ envKeys: [] })).passed).toBe(true);
  });
});

describe('syntheticNumbersAreLabelled', () => {
  it('catches a detection count reported with no SYNTHETIC label', () => {
    const facts = cleanRepo();
    facts.trackedText.set('RESULTS.md', 'The detector caught 60/80 breaks.');
    facts.trackedFiles = [...facts.trackedText.keys()];

    const result = syntheticNumbersAreLabelled(facts);
    expect(result.passed).toBe(false);
    expect(result.severity).toBe('disqualifying');
  });

  it('catches a bare percentage too', () => {
    const facts = cleanRepo();
    facts.trackedText.set('RESULTS.md', 'Detection rate: 75%.');
    facts.trackedFiles = [...facts.trackedText.keys()];

    expect(syntheticNumbersAreLabelled(facts).passed).toBe(false);
  });

  it('accepts a real count labelled as verbatim, now that real captures exist', () => {
    // Before live data every number here was generated, so "does it say SYNTHETIC" was a
    // complete test. examples/README.md broke that: it reports real row counts, and the
    // check demanded a synthetic label it would have been a lie to add.
    const facts = cleanRepo();
    facts.trackedText.set('examples/README.md', 'Three captures, 20 rows each, verbatim from the collectors.');
    facts.trackedFiles = [...facts.trackedText.keys()];

    expect(syntheticNumbersAreLabelled(facts).passed).toBe(true);
  });

  it('still fails a count that claims no provenance at all', () => {
    const facts = cleanRepo();
    facts.trackedText.set('RESULTS.md', 'We caught 60 of 80.');
    facts.trackedFiles = [...facts.trackedText.keys()];

    expect(syntheticNumbersAreLabelled(facts).passed).toBe(false);
  });

  it('accepts a labelled count', () => {
    const facts = cleanRepo();
    facts.trackedText.set('RESULTS.md', 'SYNTHETIC corpus — 60 of 80 breaks caught.');
    facts.trackedFiles = [...facts.trackedText.keys()];

    expect(syntheticNumbersAreLabelled(facts).passed).toBe(true);
  });

  it('ignores source files, which are full of numbers that are not claims', () => {
    expect(syntheticNumbersAreLabelled(withFile('src/x.ts', 'const ratio = 60 / 80;')).passed).toBe(true);
  });
});

describe('headlineNumberIsReproducible', () => {
  it('fails when the README states a number without the command that regenerates it', () => {
    const facts = cleanRepo();
    facts.trackedText.set('README.md', 'SYNTHETIC: 60/80 breaks caught.');

    const result = headlineNumberIsReproducible(facts);
    expect(result.passed).toBe(false);
    expect(result.remedy).toContain(REPRODUCE_COMMAND);
  });

  it('fails when there is no README at all', () => {
    const facts = cleanRepo();
    facts.trackedText.delete('README.md');
    expect(headlineNumberIsReproducible(facts).passed).toBe(false);
  });
});

describe('severity', () => {
  it('lets weak failures through and stops disqualifying ones', () => {
    const weakOnly = runPreflight(cleanRepo({ resolvedCliVersion: '0.4.0' }));
    expect(weakOnly.ok).toBe(true);
    expect(weakOnly.weakFailures).toBe(1);

    const hard = runPreflight(cleanRepo({ ignoredPaths: new Set() }));
    expect(hard.ok).toBe(false);
    expect(hard.disqualifyingFailures).toBeGreaterThan(0);
  });

  it('reports disqualifying checks before weak ones, so the eye lands on them first', () => {
    const results = runPreflight(cleanRepo()).results;
    const lastHard = results.map((r) => r.severity).lastIndexOf('disqualifying');
    const firstWeak = results.map((r) => r.severity).indexOf('weak');

    expect(lastHard).toBeLessThan(firstWeak);
  });
});

describe('sponsorQuoteIsVerbatim', () => {
  it('catches the paraphrase that actually happened — "and call it" for "and decide"', () => {
    const facts = cleanRepo();
    facts.trackedText.set('README.md', '> You are the detector. The CLI never decides on its own that a scraper is broken — you inspect the run output and call it.');

    const result = sponsorQuoteIsVerbatim(facts);
    expect(result.passed).toBe(false);
    expect(result.severity).toBe('disqualifying');
  });

  it('sees through markdown quoting, bold markers and line wrapping', () => {
    const facts = cleanRepo();
    facts.trackedText.set('README.md', [
      '> **"You are the detector.** The CLI never decides on its own that a scraper is',
      '> broken — you inspect the run output and decide."',
    ].join('\n'));

    expect(sponsorQuoteIsVerbatim(facts).passed).toBe(true);
  });

  it('fails if the sponsor no longer says it, so a changed upstream is noticed and not assumed', () => {
    const facts = cleanRepo({ cliReadme: 'A rewritten README that no longer contains the sentence.' });
    expect(sponsorQuoteIsVerbatim(facts).passed).toBe(false);
  });

  it('passes on wording alone when the pinned package is not on this machine', () => {
    const result = sponsorQuoteIsVerbatim(cleanRepo({ cliReadme: null }));

    expect(result.passed).toBe(true);
    expect(result.evidence.join(' ')).toContain('not on this machine');
  });
});

describe('the counterexample exemption', () => {
  it('skips a file that declares it holds counterexamples', () => {
    const facts = withFile('tests/rules.test.ts', `// ${COUNTEREXAMPLE_MARKER}\nBRIGHTDATA_API_KEY=abcd1234efgh5678`);
    expect(noSecretIsTracked(facts).passed).toBe(true);
  });

  it('names every exempt file in the evidence, so the exemption is never silent', () => {
    const facts = withFile('tests/rules.test.ts', `// ${COUNTEREXAMPLE_MARKER}\nnothing to see`);
    expect(noSecretIsTracked(facts).evidence.join(' ')).toContain('tests/rules.test.ts');
  });

  it('does not let the rules file exempt itself merely by defining the marker', () => {
    // The first version built COUNTEREXAMPLE_MARKER as one string literal, so checks.ts
    // matched its own marker and dropped out of every scan it owns — visible only because
    // the runner prints exemptions.
    const facts = withFile('src/preflight/checks.ts', "const M = ['preflight', 'contains-counterexamples'].join(':');\nBRIGHTDATA_API_KEY=abcd1234efgh5678");
    expect(noSecretIsTracked(facts).passed).toBe(false);
  });

  it('still scans every file that did not declare it', () => {
    const facts = withFile('tests/rules.test.ts', 'BRIGHTDATA_API_KEY=abcd1234efgh5678');
    expect(noSecretIsTracked(facts).passed).toBe(false);
  });
});

describe('dependenciesStayEmpty', () => {
  it('passes with nothing in dependencies, and names what is optional', () => {
    const result = dependenciesStayEmpty(cleanRepo());

    expect(result.passed).toBe(true);
    expect(result.evidence.join(' ')).toContain('mongodb');
  });

  it('fails the moment one runtime dependency appears, because the README claims none', () => {
    const result = dependenciesStayEmpty(
      cleanRepo({
        manifest: { dependencies: { dotenv: '^16.0.0' }, optionalDependencies: {}, scripts: {} },
      }),
    );

    expect(result.passed).toBe(false);
    expect(result.severity).toBe('disqualifying');
    expect(result.evidence[0]).toContain('dotenv');
  });

  it('treats an unreadable package.json as a failure, not as zero dependencies', () => {
    expect(dependenciesStayEmpty(cleanRepo({ manifest: null })).passed).toBe(false);
  });
});

describe('theDriverIsNotImportedOutsideTheArchive', () => {
  it('lets the archive import the driver, which is the whole point of the folder', () => {
    const facts = withFile('src/archive/mongo.ts', "const { MongoClient } = await import('mongodb');");
    expect(theDriverIsNotImportedOutsideTheArchive(facts).passed).toBe(true);
  });

  it('lets the one command that owns the archive import it too', () => {
    const facts = withFile('src/cli/archive.ts', "import { MongoClient } from 'mongodb';");
    expect(theDriverIsNotImportedOutsideTheArchive(facts).passed).toBe(true);
  });

  it('catches a value import in a detector, which would make an optional package required', () => {
    const facts = withFile('src/watch/drift-watcher.ts', "import { ObjectId } from 'mongodb';\nexport const x = 1;");

    const result = theDriverIsNotImportedOutsideTheArchive(facts);
    expect(result.passed).toBe(false);
    expect(result.severity).toBe('disqualifying');
    expect(result.evidence[0]).toContain('src/watch/drift-watcher.ts');
  });

  it('catches a dynamic import outside the archive', () => {
    const facts = withFile('src/board/index.ts', "const driver = await import('mongodb');");
    expect(theDriverIsNotImportedOutsideTheArchive(facts).passed).toBe(false);
  });

  it('catches require(), for a script that is not ESM', () => {
    const facts = withFile('scripts/dump.ts', "const { MongoClient } = require('mongodb');");
    expect(theDriverIsNotImportedOutsideTheArchive(facts).passed).toBe(true); // not under src/ or tests/
    const inSource = withFile('src/board/dump.ts', "const { MongoClient } = require('mongodb');");
    expect(theDriverIsNotImportedOutsideTheArchive(inSource).passed).toBe(false);
  });

  it('allows a type-only import anywhere, because verbatimModuleSyntax erases it', () => {
    const facts = withFile('src/store/x.ts', "import type { Document } from 'mongodb';\nexport type D = Document;");
    expect(theDriverIsNotImportedOutsideTheArchive(facts).passed).toBe(true);
  });

  it('allows `typeof import(...)` in a type position, which never loads anything', () => {
    const facts = withFile('src/store/y.ts', "let C: typeof import('mongodb').MongoClient;");
    expect(theDriverIsNotImportedOutsideTheArchive(facts).passed).toBe(true);
  });
});

describe('theArchiveIsReachedOnlyDynamically', () => {
  it('lets the archive import itself, and lets the command that owns it import it too', () => {
    const inside = withFile('src/archive/reader.ts', "import { digestOf } from './identity.js';");
    const owner = withFile('src/cli/archive.ts', "import { archiveReader } from '../archive/index.js';");

    expect(theArchiveIsReachedOnlyDynamically(inside).passed).toBe(true);
    expect(theArchiveIsReachedOnlyDynamically(owner).passed).toBe(true);
  });

  it('catches the static import that would put the driver on a detector\'s load path', () => {
    const facts = withFile('src/cli/watch.ts', "import { archiveReader } from '../archive/index.js';");

    const result = theArchiveIsReachedOnlyDynamically(facts);
    expect(result.passed).toBe(false);
    expect(result.severity).toBe('disqualifying');
    expect(result.evidence[0]).toContain('src/cli/watch.ts');
    expect(result.remedy).toContain('dynamic import');
  });

  it('allows the dynamic import, which is the shape the flag branch uses', () => {
    const facts = withFile(
      'src/cli/heal.ts',
      "const { recordHealAttempt } = await import('../archive/index.js');",
    );
    expect(theArchiveIsReachedOnlyDynamically(facts).passed).toBe(true);
  });

  it('allows a type-only import, because verbatimModuleSyntax erases it before runtime', () => {
    const facts = withFile(
      'src/cli/archive-seam.ts',
      "import type { EventLedger } from '../archive/index.js';\nexport type L = EventLedger;",
    );
    expect(theArchiveIsReachedOnlyDynamically(facts).passed).toBe(true);
  });

  it('leaves tests alone: the suite drives the in-memory archive directly, and must', () => {
    const facts = withFile('tests/archive.test.ts', "import { createMemoryArchive } from '../src/archive/index.js';");
    expect(theArchiveIsReachedOnlyDynamically(facts).passed).toBe(true);
  });

  it('catches a multi-line static import, which is how a real one is written', () => {
    const facts = withFile(
      'src/board/index.ts',
      'import {\n  archiveReader,\n  openMongoArchive,\n} from \'../archive/index.js\';',
    );
    expect(theArchiveIsReachedOnlyDynamically(facts).passed).toBe(false);
  });
});

describe('theBuildNeverReachesTheArchive', () => {
  it('follows the real import graph and passes when it stays offline', () => {
    const facts = cleanRepo();
    facts.trackedText.set('src/cli/site.ts', "import { projectBoard } from '../board/index.js';");
    facts.trackedText.set('src/board/index.ts', "export const projectBoard = () => 1;");
    facts.trackedFiles = [...facts.trackedText.keys()];

    const result = theBuildNeverReachesTheArchive(facts);
    expect(result.passed).toBe(true);
    expect(result.evidence[0]).toContain('src/cli/site.ts');
  });

  it('catches the archive reached three modules deep, which is how it would really happen', () => {
    const facts = cleanRepo();
    facts.trackedText.set('src/cli/site.ts', "import { view } from '../board/index.js';");
    facts.trackedText.set('src/board/index.ts', "import { history } from './history.js';\nexport const view = history;");
    facts.trackedText.set('src/board/history.ts', "import { openMongoArchive } from '../archive/index.js';\nexport const history = openMongoArchive;");
    facts.trackedText.set('src/archive/index.ts', 'export const openMongoArchive = 1;');
    facts.trackedFiles = [...facts.trackedText.keys()];

    const result = theBuildNeverReachesTheArchive(facts);
    expect(result.passed).toBe(false);
    expect(result.severity).toBe('disqualifying');
    expect(result.evidence[0]).toContain('src/archive/index.ts');
  });

  it('reports an import it could not resolve rather than calling the edge clean', () => {
    const facts = cleanRepo();
    facts.trackedText.set('src/cli/site.ts', "import { gone } from './not-committed.js';");
    facts.trackedFiles = [...facts.trackedText.keys()];

    expect(theBuildNeverReachesTheArchive(facts).evidence.join(' ')).toContain('unresolved');
  });

  it('fails when there is no build script to walk', () => {
    const facts = cleanRepo({
      manifest: { dependencies: {}, optionalDependencies: {}, scripts: { test: 'vitest run' } },
    });
    expect(theBuildNeverReachesTheArchive(facts).passed).toBe(false);
  });
});

describe('everyReadmeCommandExists', () => {
  it('catches a command the README names and package.json does not have', () => {
    const facts = cleanRepo();
    facts.trackedText.set('README.md', 'Run `npm run archive -- --push` and `npm run replay`.');

    const result = everyReadmeCommandExists(facts);
    expect(result.passed).toBe(false);
    expect(result.severity).toBe('disqualifying');
    expect(result.evidence[0]).toContain('archive');
  });

  it('reads through the --silent a script line would use', () => {
    const facts = cleanRepo();
    facts.trackedText.set('README.md', 'The nightly runs `npm run --silent capture -- --go`.');

    expect(everyReadmeCommandExists(facts).passed).toBe(false);
  });

  it('passes when every named command exists', () => {
    const facts = cleanRepo();
    facts.trackedText.set('README.md', 'Run `npm run replay`, then `npm run build`.');

    expect(everyReadmeCommandExists(facts).passed).toBe(true);
  });
});

describe('noReadmePlaceholderIsUnfilled', () => {
  it('catches the grep-able token CLAUDE.md makes a submission gate', () => {
    const facts = cleanRepo();
    facts.trackedText.set('README.md', 'Real numbers: <!-- REAL_CORPUS_NUMBERS -->\nVideo: <!-- DEMO_VIDEO_URL -->');

    const result = noReadmePlaceholderIsUnfilled(facts);
    expect(result.passed).toBe(false);
    expect(result.evidence).toHaveLength(2);
    // Weak by decision, not by accident: an unfilled slot is unfinished work, not an untruth,
    // and only a disqualifying failure blocks. See the comment on PLACEHOLDER_SEVERITY.
    expect(result.severity).toBe(PLACEHOLDER_SEVERITY);
  });

  it('passes on a README with no placeholders left', () => {
    expect(noReadmePlaceholderIsUnfilled(cleanRepo()).passed).toBe(true);
  });

  it('ignores an ordinary HTML comment, which is not a placeholder', () => {
    const facts = cleanRepo();
    facts.trackedText.set('README.md', '<!-- a note to a future reader -->');

    expect(noReadmePlaceholderIsUnfilled(facts).passed).toBe(true);
  });
});

describe('theReadmeTestCountMatchesTheSuite', () => {
  it('catches the drift that had already happened: a stated count under the real one', () => {
    const facts = cleanRepo({ testCount: 612 });
    facts.trackedText.set('README.md', 'npm test    # 510 tests');

    const result = theReadmeTestCountMatchesTheSuite(facts);
    expect(result.passed).toBe(false);
    expect(result.severity).toBe('weak');
    expect(result.remedy).toContain('612');
  });

  it('passes when both places agree with the suite', () => {
    const facts = cleanRepo({ testCount: 612 });
    facts.trackedText.set('README.md', '| `npm test` | 612 tests | no |\n\nAnd 612 tests, no network.');

    expect(theReadmeTestCountMatchesTheSuite(facts).passed).toBe(true);
  });

  it('says nothing to contradict when the suite could not be counted', () => {
    const facts = cleanRepo({ testCount: null });
    facts.trackedText.set('README.md', '510 tests');

    const result = theReadmeTestCountMatchesTheSuite(facts);
    expect(result.passed).toBe(true);
    expect(result.evidence.join(' ')).toContain('could not be counted');
  });
});

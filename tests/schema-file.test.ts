/**
 * The test that stops the file format drifting away from the code.
 *
 * `schemas/price-board.json` and `PRICE_BOARD_SCHEMA` are two spellings of one declaration, and
 * two spellings of one thing is exactly how a config format rots: the code gains a field, the
 * example file keeps working, and the file quietly means something else. So the first block here
 * does not compare the two objects, it **scores a corpus with each of them** and requires every
 * verdict, reason string and evidence key to be identical, over the committed corpus crossed with
 * the whole staged-break catalogue. A divergence anywhere in the projection, the group key or the
 * optional-field list shows up as a failing verdict rather than as a stale comment.
 *
 * The second block is the loader's refusals. Every one of them exists because its absence would
 * produce a detector that runs and is wrong rather than one that refuses to start, and each is
 * asserted on the *message* as well as the throw: a person editing JSON has to be told the key and
 * the consequence, and "unexpected token" is not that.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { JOB_BOARD_SCHEMA, PRICE_BOARD_SCHEMA, type JobRow } from '../src/core/domains.js';
import type { DriftSchema } from '../src/core/schema.js';
import type { Baseline, Snapshot, Verdict } from '../src/core/types.js';
import { ALL_MUTATIONS, applyMutation, DEFAULT_SEED, isPriorRelative } from '../src/replay/index.js';
import {
  buildDriftSchema,
  loadDriftSchemaFile,
  parseDriftSchema,
  readPath,
  SchemaFileError,
  UNREADABLE_GROUP,
} from '../src/schema/index.js';
import { computeBaseline, SnapshotStore } from '../src/store/index.js';
import { createDriftWatcher } from '../src/watch/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMAS = path.join(REPO_ROOT, 'schemas');
const CORPUS = path.join(REPO_ROOT, 'fixtures/snapshots');
const CLOCK = (): Date => new Date('2026-08-19T02:14:00.000Z');

/** A minimal but valid schema file, as a plain object each test mutates one key of. */
function validFile(): Record<string, unknown> {
  return {
    name: 'warehouse-stock',
    groupLabel: 'warehouse',
    groups: ['mumbai', 'pune'],
    fields: ['sku', 'quantity', 'reservedUntil'],
    optionalFields: ['reservedUntil'],
    blankGroupConsequence: 'that warehouse drops out of the availability check',
    project: {
      group: 'input.warehouse',
      fields: { sku: 'sku', quantity: 'stock.quantity', reservedUntil: 'reservedUntil' },
    },
  };
}

function build(overrides: Record<string, unknown>): DriftSchema<unknown> {
  return buildDriftSchema('test.json', { ...validFile(), ...overrides });
}

/** The reason sentence, without the `Cannot use schema file …:` prefix. */
function refusal(value: unknown): string {
  try {
    buildDriftSchema('test.json', value);
  } catch (error) {
    expect(error).toBeInstanceOf(SchemaFileError);
    return (error as SchemaFileError).reason;
  }
  throw new Error('expected the loader to refuse this schema, and it did not');
}

// =========================================================================================
// The file format is the code
// =========================================================================================

describe('schemas/price-board.json against the hard-coded PRICE_BOARD_SCHEMA', () => {
  it('declares the same vocabulary', async () => {
    const loaded = await loadDriftSchemaFile(path.join(SCHEMAS, 'price-board.json'));

    expect(loaded.name).toBe(PRICE_BOARD_SCHEMA.name);
    expect(loaded.groupLabel).toBe(PRICE_BOARD_SCHEMA.groupLabel);
    expect(loaded.groups).toEqual(PRICE_BOARD_SCHEMA.groups);
    expect(loaded.fields).toEqual(PRICE_BOARD_SCHEMA.fields);
    expect(loaded.optionalFields).toEqual(PRICE_BOARD_SCHEMA.optionalFields);
    expect(loaded.blankGroupConsequence).toBe(PRICE_BOARD_SCHEMA.blankGroupConsequence);
  });

  it('projects every row of the committed corpus identically', async () => {
    const loaded = await loadDriftSchemaFile(path.join(SCHEMAS, 'price-board.json'));
    const snapshots = await new SnapshotStore(CORPUS).list('SYNTHETIC-DEMO');

    expect(snapshots.length).toBeGreaterThan(0);
    for (const snapshot of snapshots) {
      for (const row of snapshot.rows) {
        expect(loaded.project(row)).toEqual(PRICE_BOARD_SCHEMA.project(row));
      }
    }
  });

  it('computes the same baseline over that corpus', async () => {
    const loaded = await loadDriftSchemaFile(path.join(SCHEMAS, 'price-board.json'));
    const snapshots = await new SnapshotStore(CORPUS).list('SYNTHETIC-DEMO');

    expect(computeBaseline(snapshots, CLOCK, loaded)).toEqual(
      computeBaseline(snapshots, CLOCK, PRICE_BOARD_SCHEMA),
    );
  });

  /**
   * The real equivalence claim: identical verdicts on every capture crossed with every staged
   * break in the catalogue. A quiet night matching proves very little, this covers the nights
   * where the two schemas would have to agree about a collapsed group, a field that stopped
   * extracting, and the discounted day `listPrice` exists to keep quiet about.
   */
  it('scores every staged break on every capture identically', async () => {
    const loaded = await loadDriftSchemaFile(path.join(SCHEMAS, 'price-board.json'));
    const snapshots = await new SnapshotStore(CORPUS).list('SYNTHETIC-DEMO');
    const baseline: Baseline = computeBaseline(snapshots, CLOCK, PRICE_BOARD_SCHEMA);

    const fromFile = createDriftWatcher(undefined, loaded);
    const fromCode = createDriftWatcher(undefined, PRICE_BOARD_SCHEMA);

    let fired = 0;
    let trials = 0;
    for (const [index, snapshot] of snapshots.entries()) {
      // The prior capture, for the one mutation whose failure is "tonight repeats last night".
      // Passing it everywhere is harmless: only a prior-relative mutation reads it.
      const prior = snapshots[index - 1] ?? null;
      for (const mutation of ALL_MUTATIONS) {
        if (prior === null && isPriorRelative(mutation)) continue;
        const staged = applyMutation(snapshot, mutation, DEFAULT_SEED, prior);
        const viaFile: Verdict = fromFile.evaluate(staged, baseline);
        const viaCode: Verdict = fromCode.evaluate(staged, baseline);

        expect(viaFile).toEqual(viaCode);
        trials += 1;
        if (viaCode.fired) fired += 1;
      }
    }

    // Guards against a green run that compared nothing interesting: the corpus has to have been
    // read, and the catalogue has to have made the watcher speak.
    expect(trials).toBeGreaterThan(100);
    expect(fired).toBeGreaterThan(0);
  });
});

describe('schemas/job-board.json against the hard-coded JOB_BOARD_SCHEMA', () => {
  function posting(board: JobRow['board'], n: number, overrides: Partial<JobRow> = {}): JobRow {
    return {
      jobKey: `${board}-${n}`,
      board,
      url: `https://${board}.example/jobs/${n}`,
      title: 'Senior Backend Engineer',
      company: 'Acme',
      locality: 'Bengaluru',
      employmentType: 'FULL_TIME',
      postedAt: '2026-08-01',
      salaryMin: 180000,
      salaryMax: 220000,
      salaryUnit: 'YEAR',
      validThrough: '2026-10-01',
      ...overrides,
    };
  }

  function night(id: string, perBoard: number, overrides: Partial<JobRow> = {}): Snapshot<JobRow> {
    return {
      snapshotId: id,
      collectorId: 'JOBS-1',
      capturedAt: `2026-08-${id.padStart(2, '0')}T02:00:00.000Z`,
      status: 'ready',
      rows: JOB_BOARD_SCHEMA.groups.flatMap((board) =>
        Array.from({ length: perBoard }, (_, i) => posting(board as JobRow['board'], i, overrides)),
      ),
      job: { pageLoads: null, errorCode: null, errorMessage: null },
    };
  }

  const window = ['10', '11', '12', '13', '14', '15', '16'].map((d) => night(d, 10));

  /**
   * The file and the code no longer agree everywhere, on purpose, and saying so is the
   * point of this block. The hard-coded schema was written from template descriptions
   * before any capture existed; the file was reconciled on 22 Aug against the first real
   * capture (examples/job-*-capture.json), whose presence facts are pinned in
   * tests/job-store.test.ts. Built In returns company and posted_at on 1 row of 18, so
   * measuring either would fire permanently on one board: exactly the false alarm this
   * detector refuses to raise. The file therefore measures title only, while the code
   * schema keeps its original, pre-evidence lists.
   *
   * What must still agree is everything the decision does not touch: identity, the group
   * key, and every rule without a null-rate term. What must diverge is stated as
   * behaviour below, not left to be rediscovered.
   */
  const agreedCases: { label: string; snapshot: Snapshot<JobRow> }[] = [
    {
      label: 'a board going dark, which no field list touches',
      snapshot: {
        ...night('17', 10),
        rows: night('17', 10).rows.filter((row) => row.board !== 'wellfound'),
      },
    },
    {
      label: 'nothing at all on a ready snapshot',
      snapshot: night('17', 0),
    },
    {
      label: 'the semantically optional fields gone',
      snapshot: night('17', 10, { salaryMin: null, locality: null }),
    },
  ];

  it.each(agreedCases)('reaches the same verdict on $label', async ({ snapshot }) => {
    const loaded = await loadDriftSchemaFile(path.join(SCHEMAS, 'job-board.json'));
    const baseline = computeBaseline(window, CLOCK, JOB_BOARD_SCHEMA);

    expect(createDriftWatcher(undefined, loaded).evaluate(snapshot, baseline)).toEqual(
      createDriftWatcher(undefined, JOB_BOARD_SCHEMA).evaluate(snapshot, baseline),
    );
  });

  it('declares the same identity as the code schema', async () => {
    const loaded = await loadDriftSchemaFile(path.join(SCHEMAS, 'job-board.json'));

    expect(loaded.name).toBe(JOB_BOARD_SCHEMA.name);
    expect(loaded.groupLabel).toBe(JOB_BOARD_SCHEMA.groupLabel);
    expect(loaded.groups).toEqual(JOB_BOARD_SCHEMA.groups);
    expect(loaded.blankGroupConsequence).toBe(JOB_BOARD_SCHEMA.blankGroupConsequence);
  });

  it('sleeps through Built In-style structural absence where the pre-evidence schema fires', async () => {
    const loaded = await loadDriftSchemaFile(path.join(SCHEMAS, 'job-board.json'));
    const baseline = computeBaseline(window, CLOCK, JOB_BOARD_SCHEMA);
    // Every company extraction gone, the shape a whole board's template actually has.
    const broken = night('17', 10, { company: null });

    const fromCode = createDriftWatcher(undefined, JOB_BOARD_SCHEMA).evaluate(broken, baseline);
    const fromFile = createDriftWatcher(undefined, loaded).evaluate(broken, baseline);

    expect(fromCode.fired).toBe(true);
    expect(fromCode.reasons.some((r) => r.startsWith('company null on'))).toBe(true);
    expect(fromFile.fired).toBe(false);
  });
});

// =========================================================================================
// Projection: names and paths, and nothing that could be called a program
// =========================================================================================

describe('paths into a source row', () => {
  const row = {
    title: 'Laptop',
    offers: { price: 139399, currency: 'INR' },
    input: { url: 'https://example.test/p/1' },
    variants: [{ price: 1 }, { price: 2 }],
    empty: null,
  };

  it('reads a top-level key', () => {
    expect(readPath(row, 'title')).toBe('Laptop');
  });

  it('reads a nested key, which is how the real payloads arrive', () => {
    // `examples/*.json`: the input URL comes back under `input`, not at the top level. A parser
    // that assumed otherwise failed on all 59 rows of the first live capture.
    expect(readPath(row, 'input.url')).toBe('https://example.test/p/1');
    expect(readPath(row, 'offers.price')).toBe(139399);
  });

  it('indexes an array with a numeric segment', () => {
    expect(readPath(row, 'variants.1.price')).toBe(2);
    expect(readPath(row, 'variants.9.price')).toBeUndefined();
  });

  it('reads undefined rather than throwing where the path does not exist', () => {
    // Absence is what the null-rate rule already measures, so a path that reads nothing is a
    // measurement, not a crash.
    expect(readPath(row, 'offers.discount')).toBeUndefined();
    expect(readPath(row, 'empty.price')).toBeUndefined();
    expect(readPath(row, 'title.length')).toBeUndefined();
    expect(readPath(row, 'nope.nope.nope')).toBeUndefined();
  });

  it('projects a nested row into the flat shape the watcher measures', () => {
    const schema = build({
      fields: ['price', 'url'],
      optionalFields: [],
      project: { group: 'input.warehouse', fields: { price: 'offers.price', url: 'input.url' } },
    });

    expect(schema.project({ offers: { price: 42 }, input: { url: 'u', warehouse: 'pune' } })).toEqual({
      group: 'pune',
      fields: { price: 42, url: 'u' },
    });
  });

  it('stringifies a numeric group key rather than refusing it', () => {
    // A warehouse id or a numeric board id is a legitimate grouping dimension; nobody should have
    // to normalise it upstream to use a schema file.
    expect(build({}).project({ input: { warehouse: 7 } }).group).toBe('7');
  });

  it('sends a row whose group path read nothing to a reserved group', () => {
    // Every declared group then reads 0 rows and the per-group rule fires on all of them at once.
    // A path typo should cost one loud night, not a season of quiet ones.
    const schema = build({});

    expect(schema.project({ sku: 'A' }).group).toBe(UNREADABLE_GROUP);
    expect(schema.groups).not.toContain(UNREADABLE_GROUP);
  });
});

// =========================================================================================
// What the loader refuses, and what it says
// =========================================================================================

describe('the loader refuses a schema it cannot measure', () => {
  it('accepts the minimal valid file', () => {
    expect(build({}).name).toBe('warehouse-stock');
  });

  it('rejects a file that is not JSON, without a stack trace', () => {
    expect(() => parseDriftSchema('test.json', '{ nope')).toThrow(SchemaFileError);
    expect(() => parseDriftSchema('test.json', '{ nope')).toThrow(/not valid JSON/);
  });

  it('rejects a top level that is not an object', () => {
    expect(refusal([validFile()])).toMatch(/top level is not a JSON object/);
  });

  it('names every missing required key at once', () => {
    const reason = refusal({ name: 'x' });

    expect(reason).toContain('missing required keys');
    for (const key of ['groupLabel', 'groups', 'fields', 'optionalFields', 'project']) {
      expect(reason).toContain(`\`${key}\``);
    }
    // Actionable: it says what to do next, not merely what is wrong.
    expect(reason).toContain('schemas/price-board.json');
  });

  it('rejects an unknown key instead of ignoring it', () => {
    // The failure this prevents: `feilds` is accepted. `fields` stays unset, and a rule runs on
    // something nobody chose.
    const reason = refusal({ ...validFile(), feilds: ['price'] });

    expect(reason).toContain('`feilds`');
    expect(reason).toContain('never read');
  });

  it('rejects empty fields, naming the rule that would silently stop running', () => {
    expect(refusal({ ...validFile(), fields: [], optionalFields: [], project: { group: 'g', fields: {} } }))
      .toMatch(/`fields` is empty.+null-rate rule/s);
  });

  it('rejects empty groups, naming why groups are enumerated at all', () => {
    expect(refusal({ ...validFile(), groups: [] })).toMatch(/`groups` is empty.+appears in no row/s);
  });

  it('rejects a duplicate field name', () => {
    const reason = refusal({
      ...validFile(),
      fields: ['sku', 'quantity', 'quantity', 'reservedUntil'],
    });

    expect(reason).toContain('`fields` lists "quantity" twice');
  });

  it('rejects a duplicate group', () => {
    expect(refusal({ ...validFile(), groups: ['mumbai', 'mumbai'] })).toContain(
      '`groups` lists "mumbai" twice',
    );
  });

  it('accepts an expiryField and projects it without measuring it', () => {
    const schema = parseDriftSchema('test.json', JSON.stringify({
      ...validFile(),
      expiryField: { as: 'expiresOn', reads: 'meta.expires_on' },
    }));

    expect(schema.expiryField).toEqual({ path: 'expiresOn' });
    const measured = schema.project({ g: 'a', meta: { expires_on: '2026-08-01' } });
    expect(measured.fields['expiresOn']).toBe('2026-08-01');
    // Outside the null-rate rule: the field list itself stays as declared.
    expect(schema.fields).not.toContain('expiresOn');
  });

  it('rejects an expiryField whose projected key is already measured', () => {
    const reason = refusal({
      ...validFile(),
      fields: ['sku', 'quantity'],
      optionalFields: ['quantity'],
      project: { group: 'g', fields: { sku: 'sku', quantity: 'qty' } },
      expiryField: { as: 'quantity', reads: 'valid_through' },
    });

    expect(reason).toMatch(/already measures/);
  });

  it('rejects an expiryField with unknown keys or an empty name', () => {
    expect(refusal({ ...validFile(), expiryField: { path: 'x' } })).toMatch(/only `as` and `reads`/);
    expect(refusal({ ...validFile(), expiryField: { as: '', reads: 'x' } })).toMatch(
      /non-empty string/,
    );
  });

  it('rejects the reserved group name', () => {
    expect(refusal({ ...validFile(), groups: ['mumbai', UNREADABLE_GROUP] })).toContain('reserved');
  });

  it('rejects optionalFields naming a field that is not declared', () => {
    const reason = refusal({ ...validFile(), optionalFields: ['reserved_until'] });

    expect(reason).toContain('`optionalFields` names "reserved_until"');
    expect(reason).toContain('sku, quantity, reservedUntil');
  });

  it('rejects optionalFields covering every field, which switches the rule off', () => {
    expect(refusal({ ...validFile(), optionalFields: ['sku', 'quantity', 'reservedUntil'] }))
      .toMatch(/names every field/);
  });

  it('rejects a projection that does not cover a declared field', () => {
    const reason = refusal({
      ...validFile(),
      project: { group: 'input.warehouse', fields: { sku: 'sku', quantity: 'stock.quantity' } },
    });

    expect(reason).toContain('`project.fields` has no path for `reservedUntil`');
    // The consequence, because it is not obvious: an unmapped field reads null on every row.
    expect(reason).toContain('100%');
  });

  it('rejects a projection path for a field that is not declared', () => {
    const reason = refusal({
      ...validFile(),
      project: {
        group: 'input.warehouse',
        fields: { ...(validFile()['project'] as { fields: Record<string, string> }).fields, colour: 'colour' },
      },
    });

    expect(reason).toContain('`colour`');
    expect(reason).toContain('nothing would ever read it');
  });

  it('rejects a malformed path', () => {
    const paths = (extra: Record<string, string>): Record<string, unknown> => ({
      ...validFile(),
      project: {
        group: 'input.warehouse',
        fields: { ...(validFile()['project'] as { fields: Record<string, string> }).fields, ...extra },
      },
    });

    expect(refusal(paths({ sku: '' }))).toContain('`project.fields.sku`');
    expect(refusal(paths({ sku: 'stock..quantity' }))).toContain('empty path segment');
    expect(refusal(paths({ sku: 7 as unknown as string }))).toContain('non-empty string');
    expect(refusal({ ...validFile(), project: { group: '', fields: {} } })).toContain('`project.group`');
  });

  it('rejects a groupLabel with whitespace, because it becomes an evidence key', () => {
    expect(refusal({ ...validFile(), groupLabel: 'job board' })).toContain('job boardRowCount');
  });

  it('rejects a non-string entry in a list, naming its index', () => {
    expect(refusal({ ...validFile(), groups: ['mumbai', 3] })).toContain('`groups[1]`');
  });

  it('rejects project as a non-object', () => {
    expect(refusal({ ...validFile(), project: 'retailer' })).toContain('`project` must be');
  });

  it('rejects an unknown key under project', () => {
    expect(
      refusal({
        ...validFile(),
        project: { ...(validFile()['project'] as object), rows: 'rows' },
      }),
    ).toContain('`rows` under `project`');
  });

  it('names the file it could not read', async () => {
    const missing = path.join(SCHEMAS, 'no-such-schema.json');

    await expect(loadDriftSchemaFile(missing)).rejects.toThrow(SchemaFileError);
    await expect(loadDriftSchemaFile(missing)).rejects.toThrow(/no-such-schema\.json.+could not be read/s);
  });
});

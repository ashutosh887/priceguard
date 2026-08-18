/**
 * Telling invented captures apart from real ones — and refusing to let the difference get lost.
 *
 * Before the first Bright Data run exists there is still a harness to prove, so this project
 * ships a seeded synthetic corpus. That corpus is genuinely useful (it makes `npm run replay`
 * runnable and reproducible on a clean clone) and genuinely worthless as evidence (it says
 * nothing about how the detector behaves on real pages).
 *
 * The only way that stays honest is if the distinction is impossible to lose track of. So it is
 * carried in the collector id itself, recomputed on every report, and printed as a banner the
 * reader has to scroll past. Losing the number is preferable to anyone believing an invented one.
 */

/** The one collector id the fixture generator is allowed to write under. */
export const SYNTHETIC_COLLECTOR_ID = 'SYNTHETIC-DEMO';

/** Any collector whose id is marked synthetic. Prefix-based, so future variants inherit it. */
export function isSyntheticCollectorId(collectorId: string): boolean {
  return collectorId.toUpperCase().startsWith('SYNTHETIC');
}

/**
 * What the base captures of a replay were made of.
 *
 * `mixed` is called out separately and loudly: a run that blends invented captures with real
 * ones produces totals that are neither, and that is the most misleading state of the four.
 */
export type CorpusKind = 'real' | 'synthetic' | 'mixed' | 'empty';

export function classifyCorpus(collectorIds: readonly string[]): CorpusKind {
  if (collectorIds.length === 0) return 'empty';
  const synthetic = collectorIds.filter(isSyntheticCollectorId).length;
  if (synthetic === 0) return 'real';
  if (synthetic === collectorIds.length) return 'synthetic';
  return 'mixed';
}

import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { SnapshotStore } from '../src/store/index.js';
import { generateSyntheticJobCorpus } from '../src/replay/synthetic.js';

const root = 'fixtures/jobs-synthetic';
await rm(root, { recursive: true, force: true });
await mkdir(root, { recursive: true });
const store = new SnapshotStore(join(root));
for (const snapshot of generateSyntheticJobCorpus()) {
  await store.save(snapshot);
}
console.log('nights:', 10);

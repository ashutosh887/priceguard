import { writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { projectBoard } from '../src/board/index.js';
import { SnapshotStore } from '../src/store/index.js';

const root = 'fixtures/live';
const dirents = await readdir(root, { withFileTypes: true });
const ids = dirents.filter((d) => d.isDirectory()).map((d) => d.name);
const snapshots = (await Promise.all(ids.map((id) => new SnapshotStore(root).list(id)))).flat();
const view = projectBoard({ snapshots, asOf: new Date() });

const out: Record<string, number> = {};
for (const row of view.rows) {
  const prices = row.cells.map((c) => c.price).filter((p): p is number => p !== null);
  if (prices.length === 0) continue;
  prices.sort((a, b) => a - b);
  const median = prices[Math.floor(prices.length / 2)]!;
  const tilt = row.cells.length % 2 === 0 ? 1.03 : 0.96;
  out[row.sku] = Math.round((median * tilt) / 10) * 10;
}
writeFileSync('seeds/own-prices.demo.json', JSON.stringify(out, null, 2) + '\n');
console.log(Object.keys(out).length, 'SKUs');

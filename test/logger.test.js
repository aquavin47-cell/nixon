// nixon/test/logger.test.js — check resolveDataDir: mode DEMO harus menulis
// ke data-demo/ supaya trade sintetis smoke test tidak mencemari data asli
// (statistik Mini App + laporan pagi). Mode normal tetap data/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Logger, resolveDataDir, readTrades } from '../src/logger.js';

let n = 0;
function check(name, fn) {
  n += 1;
  fn();
  console.log(`  ok ${n}. ${name}`);
}

check('resolveDataDir: tanpa NIXON_DEMO -> data/', () => {
  assert.equal(resolveDataDir('/x/nixon', {}), path.join('/x/nixon', 'data'));
});

check('resolveDataDir: NIXON_DEMO=1 -> data-demo/', () => {
  assert.equal(resolveDataDir('/x/nixon', { NIXON_DEMO: '1' }), path.join('/x/nixon', 'data-demo'));
});

check('resolveDataDir: NIXON_DEMO nilai lain -> data/ (hanya "1" yang demo)', () => {
  assert.equal(resolveDataDir('/x/nixon', { NIXON_DEMO: '0' }), path.join('/x/nixon', 'data'));
  assert.equal(resolveDataDir('/x/nixon', { NIXON_DEMO: 'true' }), path.join('/x/nixon', 'data'));
});

check('Logger demo menulis ke data-demo, data asli tidak tersentuh', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nixon-logger-'));
  const demo = new Logger(resolveDataDir(root, { NIXON_DEMO: '1' }));
  demo.trade({ kind: 'open', symbol: 'MOMTS' });
  demo.event('entry', { symbol: 'MOMTS' });
  assert.equal(readTrades(path.join(root, 'data-demo')).length, 1);
  assert.equal(fs.existsSync(path.join(root, 'data')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

console.log(`logger test: ${n} check lolos`);

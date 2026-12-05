// nixon/test/morning.test.js — check laporan pagi: statistik 24 jam +
// saran perbaikan dari data buatan (tanpa network, tanpa file nyata).
import assert from 'node:assert/strict';
import { generateMorningReport, wibParts, wibDateStr } from '../src/morning.js';

let n = 0;
function check(name, fn) {
  n += 1;
  fn();
  console.log(`  ok ${n}. ${name}`);
}

const nowMs = Date.now();
const iso = (hAgo) => new Date(nowMs - hAgo * 3600 * 1000).toISOString();

// 12 trade tertutup 24 jam terakhir: WR 42% (5/12), semua kalah lewat
// time-stop, runner menguntungkan, tier besar unggul, re-entry lebih bagus.
const closes24 = [
  { event: 'close', ts: iso(2), symbol: 'A', venue: 'pumpswap', tier: 'standard', entryNo: 1, reason: 'time_stop', pnlSol: 0.005, pnlPct: 5, holdMs: 61000 },
  { event: 'close', ts: iso(3), symbol: 'B', venue: 'pumpswap', tier: 'standard', entryNo: 1, reason: 'time_stop', pnlSol: -0.004, pnlPct: -4, holdMs: 61000 },
  { event: 'close', ts: iso(4), symbol: 'C', venue: 'pumpswap', tier: 'standard', entryNo: 1, reason: 'time_stop', pnlSol: -0.003, pnlPct: -3, holdMs: 61000 },
  { event: 'close', ts: iso(5), symbol: 'D', venue: 'bonding', tier: 'standard', entryNo: 1, reason: 'time_stop', pnlSol: -0.005, pnlPct: -5, holdMs: 61000 },
  { event: 'close', ts: iso(6), symbol: 'E', venue: 'pumpswap', tier: 'large', entryNo: 1, reason: 'time_stop', pnlSol: -0.012, pnlPct: -6, holdMs: 61000 },
  { event: 'close', ts: iso(7), symbol: 'F', venue: 'pumpswap', tier: 'standard', entryNo: 2, reason: 'time_stop', pnlSol: -0.002, pnlPct: -2, holdMs: 61000 },
  { event: 'close', ts: iso(8), symbol: 'G', venue: 'pumpswap', tier: 'standard', entryNo: 2, reason: 'fast_exit', pnlSol: 0.012, pnlPct: 12, holdMs: 25000 },
  { event: 'close', ts: iso(9), symbol: 'H', venue: 'pumpswap', tier: 'large', entryNo: 2, reason: 'fast_exit', pnlSol: 0.05, pnlPct: 25, holdMs: 28000 },
  { event: 'close', ts: iso(10), symbol: 'I', venue: 'bonding', tier: 'standard', entryNo: 3, reason: 'fast_exit', pnlSol: 0.06, pnlPct: 30, holdMs: 30000, extended: true },
  { event: 'close', ts: iso(11), symbol: 'J', venue: 'pumpswap', tier: 'large', entryNo: 2, reason: 'time_stop', pnlSol: -0.016, pnlPct: -8, holdMs: 61000 },
  { event: 'close', ts: iso(12), symbol: 'K', venue: 'pumpswap', tier: 'standard', entryNo: 3, reason: 'time_stop', pnlSol: -0.004, pnlPct: -4, holdMs: 61000 },
  { event: 'close', ts: iso(13), symbol: 'L', venue: 'pumpswap', tier: 'large', entryNo: 3, reason: 'fast_exit', pnlSol: 0.036, pnlPct: 18, holdMs: 30000, extended: true },
];
// 4 trade 24–48 jam lalu (pembanding).
const closesPrev = [
  { event: 'close', ts: iso(30), symbol: 'M', venue: 'pumpswap', tier: 'standard', entryNo: 1, reason: 'time_stop', pnlSol: 0.01, pnlPct: 10, holdMs: 61000 },
  { event: 'close', ts: iso(31), symbol: 'N', venue: 'pumpswap', tier: 'standard', entryNo: 1, reason: 'time_stop', pnlSol: 0.01, pnlPct: 10, holdMs: 61000 },
  { event: 'close', ts: iso(32), symbol: 'O', venue: 'pumpswap', tier: 'standard', entryNo: 1, reason: 'time_stop', pnlSol: -0.005, pnlPct: -5, holdMs: 61000 },
  { event: 'close', ts: iso(33), symbol: 'P', venue: 'pumpswap', tier: 'standard', entryNo: 1, reason: 'time_stop', pnlSol: -0.005, pnlPct: -5, holdMs: 61000 },
];
const events = [
  ...Array.from({ length: 11 }, (_, i) => ({ type: 'entry', ts: iso(2 + i) })),
  ...Array.from({ length: 3 }, (_, i) => ({ type: 'entry_skip', reason: 'modal-terbuka-penuh', ts: iso(3 + i) })),
  { type: 'entry_skip', reason: 're-entry-maks-9x', ts: iso(4) },
  { type: 'feed_error', ts: iso(5) },
  { type: 'feed_error', ts: iso(6) },
  { type: 'screen', ts: iso(1), screened: 20, candidates: ['QI', 'CLAUDIA'] },
];
const cfg = {
  trigger: { rise_pct_5m: 20 },
  exit: { runner_min_pnl_pct: 15 },
};

const report = generateMorningReport({
  cfg, nowMs, trades: [...closes24, ...closesPrev], events,
  watchlist: [{ symbol: 'QI' }, { symbol: 'TROLL' }],
});

check('laporan memuat header + ringkasan 24 jam', () => {
  assert.match(report, /Laporan Pagi nixon/);
  assert.match(report, /Trade: 12x/);
  assert.match(report, /Win 5x \/ Lose 7x/);
  assert.match(report, /WR 42%/);
  assert.match(report, /sebelumnya 4x/);
  assert.match(report, /Entry terpicu: 11x/);
  assert.match(report, /modal-terbuka-penuh 3x/);
  assert.match(report, /Feed error 24j: 2x/);
  assert.match(report, /Watchlist: 2 token \(QI, TROLL\)/);
  assert.match(report, /Screening terakhir: 20 token dicek, 2 lolos \(QI, CLAUDIA\)/);
  assert.match(report, /Runner: 2x/);
  assert.match(report, /Ubah Strategi/);
});
check('saran: WR rendah -> naikkan trigger', () => {
  assert.match(report, /Win rate 42% di bawah 50%/);
  assert.match(report, /menaikkan ambang trigger 5 mnt dari 20% ke 25%/);
});
check('saran: kalah dominan time-stop', () => {
  assert.match(report, /100% kekalahan lewat time-stop 60 dtk/);
});
check('saran: runner menguntungkan + tier besar unggul + re-entry bagus', () => {
  assert.match(report, /Runner extension menguntungkan/);
  assert.match(report, /Tier besar unggul dari tier standar/);
  assert.match(report, /Re-entry \(#2\/#3\) lebih bagus dari entry pertama/);
});
check('saran: feed error + modal penuh', () => {
  assert.match(report, /Feed error 2x dalam 24 jam/);
  assert.match(report, /Sering ditolak karena modal terbuka penuh \(3x\)/);
});

const empty = generateMorningReport({ cfg, nowMs, trades: [], events: [], watchlist: [] });
check('tanpa trade: laporan jujur + saran pantau dulu', () => {
  assert.match(empty, /Trade 24 jam terakhir: 0x/);
  assert.match(empty, /Belum ada trade 24 jam terakhir/);
  assert.match(empty, /Watchlist: 0 token/);
});

check('wibParts: jam + kunci hari valid', () => {
  const p = wibParts(new Date(nowMs));
  assert.ok(p.hour >= 0 && p.hour <= 23, `jam WIB ${p.hour}`);
  assert.match(p.dayKey, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(wibDateStr(new Date(nowMs)).length > 5);
});

console.log(`morning test: ${n} check lolos`);

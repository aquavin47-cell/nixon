// nixon/test/morning.test.js — check laporan pagi play support: statistik
// posisi 24 jam + saran dari data buatan (tanpa network, tanpa file nyata).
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
const H = 3600 * 1000;

// 10 posisi tertutup 24 jam terakhir: 6 support jebol/cut loss, 2 TP2,
// 1 trailing, 1 time-stop. Plus 3 parsial TP1 (bukan posisi terpisah).
const closes24 = [
  { event: 'close', ts: iso(2), symbol: 'A', entryNo: 1, reason: 'support_break', pnlSol: -0.008, pnlPct: -8, positionPnlSol: -0.008, entrySolInitial: 0.1, holdMs: 1 * H },
  { event: 'close', ts: iso(3), symbol: 'B', entryNo: 1, reason: 'support_break', pnlSol: -0.009, pnlPct: -9, positionPnlSol: -0.009, entrySolInitial: 0.1, holdMs: 1 * H },
  { event: 'close', ts: iso(4), symbol: 'C', entryNo: 1, reason: 'stop_loss', pnlSol: -0.012, pnlPct: -12, positionPnlSol: -0.012, entrySolInitial: 0.1, holdMs: 1 * H },
  { event: 'close', ts: iso(5), symbol: 'D', entryNo: 1, reason: 'support_break', pnlSol: -0.007, pnlPct: -7, positionPnlSol: -0.007, entrySolInitial: 0.1, holdMs: 1 * H },
  { event: 'close', ts: iso(6), symbol: 'E', entryNo: 2, reason: 'support_break', pnlSol: -0.01, pnlPct: -10, positionPnlSol: -0.01, entrySolInitial: 0.1, holdMs: 1 * H },
  { event: 'close', ts: iso(7), symbol: 'F', entryNo: 1, reason: 'stop_loss', pnlSol: -0.011, pnlPct: -11, positionPnlSol: -0.011, entrySolInitial: 0.1, holdMs: 1 * H },
  { event: 'close', ts: iso(8), symbol: 'G', entryNo: 1, reason: 'take_profit_1', partial: true, pnlSol: 0.01, pnlPct: 20, holdMs: 1 * H },
  { event: 'close', ts: iso(8), symbol: 'G', entryNo: 1, reason: 'take_profit_2', pnlSol: 0.022, pnlPct: 45, positionPnlSol: 0.032, entrySolInitial: 0.1, holdMs: 2 * H },
  { event: 'close', ts: iso(9), symbol: 'H', entryNo: 1, reason: 'take_profit_1', partial: true, pnlSol: 0.01, pnlPct: 20, holdMs: 1 * H },
  { event: 'close', ts: iso(9), symbol: 'H', entryNo: 1, reason: 'take_profit_2', pnlSol: 0.023, pnlPct: 46, positionPnlSol: 0.033, entrySolInitial: 0.1, holdMs: 2 * H },
  { event: 'close', ts: iso(10), symbol: 'I', entryNo: 2, reason: 'take_profit_1', partial: true, pnlSol: 0.01, pnlPct: 20, holdMs: 1 * H },
  { event: 'close', ts: iso(10), symbol: 'I', entryNo: 2, reason: 'trailing_stop', pnlSol: 0.005, pnlPct: 10, positionPnlSol: 0.015, entrySolInitial: 0.1, holdMs: 2 * H },
  { event: 'close', ts: iso(11), symbol: 'J', entryNo: 1, reason: 'time_stop', pnlSol: -0.002, pnlPct: -2, positionPnlSol: -0.002, entrySolInitial: 0.1, holdMs: 2 * H },
];
const closesPrev = [
  { event: 'close', ts: iso(30), symbol: 'M', entryNo: 1, reason: 'take_profit_2', pnlSol: 0.03, pnlPct: 45, positionPnlSol: 0.03, entrySolInitial: 0.1, holdMs: 2 * H },
  { event: 'close', ts: iso(31), symbol: 'N', entryNo: 1, reason: 'support_break', pnlSol: -0.008, pnlPct: -8, positionPnlSol: -0.008, entrySolInitial: 0.1, holdMs: 1 * H },
];
const events = [
  ...Array.from({ length: 10 }, (_, i) => ({ type: 'entry', ts: iso(2 + i) })),
  ...Array.from({ length: 3 }, (_, i) => ({ type: 'entry_skip', reason: 'modal-terbuka-penuh', ts: iso(3 + i) })),
  { type: 'feed_error', ts: iso(5) },
  { type: 'screen', ts: iso(1), screened: 88, candidates: ['AAA', 'BBB'] },
];
const cfg = {};

const report = generateMorningReport({
  cfg, nowMs, trades: [...closes24, ...closesPrev], events,
  watchlist: [{ symbol: 'AAA' }, { symbol: 'BBB' }],
});

check('laporan memuat header + ringkasan posisi 24 jam', () => {
  assert.match(report, /Laporan Pagi nixon/);
  assert.match(report, /Posisi tertutup: 10x/);
  assert.match(report, /Win 3x \/ Lose 7x/);
  assert.match(report, /WR 30%/);
  assert.match(report, /sebelumnya 2 posisi/);
  assert.match(report, /Entry terpicu: 10x/);
  assert.match(report, /modal-terbuka-penuh 3x/);
  assert.match(report, /Feed error 24j: 1x/);
  assert.match(report, /Watchlist: 2 token \(AAA, BBB\)/);
  assert.match(report, /Screening terakhir: 88 token dicek, 2 lolos \(AAA, BBB\)/);
  assert.match(report, /TP1 \(jual separuh\) tercapai: 3x/);
  assert.match(report, /Ubah Strategi/);
});
check('saran: support sering jebol -> syarat lebih ketat', () => {
  assert.match(report, /60% posisi berakhir support jebol\/cut loss/);
  assert.match(report, /sentuhan min 3x/);
});
check('saran: feed error + modal penuh', () => {
  assert.match(report, /Feed error 1x dalam 24 jam/);
  assert.match(report, /Sering ditolak karena modal terbuka penuh \(3x\)/);
});

const empty = generateMorningReport({ cfg, nowMs, trades: [], events: [], watchlist: [] });
check('tanpa trade: laporan jujur + saran pantau dulu', () => {
  assert.match(empty, /Posisi tertutup 24 jam terakhir: 0x/);
  assert.match(empty, /Belum ada posisi tertutup 24 jam terakhir/);
  assert.match(empty, /Watchlist: 0 token/);
});

check('wibParts: jam + kunci hari valid', () => {
  const p = wibParts(new Date(nowMs));
  assert.ok(p.hour >= 0 && p.hour <= 23, `jam WIB ${p.hour}`);
  assert.match(p.dayKey, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(wibDateStr(new Date(nowMs)).length > 5);
});

console.log(`morning test: ${n} check lolos`);

// nixon/test/exit.test.js — unit check keputusan exit: fast exit, time-stop 60 dtk,
// runner extension (ASUMSI), time-stop kedua 600 dtk, penomoran re-entry,
// PaperBroker per-venue. Dijalankan: npm test (node test/exit.test.js).
// Tanpa framework, tanpa network.
import assert from 'node:assert/strict';
import { evaluateExit, shouldExtendRunner, nextEntryNo, positionReturnPct } from '../src/strategy.js';
import { PaperBroker } from '../src/execution.js';
import { loadConfig } from '../src/config.js';

const cfg = loadConfig();
const T0 = Date.now() - 100 * 60_000;

let n = 0;
function check(name, fn) {
  n += 1;
  fn();
  console.log(`  ok ${n}. ${name}`);
}

// NOTE: posisi produksi menyimpan entryPriceUsd (bukan entryPrice) — test memakai
// nama field yang sama dengan produksi supaya mismatch field ketahuan.
function pos(over = {}) {
  return { entryPriceUsd: 100, openedAtMs: T0, extended: false, ...over };
}

// --- fast exit (+40% dalam 30 detik pertama, via HIGH candle) ---
check('exit: high +45% di detik ke-20 -> fast_exit (harga fill = level +40%)', () => {
  const r = evaluateExit(pos(), { h: 145.5, l: 100, c: 144 }, T0 + 20_000, cfg);
  assert.equal(r?.reason, 'fast_exit');
  assert.equal(r?.price, 140);
});
check('exit: high +45% di detik ke-30 (batas jendela) -> fast_exit', () => {
  const r = evaluateExit(pos(), { h: 145.5, l: 100, c: 144 }, T0 + 30_000, cfg);
  assert.equal(r?.reason, 'fast_exit');
});
check('exit: high +45% di detik ke-45 (lewat jendela 30 dtk) -> TIDAK fast_exit', () => {
  const r = evaluateExit(pos(), { h: 145.5, l: 100, c: 144 }, T0 + 45_000, cfg);
  assert.equal(r, null);
});
check('exit: high +39% di detik ke-20 (di bawah ambang) -> null', () => {
  const r = evaluateExit(pos(), { h: 139.5, l: 100, c: 139 }, T0 + 20_000, cfg);
  assert.equal(r, null);
});
check('exit: datar di detik ke-20 -> null', () => {
  assert.equal(evaluateExit(pos(), { h: 101, l: 99, c: 100 }, T0 + 20_000, cfg), null);
});

// --- time-stop 60 detik (TIDAK ada TP/SL tetap) ---
check('exit: umur 60 dtk, datar -> time_stop (harga = close)', () => {
  const r = evaluateExit(pos(), { h: 101, l: 99, c: 100.5 }, T0 + 60_000, cfg);
  assert.equal(r?.reason, 'time_stop');
  assert.equal(r?.price, 100.5);
});
check('exit: umur 59 dtk, datar -> null (belum time-stop)', () => {
  assert.equal(evaluateExit(pos(), { h: 101, l: 99, c: 100 }, T0 + 59_000, cfg), null);
});
check('exit: umur 60 dtk meski sedang +30% -> tetap time_stop (tanpa TP tetap)', () => {
  const r = evaluateExit(pos(), { h: 131, l: 129, c: 130 }, T0 + 60_000, cfg);
  assert.equal(r?.reason, 'time_stop');
});
check('exit: umur 60 dtk meski sedang -30% -> tetap time_stop (tanpa SL tetap)', () => {
  const r = evaluateExit(pos(), { h: 71, l: 69, c: 70 }, T0 + 60_000, cfg);
  assert.equal(r?.reason, 'time_stop');
});

// --- runner: time-stop kedua 600 detik bila extended ---
check('exit: extended, umur 300 dtk -> null', () => {
  assert.equal(evaluateExit(pos({ extended: true }), { h: 120, l: 115, c: 118 }, T0 + 300_000, cfg), null);
});
check('exit: extended, umur 600 dtk -> time_stop', () => {
  const r = evaluateExit(pos({ extended: true }), { h: 120, l: 115, c: 118 }, T0 + 600_000, cfg);
  assert.equal(r?.reason, 'time_stop');
  assert.equal(r?.price, 118);
});
check('exit: extended, umur 599 dtk -> null', () => {
  assert.equal(evaluateExit(pos({ extended: true }), { h: 120, l: 115, c: 118 }, T0 + 599_000, cfg), null);
});

// --- shouldExtendRunner (ASUMSI: +15% di 60 dtk -> perpanjang) ---
check('runner: +18% di 60 dtk -> perpanjang (true)', () => {
  assert.equal(shouldExtendRunner(pos(), { h: 119, l: 117, c: 118 }, T0 + 60_000, cfg), true);
});
check('runner: +5% di 60 dtk -> TIDAK perpanjang', () => {
  assert.equal(shouldExtendRunner(pos(), { h: 106, l: 104, c: 105 }, T0 + 60_000, cfg), false);
});
check('runner: +18% tapi baru 30 dtk -> TIDAK perpanjang (belum 60 dtk)', () => {
  assert.equal(shouldExtendRunner(pos(), { h: 119, l: 117, c: 118 }, T0 + 30_000, cfg), false);
});
check('runner: sudah extended -> TIDAK perpanjang lagi', () => {
  assert.equal(shouldExtendRunner(pos({ extended: true }), { h: 119, l: 117, c: 118 }, T0 + 60_000, cfg), false);
});
check('runner: tepat +15% (batas) -> perpanjang', () => {
  assert.equal(shouldExtendRunner(pos(), { h: 116, l: 114, c: 115 }, T0 + 60_000, cfg), true);
});

// --- nextEntryNo (re-entry tagging) ---
check('re-entry: nomor urut per mint', () => {
  const counts = new Map();
  assert.equal(nextEntryNo(counts, 'mintA'), 1);
  assert.equal(nextEntryNo(counts, 'mintA'), 2);
  assert.equal(nextEntryNo(counts, 'mintB'), 1);
  assert.equal(nextEntryNo(counts, 'mintA'), 3);
});
check('positionReturnPct: 100 -> 70 = -30%', () => {
  assert.equal(positionReturnPct(100, 70), -30);
});

// --- PaperBroker per-venue ---
check('paper: buy/sell pumpswap dengan fee 0,25%/sisi', () => {
  const b = new PaperBroker({ capitalSol: 1, slippagePct: 0.5 });
  const buy = b.buy({ mint: 'm1', symbol: 'T1', priceUsd: 1, solAmount: 0.1, solUsd: 65, venue: 'pumpswap' });
  assert.ok(buy.tokensReceived > 0);
  assert.ok(Math.abs(buy.feeSol - 0.00025) < 1e-9); // 0,1 SOL * 0,25% = 0,00025 SOL
  assert.equal(b.tokenBalance('m1'), buy.tokensReceived);
  const sell = b.sell({ mint: 'm1', symbol: 'T1', priceUsd: 1, tokens: buy.tokensReceived, solUsd: 65, venue: 'pumpswap' });
  assert.ok(sell.solReceived > 0 && sell.solReceived < 0.1); // fee + slippage memakan sedikit
  assert.equal(b.tokenBalance('m1'), 0);
});
check('paper: buy bonding curve memakai tarif aproksimasi yang sama (v1)', () => {
  const b = new PaperBroker({ capitalSol: 1, slippagePct: 0.5 });
  const buy = b.buy({ mint: 'm2', symbol: 'T2', priceUsd: 2, solAmount: 0.2, solUsd: 65, venue: 'pumpfun' });
  assert.ok(buy.tokensReceived > 0);
  assert.equal(buy.venue, 'pumpfun');
});
check('paper: saldo tidak cukup -> lempar error', () => {
  const b = new PaperBroker({ capitalSol: 0.05, slippagePct: 0.5 });
  assert.throws(
    () => b.buy({ mint: 'm3', symbol: 'T3', priceUsd: 1, solAmount: 0.1, solUsd: 65 }),
    /saldo tidak cukup/,
  );
});

console.log(`\nEXIT TEST: ${n} check lolos.`);

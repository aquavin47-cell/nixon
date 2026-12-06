// nixon/test/miniapp.test.js — check endpoint dashboard: /,
// /api/state, /api/trades, POST /api/stop + background embed. Dijalankan: npm test
// (node test/miniapp.test.js). Tanpa framework, tanpa network eksternal —
// server jalan di port ephemeral (0) dengan getState stub + trades.jsonl nyata.
import assert from 'node:assert/strict';
import { startMiniApp } from '../src/miniapp/server.js';

let n = 0;
function check(name, fn) {
  n += 1;
  fn();
  console.log(`  ok ${n}. ${name}`);
}

const nowMs = Date.now();
let stopCalled = false;
const stubState = () => ({
  mode: 'paper',
  dryRun: true,
  uptimeSec: 123,
  screenIntervalMin: 15,
  nextScreenAtMs: nowMs + 600_000,
  capitalSol: 1.0385,
  startCapitalSol: 1,
  peakCapitalSol: 1.0412,
  pnlTodaySol: 0.0385,
  tradesToday: 11,
  dayKey: '2026-12-06',
  wins: 3,
  losses: 8,
  positions: [
    {
      symbol: 'TEST',
      mint: 'TEST11111111111111111111111111111111111pump',
      venue: 'pumpfun',
      entryPriceUsd: 0.0000289,
      entrySol: 0.1,
      supportMcUsd: 28000,
      touches: 2,
      tp1Done: false,
      remainingFraction: 1,
      tokens: 10000,
      openedAtMs: nowMs - 30_000,
      entryNo: 2,
      currentPriceUsd: 0.000021,
      currentMcUsd: 21000,
      pnlSol: 0.01,
      pnlPct: 5,
      holdMs: 30_000,
      timeStopMs: 7_200_000,
      remainingMs: 30_000,
    },
  ],
  solUsd: 65,
  config: {
    filter: { bonding_mc_min_usd: 10000, bonding_mc_max_usd: 30000, pumpswap_mc_min_usd: 20000, pumpswap_mc_max_usd: 50000, min_age_hours: 0.5 },
    support: { min_touches: 2, min_bounce_pct: 8, entry_max_above_pct: 4 },
    exit: { sl_pct: 12, tp1_pct: 20, tp2_pct: 45, trailing_pct: 15, time_stop_min: 120 },
    size: { default_sol: 0.1 },
    risk: { max_open_positions: 3 },
    reentry: { max_entries_per_mint: 3 },
    data: { screen_interval_min: 30 },
  },
});

const server = startMiniApp(stubState, 0, () => { stopCalled = true; }, {
  saveParams: (patch) => {
    lastPatch = patch;
    if (patch['exit.tp1_pct'] != null && patch['exit.tp1_pct'] > 200) {
      return { ok: false, errors: ['TP1 jual separuh (%): harus 5–200'] };
    }
    return { ok: true, errors: [], applied: patch };
  },
});
let lastPatch = null;
await new Promise((r) => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;

try {
  // 1. Halaman utama: HTML + background + overlay.
  const page = await (await fetch(base + '/')).text();
  check('GET / mengembalikan HTML dashboard', () => {
    assert.match(page, /nixon/);
    assert.match(page, /Kalender PnL/);
    assert.doesNotMatch(page, /<h2>Posisi Terbuka<\/h2>/);
    assert.match(page, /Riwayat Trade/);
    assert.match(page, /Statistik/);
    assert.match(page, /Stop Bot/);
    assert.match(page, /Screening berikutnya/);
    assert.match(page, /Jam WIB/);
    assert.match(page, /Asia\/Jakarta/);
    assert.match(page, /Ubah Strategi/);
    assert.match(page, /Riwayat Trade/);
    assert.doesNotMatch(page, /Parameter \(read-only\)/);
    // Form parameter tidak boleh digambar ulang tiap poll 5 detik (angka yang
    // sedang diketik user tertimpa nilai server sebelum sempat disimpan).
    assert.match(page, /paramsLoaded/);
    assert.match(page, /freshParams/);
  });
  check('HTML memakai background + overlay', () => {
    assert.match(page, /data:image\/jpeg;base64,/);
    assert.match(page, /overlay/);
    const m = page.match(/data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/);
    assert.ok(m && m[1].length > 10_000, 'background base64 terlalu pendek');
    const buf = Buffer.from(m[1], 'base64');
    assert.equal(buf[0], 0xff);
    assert.equal(buf[1], 0xd8);
  });

  // 2. Route /bg.jpg sudah tidak ada (gambar di-embed sebagai data URI di HTML).
  const imgRes = await fetch(base + '/bg.jpg');
  check('GET /bg.jpg mengembalikan 404', async () => {
    assert.equal(imgRes.status, 404);
  });

  // 3. /api/state: gabungan status bot + statistik dari trades.jsonl.
  const st = await (await fetch(base + '/api/state')).json();
  check('/api/state JSON valid + posisi terbuka', () => {
    assert.equal(st.mode, 'paper');
    assert.equal(st.dryRun, true);
    assert.equal(st.capitalSol, 1.0385);
    assert.equal(st.positions.length, 1);
    assert.equal(st.positions[0].symbol, 'TEST');
    assert.equal(st.positions[0].supportMcUsd, 28000);
    assert.ok(st.stats && typeof st.stats.totalClosed === 'number');
    assert.ok(st.stats.byExitReason && st.stats.byVenue && st.stats.byEntryNo);
    assert.ok(st.stats.daily && typeof st.stats.daily === 'object', 'stats.daily untuk kalender PnL');
    for (const [day, d] of Object.entries(st.stats.daily)) {
      assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(typeof d.n === 'number' && typeof d.pnlSol === 'number');
    }
    assert.equal(st.screenIntervalMin, 15);
    assert.equal(typeof st.nextScreenAtMs, 'number');
    assert.ok(st.nextScreenAtMs > nowMs);
  });

  // 4. /api/trades: riwayat dari trades.jsonl (terbaru dulu, maks 100).
  const tr = await (await fetch(base + '/api/trades')).json();
  check('/api/trades JSON valid + kartu trade', () => {
    assert.ok(Array.isArray(tr.trades));
    assert.ok(tr.trades.length <= 100);
    for (const t of tr.trades) {
      assert.ok(t.symbol, 'trade tanpa symbol');
      assert.ok('pnlSol' in t, 'trade tanpa pnlSol');
      assert.ok('entryAt' in t && 'closeAt' in t, 'trade tanpa waktu entry/close');
    }
    if (tr.trades.length > 1) {
      assert.ok(new Date(tr.trades[0].closeAt) >= new Date(tr.trades[1].closeAt), 'trade tidak terbaru-dulu');
    }
  });

  // 6. GET /api/params: definisi + nilai parameter strategi.
  const pr = await (await fetch(base + '/api/params')).json();
  check('GET /api/params: defs + nilai saat ini', () => {
    assert.ok(Array.isArray(pr.defs) && pr.defs.length >= 10);
    assert.equal(pr.values['exit.tp1_pct'], 20);
    assert.equal(pr.values['exit.time_stop_min'], 120);
    assert.equal(pr.values['filter.pumpswap_mc_max_usd'], 50000);
  });

  // 7. POST /api/params valid -> 200 + saveParams dipanggil.
  const okRes = await fetch(base + '/api/params', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ 'exit.tp1_pct': 25 }),
  });
  const okJson = await okRes.json();
  check('POST /api/params valid: 200 + patch tersimpan', () => {
    assert.equal(okRes.status, 200);
    assert.equal(okJson.ok, true);
    assert.deepEqual(lastPatch, { 'exit.tp1_pct': 25 });
  });

  // 8. POST /api/params tidak valid -> 400 + errors.
  const badRes = await fetch(base + '/api/params', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ 'exit.tp1_pct': 500 }),
  });
  const badJson = await badRes.json();
  check('POST /api/params tidak valid: 400 + errors', () => {
    assert.equal(badRes.status, 400);
    assert.equal(badJson.ok, false);
    assert.ok(badJson.errors && badJson.errors.length > 0);
  });

  // 9. POST /api/params body bukan JSON -> 400.
  const junkRes = await fetch(base + '/api/params', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: 'bukan-json{',
  });
  check('POST /api/params body rusak: 400', async () => {
    assert.equal(junkRes.status, 400);
  });

  // 10. POST /api/stop memanggil onStop.
  const stopRes = await fetch(base + '/api/stop', { method: 'POST' });
  const stopJson = await stopRes.json();
  check('POST /api/stop ok + onStop dipanggil', () => {
    assert.equal(stopRes.status, 200);
    assert.equal(stopJson.ok, true);
    assert.equal(stopCalled, true);
  });

  // 11. Route tak dikenal -> 404.
  const nf = await fetch(base + '/api/tidak-ada');
  check('route tak dikenal 404', () => assert.equal(nf.status, 404));

  console.log(`miniapp test: ${n} check lolos`);
} finally {
  server.close();
}

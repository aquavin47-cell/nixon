// Mini App harus LIVE: halaman mem-polling /fragment, angka berubah
// mengikuti state bot (watchlist/waiting/funnel/kas/posisi), tanpa cache.
import assert from 'node:assert';
import { renderBody, startMiniApp } from '../src/miniapp.js';
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

const state = {
  status: 'online', lastRunAt: Date.now(), updatedAt: Date.now(),
  watched: 60, admitted: 41, provisional: 19, universeLabel: 'universe terfilter MC≥$20K@10m (provisional <10m), cap 60', youngestWatchedMin: 3.2, lastChecked: 18, lastSignals: 0, lastWaiting: 2,
  funnel: { tracking: 35, waiting: 2, signal: 0, invalid: 22, passed: 0, belum_dicek: 61 },
  lastCycle: { checked: 18, candleFailed: 1, candleEmpty: 0, candleSkipped: 12, durationSec: 27 },
  paper: {
    cashSol: 1, equitySol: 1, positions: [],
    stats: { closed: 0, totalPnlSol: 0, winRatePct: null, expectancyPct: null, ratioGtRecordClosed: 0 },
    history: [],
  },
};
const body1 = renderBody(state);
ok(body1.includes('Token dipantau') && body1.includes('>60<'), 'watchlist cap 60 tampil');
ok(body1.includes('universe terfilter') && body1.includes('admitted 41') && body1.includes('provisional 19'), 'label universe terfilter + admitted/provisional tampil');
ok(body1.includes('Waiting') && body1.includes('Belum dicek') && body1.includes('>61<'), 'waiting+funnel tampil');
ok(body1.includes('Kas paper') && body1.includes('1.0000 SOL'), 'kas tampil');
ok(body1.includes('Posisi terbuka') && body1.includes('Candle gagal') && body1.includes('1/18'), 'posisi+candle gagal tampil');

const server = startMiniApp({ port: 0, getState: () => state });
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
try {
  const page = await fetch(base + '/');
  const html = await page.text();
  ok(page.headers.get('cache-control')?.includes('no-store'), 'halaman no-store (anti cache WebView)');
  ok(html.includes('setInterval') && html.includes('15000') && html.includes("fetch('fragment'"), 'frontend polling /fragment tiap 15 dtk');
  ok(html.includes('id="app"') && html.includes('>60<') && html.includes('universe terfilter'), 'render awal terisi angka + label universe');

  // State bot berubah (siklus/polling berikut) -> fragment ikut berubah
  // tanpa reload halaman: inilah yang dulu beku.
  state.watched = 58; state.admitted = 40; state.provisional = 18; state.lastWaiting = 5;
  state.funnel = { tracking: 40, waiting: 5, signal: 1, invalid: 25, passed: 1, belum_dicek: 46 };
  state.lastCycle = { checked: 18, candleFailed: 0, candleEmpty: 1, candleSkipped: 3, durationSec: 31 };
  state.paper.cashSol = 0.8995; state.paper.equitySol = 0.9995;
  state.paper.positions = [{ name: 'Tok', symbol: 'TOK', mint: 'MINT', entryAt: Date.now(), entryPrice: 1, lastPrice: 1.1, entryMcUsd: 50000, athMcUsd: 100000, lastMcUsd: 55000, sizeSol: 0.1, signal: { depthPct: 50, ratio: 0.9 }, triggers: { tpMcUsd: 70000, slMcUsd: 37500 } }];
  const frag = await fetch(base + '/fragment');
  const fragHtml = await frag.text();
  ok(frag.headers.get('cache-control')?.includes('no-store'), 'fragment no-store');
  ok(fragHtml.includes('>58<') && fragHtml.includes('>46<') && fragHtml.includes('admitted 40'), 'fragment: watchlist+belum_dicek+admitted terbaru');
  ok(fragHtml.includes('0.8995 SOL') && fragHtml.includes('Posisi paper (1 terbuka)'), 'fragment: kas+posisi terbaru');

  // Regresi: state cooldown kosong tidak boleh throw saat render
  // (empty dipakai seksi cooldown; dulu TDZ -> header terkirim, body kosong).
  state.cooldown = { cashSol: 1, equitySol: 1, watched: 2, positions: [], history: [], journal: [], stats: { closed: 0, totalPnlSol: 0 }, lastScan: { checked: 2, signals: 0 } };
  for (const path of ['/', '/fragment']) {
    const r = await fetch(base + path);
    const t = await r.text();
    ok(r.status === 200 && t.length > 500 && t.includes('Play ke-2 cooldown') && t.includes('Tidak ada posisi cooldown'), `${path} dengan cooldown: body keluar`);
  }

  const api = await fetch(base + '/api/state');
  const apiState = await api.json();
  ok(api.headers.get('cache-control')?.includes('no-store') && apiState.watched === 58 && apiState.universeLabel.includes('terfilter') && apiState.funnel.waiting === 5, '/api/state live + no-store');
} finally {
  server.close();
}
console.log(`miniapp ${n} check PASS`);

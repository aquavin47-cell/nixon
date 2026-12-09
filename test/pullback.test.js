import assert from 'node:assert';
import { analyzeEpisode, upDownRatio, closedCandles, openPullbackPosition, evaluatePullbackExit, applyPullbackExit, pullbackStats, approxAthMcUsd, selectCandleChecks } from '../src/pullback.js';
import { parseGeckoPools, worthWatching, discoverNewPools } from '../src/discovery.js';
import { routeUpdate, extractCA, formatCaReport, pollingBackoffMs, describeError } from '../src/telegram.js';
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const cfg = {};
const base = 1700000000;
const mk = (i, o, h, l, c, v) => ({ ts: base + i * 300, o, h, l, c, v });
// ATH 100, beku saat low 70, close zona -50% rasio rendah -> waiting
let candles = [mk(0,40,60,38,55,1000), mk(1,55,85,54,80,2000), mk(2,80,100,78,95,3000), mk(3,95,96,70,74,500), mk(4,74,76,58,60,400), mk(5,60,62,48,50,100)];
ok(analyzeEpisode(candles, cfg).phase === 'waiting', 'rasio rendah menunggu');
// rasio hijau besar -> signal, gt1.2 tercatat
candles[5] = mk(5,48,55,47,50,2000);
let ep = analyzeEpisode(candles, cfg);
ok(ep.phase === 'signal' && ep.depthPct === 50 && ep.ratio > 0.8 && ep.ratioGtRecord, 'sinyal zona+rasio');
// sinyal lampau tidak dikejar
candles.push(mk(6,50,52,49,51,100));
ok(analyzeEpisode(candles, cfg).phase === 'passed', 'sinyal lampau passed');
// tembus -80% sebelum sinyal -> invalid
let dead = [mk(0,40,100,38,95,1000), mk(1,95,96,70,74,500), mk(2,74,75,15,20,900)];
ok(analyzeEpisode(dead, cfg).phase === 'invalid', 'tembus 80 invalid');
// lewat ATH beku -> invalid
let over = [mk(0,40,100,38,95,1000), mk(1,95,96,70,74,500), mk(2,74,101,73,99,900)];
ok(analyzeEpisode(over, cfg).phase === 'invalid', 'lewat ATH invalid');
// belum pullback 25% -> tracking
ok(analyzeEpisode([mk(0,40,100,90,95,1), mk(1,95,99,85,90,1)], cfg).phase === 'tracking', 'tracking');
// rasio tak hingga
ok(upDownRatio([mk(0,1,2,1,2,100)], 0, 0) === Infinity, 'rasio inf');
ok(upDownRatio([mk(0,2,2,1,2,100)], 0, 0) === null, 'rasio null');
// closedCandles membuang candle berjalan
const now = (base + 10 * 300) * 1000;
ok(closedCandles([mk(9,1,1,1,1,1), mk(10,1,1,1,1,1)], now).length === 1, 'candle tutup saja');
// paper TP/SL/time-stop + fee
const token = { mint: 'M', name: 'T', symbol: 'T', pairAddress: 'P', mcUsd: 50000 };
const pos = openPullbackPosition({ id: 1, token, signal: ep, price: 50, now: 1000, cfg });
ok(evaluatePullbackExit(pos, 70, 2000, cfg).type === 'tp', 'TP +40');
ok(evaluatePullbackExit(pos, 37.5, 2000, cfg).type === 'sl', 'SL -25');
ok(evaluatePullbackExit(pos, 50, 1000 + 12 * 3600e3, cfg).type === 'time_stop', 'time-stop');
const rec = applyPullbackExit(pos, { type: 'tp' }, 70, 70000, 3000, cfg);
ok(Math.abs(rec.pnlPct - 38.8) < 0.01, 'PnL TP fee 0,5%/sisi = +38,8%');
const stats = pullbackStats([rec]);
ok(stats.closed === 1 && stats.winRatePct === 100 && stats.ratioGtRecordClosed === 1, 'statistik + validasi 1.2');
// athMcUsd aproksimasi: entry MC 50K di harga 50, ATH 100 -> 100K (band <=200K)
ok(approxAthMcUsd(50000, 100, 50) === 100000 && pos.athMcUsd === 100000 && rec.athMcUsd === 100000, 'athMcUsd entry+exit');
ok(stats.athMcLe200k.closed === 1 && stats.athMcGt200k.closed === 0, 'band ATH MC <=200K');
const recHi = { ...rec, athMcUsd: 250000, totalPnlSol: -0.01, totalPnlPct: -10 };
const stats2 = pullbackStats([rec, recHi]);
ok(stats2.athMcGt200k.closed === 1 && stats2.athMcGt200k.winRatePct === 0 && stats2.athMcGt200k.expectancyPct === -10, 'band ATH MC >200K');
ok(approxAthMcUsd(null, 100, 50) === null && approxAthMcUsd(50000, 100, 0) === null, 'athMcUsd tak diketahui null');
// discovery parse + worth
const pools = parseGeckoPools({ data: [{ attributes: { address: 'PAIR', name: 'X', market_cap_usd: '50000', pool_created_at: new Date().toISOString(), volume_usd: { h24: '1000' } }, relationships: { base_token: { data: { id: 'solana_MINT' } } } }] });
ok(pools[0].mint === 'MINT' && worthWatching(pools[0], cfg), 'gecko pool segar');
ok(!worthWatching({ ageDays: 3, mcUsd: 50000 }, cfg), 'pool tua dibuang');
ok(!worthWatching({ ageDays: 7/24, mcUsd: 50000 }, cfg) && worthWatching({ ageDays: 5/24, mcUsd: 50000 }, cfg), 'watchlist maks 6 jam');
// new_pools: hanya dex pumpswap, dedupe antar halaman, termuda tercatat
const npNow = Date.parse('2026-12-09T13:30:00Z');
const npPool = (mint, dex, ageMin) => ({ attributes: { address: 'P'+mint, name: mint+' / SOL', fdv_usd: '60000', base_token_price_usd: '0.001', pool_created_at: new Date(npNow - ageMin*60000).toISOString(), volume_usd: { h24: '5000' } }, relationships: { base_token: { data: { id: 'solana_'+mint } }, dex: { data: { id: dex } } } });
const npPages = {
  1: { data: [npPool('BondA', 'pump-fun', 1), npPool('MigA', 'pumpswap', 2), npPool('MetA', 'meteora-dbc', 1)] },
  2: { data: [npPool('MigA', 'pumpswap', 2), npPool('MigB', 'pumpswap', 9)] },
};
const npState = {};
const np = await discoverNewPools({ state: npState, cfg: { pullback_new_pools_pages: 2, pullback_new_pools_delay_ms: 0, pullback_new_pools_cache_ms: 0 }, fetchJson: async (u) => npPages[Number(u.match(/page=(\d)/)[1])], sleepFn: async () => {}, now: npNow });
ok(np.pools.size === 2 && np.pools.has('MigA') && np.pools.has('MigB') && np.youngestMin === 2, 'new_pools filter pumpswap + dedupe + termuda');
ok(np.pools.get('MigA').venue === 'pumpswap' && np.pools.get('MigA').priceUsd === 0.001, 'new_pools venue+harga untuk watchlist');
// 429: backoff tercatat, poll berikut dalam jendela backoff tidak fetch
const err429 = new Error('429 x'); err429.status = 429; err429.retryAfterSec = 45;
const st429 = {}; let calls429 = 0;
const r429 = await discoverNewPools({ state: st429, cfg: { pullback_new_pools_pages: 3, pullback_new_pools_cache_ms: 0 }, fetchJson: async () => { calls429++; throw err429; }, sleepFn: async () => {}, now: npNow });
ok(calls429 === 1 && st429.newPools.nextAllowedAt === npNow + 45000, '429 berhenti + backoff retry_after');
const rBack = await discoverNewPools({ state: st429, cfg: { pullback_new_pools_cache_ms: 0 }, fetchJson: async () => { calls429++; return { data: [] }; }, sleepFn: async () => {}, now: npNow + 10000 });
ok(rBack.backoff === true && calls429 === 1, 'dalam backoff tidak fetch');
// telegram routing + CA
ok(extractCA('/cek ' + 'A'.repeat(40)) === 'A'.repeat(40), 'extract CA');
ok(routeUpdate({ message: { chat: { id: 1 }, text: '/status' } }, 1).type === 'status', 'route status');
ok(routeUpdate({ message: { chat: { id: 2 }, text: '/status' } }, 1).type === 'ignore', 'chat asing ignore');
ok(formatCaReport({ token: { name: 'T', symbol: 'T', mint: 'M', mcUsd: 50000, ageDays: 0.5, venue: 'pumpswap', volumeH24Usd: 1000 }, episode: ep }).includes('SINYAL'), 'laporan CA sinyal');
// cakupan: slot cadangan segar selalu ada, waiting termuda dulu,
// waiting tua/backlog rotasi tidak memakan semua slot (diagnosis VPS:
// waiting 8-9 umur dicek 12-30 jam, 0 sinyal)
const toks = [
  { mint: 'young', ageDays: 0.01, volumeH24Usd: 99999 },
  { mint: 'oldWaiting', ageDays: 1.5, volumeH24Usd: 10 },
  { mint: 'neverChecked', ageDays: 1.0, volumeH24Usd: 10 },
  { mint: 'recentlyChecked', ageDays: 0.02, volumeH24Usd: 99999 },
];
const cov = {
  young: { phase: 'tracking', lastCandleCheckAt: 1000 },
  oldWaiting: { phase: 'waiting', lastCandleCheckAt: 999999 },
  recentlyChecked: { phase: 'tracking', lastCandleCheckAt: 999999 },
};
const sel = selectCandleChecks(toks, cov, 3).map((t) => t.mint);
ok(sel[0] === 'young' && sel.includes('oldWaiting'), 'segar dapat slot cadangan, waiting tetap dicek');
// waiting muda mengalahkan waiting tua; segar tetap masuk walau waiting banyak
const many = [
  ...Array.from({length: 20}, (_, i) => ({ mint: 'oldW'+i, ageDays: 1, volumeH24Usd: 1 })),
  { mint: 'youngW', ageDays: 1/24, volumeH24Usd: 1 },
  { mint: 'fresh1', ageDays: 0.5/24, volumeH24Usd: 1 },
  { mint: 'fresh2', ageDays: 1.5/24, volumeH24Usd: 1 },
];
const manyCov = Object.fromEntries(many.map((t) => [t.mint, { phase: t.mint.includes('W') ? 'waiting' : 'tracking', lastCandleCheckAt: 1 }]));
const selMany = selectCandleChecks(many, manyCov, 6, { pullback_fresh_reserve_slots: 2 }).map((t) => t.mint);
ok(selMany.includes('fresh1') && selMany.includes('fresh2') && selMany.includes('youngW'), 'cadangan segar + waiting muda di tengah waiting tua');
ok(selectCandleChecks(toks, cov, 24).length === 4 && selectCandleChecks(toks, {}, 2)[0].mint === 'young', 'limit + tanpa state tie-break termuda');
// polling telegram: backoff eksponensial, 409, retry_after, sebab jaringan
ok(pollingBackoffMs(1, new Error('x')) === 5000 && pollingBackoffMs(3, new Error('x')) === 20000 && pollingBackoffMs(9, new Error('x')) === 60000, 'backoff eksponensial cap 60');
ok(pollingBackoffMs(1, { status: 409, message: '409' }) === 30000, 'backoff 409');
ok(pollingBackoffMs(1, { retryAfterSec: 17, message: '429' }) === 17000, 'backoff retry_after');
const netErr = new Error('fetch failed'); netErr.cause = { code: 'ECONNRESET' };
ok(describeError(netErr) === 'fetch failed (ECONNRESET)', 'sebab fetch failed tampil');
console.log(`pullback ${n} check PASS`);

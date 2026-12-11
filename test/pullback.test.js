import assert from 'node:assert';
import { analyzeEpisode, upDownRatio, closedCandles, openPullbackPosition, evaluatePullbackExit, applyPullbackExit, pullbackStats, approxAthMcUsd, selectCandleChecks, fetchCandles5mResult, validateEntryQuote, validateExitQuote, planInvalidation } from '../src/pullback.js';
import { createGeckoGate } from '../src/gecko.js';
import { parseGeckoPools, worthWatching, discoverNewPools, admissionStatus, mergeWatchEntries, universeLabel } from '../src/discovery.js';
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
// kedalaman terakhir selalu terisi untuk coverage (prioritas cek):
// tracking vs ATH berjalan, waiting vs ATH beku, <3 candle pun ada.
ok(Math.abs(analyzeEpisode([mk(0,40,100,90,95,1), mk(1,95,99,85,90,1), mk(2,90,92,80,82,1)], cfg).depthPct - 18) < 1e-9, 'depth tracking tersimpan');
ok(Math.abs(analyzeEpisode([mk(0,40,100,90,70,1)], cfg).depthPct - 30) < 1e-9, 'depth <3 candle tersimpan');
ok(Math.abs(analyzeEpisode(dead, cfg).depthPct - 80) < 1e-9, 'depth invalid tersimpan');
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
ok(evaluatePullbackExit(pos, null, 1000 + 12 * 3600e3, cfg)?.valuationStatus === 'mark_fallback', 'quote gagal: time-stop tetap dievaluasi mark_fallback');
ok(evaluatePullbackExit(pos, null, 2000, cfg) === null, 'quote gagal sebelum TS: TP/SL tidak dipicu harga basi');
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
// cakupan (diagnosis semalam 2026-12-09/10: watchlist 120 termuda
// 1 menit, waiting 2-3, 0 sinyal): invalid/passed keluar dari cek,
// waiting di zona dulu, kedalaman -25 s.d. -40% mendekati zona,
// waiting sisanya, umur 10-120 menit rotasi cek terlama, lalu sisanya.
const min = (m) => m / 1440;
const toks = [
  { mint: 'newborn', ageDays: min(3) },
  { mint: 'deadInvalid', ageDays: min(60) },
  { mint: 'donePassed', ageDays: min(45) },
  { mint: 'wait1', ageDays: min(90) },
  { mint: 'midOldCheck', ageDays: min(60) },
  { mint: 'midNever', ageDays: min(30) },
  { mint: 'midRecent', ageDays: min(20) },
  { mint: 'oldToken', ageDays: min(300) },
];
const cov = {
  newborn: { phase: 'tracking', lastCandleCheckAt: 0 },
  deadInvalid: { phase: 'invalid', lastCandleCheckAt: 0 },
  donePassed: { phase: 'passed', lastCandleCheckAt: 0 },
  wait1: { phase: 'waiting', lastCandleCheckAt: 999999 },
  midOldCheck: { phase: 'tracking', lastCandleCheckAt: 1000 },
  midRecent: { phase: 'tracking', lastCandleCheckAt: 999999 },
  oldToken: { phase: 'tracking', lastCandleCheckAt: 0 },
};
const sel = selectCandleChecks(toks, cov, 24).map((t) => t.mint);
ok(!sel.includes('deadInvalid') && !sel.includes('donePassed'), 'invalid/passed keluar dari cek candle');
ok(sel[0] === 'wait1', 'waiting dicek pertama');
ok(sel.indexOf('midNever') < sel.indexOf('midOldCheck') && sel.indexOf('midOldCheck') < sel.indexOf('midRecent'), 'umur 10-120 rotasi cek terlama');
ok(!sel.includes('newborn') && sel[sel.length - 1] === 'oldToken', 'newborn <10 menit tidak dicek, token tua terakhir');
// batas newborn 10 menit: umur 10-14 menit kini ikut rotasi umur,
// di bawah 10 tetap keluar kecuali kedalamannya mendekati zona.
{
  const t10 = [
    { mint: 'age9', ageDays: min(9) },
    { mint: 'age10', ageDays: min(10) },
    { mint: 'age12', ageDays: min(12) },
    { mint: 'youngNear', ageDays: min(6) },
  ];
  const c10 = {
    age9: { phase: 'tracking', depthPct: 5, lastCandleCheckAt: 0 },
    age10: { phase: 'tracking', depthPct: 5, lastCandleCheckAt: 0 },
    age12: { phase: 'tracking', depthPct: 5, lastCandleCheckAt: 0 },
    youngNear: { phase: 'tracking', depthPct: 32, lastCandleCheckAt: 0 },
  };
  const s10 = selectCandleChecks(t10, c10, 24).map((t) => t.mint);
  ok(!s10.includes('age9') && s10.includes('age10') && s10.includes('age12'), 'batas cek newborn 10 menit');
  ok(s10[0] === 'youngNear', 'newborn mendekati zona tetap dicek');
}
// kedalaman -25 s.d. -40% di atas rotasi umur (dan waiting jauh),
// waiting di zona tetap paling dulu; terdalam = paling dekat zona.
{
  const td = [
    { mint: 'ageNever', ageDays: min(30) },
    { mint: 'nearShallow', ageDays: min(300) },
    { mint: 'nearDeep', ageDays: min(300) },
    { mint: 'waitFar', ageDays: min(60) },
    { mint: 'waitZone', ageDays: min(60) },
    { mint: 'tooShallow', ageDays: min(300) },
    { mint: 'nearInvalid', ageDays: min(60) },
  ];
  const cd = {
    nearShallow: { phase: 'tracking', depthPct: 27, lastCandleCheckAt: 0 },
    nearDeep: { phase: 'waiting', depthPct: 38, lastCandleCheckAt: 999999 },
    waitFar: { phase: 'waiting', depthPct: 10, lastCandleCheckAt: 0 },
    waitZone: { phase: 'waiting', depthPct: 50, lastCandleCheckAt: 999999 },
    tooShallow: { phase: 'tracking', depthPct: 24.9, lastCandleCheckAt: 0 },
    nearInvalid: { phase: 'invalid', depthPct: 35, lastCandleCheckAt: 0 },
  };
  const sd = selectCandleChecks(td, cd, 24).map((t) => t.mint);
  ok(sd.join() === 'waitZone,nearDeep,nearShallow,waitFar,ageNever,tooShallow', 'prioritas kedalaman mendekati zona di atas rotasi umur');
  ok(selectCandleChecks(td, cd, 3).map((t) => t.mint).join() === 'waitZone,nearDeep,nearShallow', 'limit terisi zona + mendekati zona');
}
ok(selectCandleChecks(toks, cov, 3).map((t) => t.mint).join() === 'wait1,midNever,midOldCheck', 'limit terisi waiting + jendela sinyal');
// waiting banyak: semua waiting dulu, rotasi cek terlama di antara mereka
const manyW = Array.from({length: 30}, (_, i) => ({ mint: 'w'+i, ageDays: min(60) }));
const manyWCov = Object.fromEntries(manyW.map((t, i) => [t.mint, { phase: 'waiting', lastCandleCheckAt: i }]));
ok(selectCandleChecks(manyW, manyWCov, 24)[0].mint === 'w0', 'waiting rotasi cek terlama bila melebihi limit');
// new_pools berhenti paginasi bila halaman sudah lebih tua dari lookback
let npCalls = 0;
const npStop = await discoverNewPools({ state: {}, cfg: { pullback_new_pools_pages: 10, pullback_new_pools_delay_ms: 0, pullback_new_pools_cache_ms: 0, pullback_new_pools_lookback_min: 120 }, fetchJson: async () => { npCalls++; return { data: [npPool('OldMig', 'pumpswap', 300)] }; }, sleepFn: async () => {}, now: npNow });
ok(npCalls === 1 && npStop.fetched.length === 1, 'new_pools berhenti di halaman tua, hemat kuota');
// polling telegram: backoff eksponensial, 409, retry_after, sebab jaringan
ok(pollingBackoffMs(1, new Error('x')) === 5000 && pollingBackoffMs(3, new Error('x')) === 20000 && pollingBackoffMs(9, new Error('x')) === 60000, 'backoff eksponensial cap 60');
ok(pollingBackoffMs(1, { status: 409, message: '409' }) === 30000, 'backoff 409');
ok(pollingBackoffMs(1, { retryAfterSec: 17, message: '429' }) === 17000, 'backoff retry_after');
const netErr = new Error('fetch failed'); netErr.cause = { code: 'ECONNRESET' };
ok(describeError(netErr) === 'fetch failed (ECONNRESET)', 'sebab fetch failed tampil');
// --- beban API Gecko (2026-12-10: candle gagal 10/24 persisten) ---
// Gerbang: pacing antar dispatch + prioritas candle di atas discovery.
{
  let vt = 0; const dispatched = [];
  const gate = createGeckoGate({
    nowFn: () => vt,
    sleepFn: async (ms) => { vt += ms; },
    fetchImpl: async (url) => { dispatched.push([url, vt]); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ url }) }; },
  });
  const cfgG = { pullback_gecko_min_gap_ms: 3000 };
  const p1 = gate.fetchJson('low1', { priority: 1, cfg: cfgG });
  const p2 = gate.fetchJson('low2', { priority: 1, cfg: cfgG });
  const p3 = gate.fetchJson('candle', { priority: 0, cfg: cfgG });
  await Promise.all([p1, p2, p3]);
  ok(dispatched.map((d) => d[0]).join() === 'low1,candle,low2', 'gerbang: candle mendahului discovery antre');
  ok(dispatched[1][1] - dispatched[0][1] >= 3000 && dispatched[2][1] - dispatched[1][1] >= 3000, 'gerbang: pacing minimum antar dispatch');
}
// Gerbang: 429 -> backoff global, panggilan berikut ditolak cepat
// tanpa dispatch bila sisa backoff melebihi kesabaran pemanggil.
{
  let vt = 0; let calls = 0;
  const gate = createGeckoGate({
    nowFn: () => vt,
    sleepFn: async (ms) => { vt += ms; },
    fetchImpl: async () => { calls++; return { ok: false, status: 429, headers: { get: (h) => h === 'retry-after' ? '45' : null }, json: async () => ({}) }; },
  });
  const cfgG = { pullback_gecko_min_gap_ms: 0 };
  await gate.fetchJson('a', { priority: 0, cfg: cfgG }).catch((e) => ok(e.status === 429 && e.retryAfterSec === 45, 'gerbang 429 retry_after'));
  await gate.fetchJson('b', { priority: 1, cfg: cfgG, maxBackoffWaitMs: 0 }).catch((e) => ok(e.status === 429 && e.retryAfterSec === 45, 'backoff global: discovery ditolak cepat'));
  ok(calls === 1, 'backoff global: tidak ada dispatch tambahan');
  vt += 46000;
  await gate.fetchJson('c', { priority: 0, cfg: cfgG }).catch(() => {});
  ok(calls === 2, 'sesudah backoff lewat dispatch jalan lagi');
}
{ // deadline antrean: job menunggu pacing melewati deadline ditolak 408
  let vt=0; const gate=createGeckoGate({nowFn:()=>vt,sleepFn:async ms=>{vt+=ms},fetchImpl:async()=>({ok:true,status:200,headers:{get:()=>null},json:async()=>({})})});
  const cfgG={pullback_gecko_min_gap_ms:60000};
  const p1=gate.fetchJson('a',{priority:0,cfg:cfgG});
  await gate.fetchJson('b',{priority:0,cfg:cfgG,deadlineMs:1000}).catch(e=>ok(e.status===408&&e.queueDeadline,'antrean melewati deadline ditolak cepat'));
  await p1;
}
// Candle: satu percobaan tanpa retry, gagal di-cache per batas 5 menit.
{
  let calls = 0;
  const err = new Error('429 x'); err.status = 429; err.retryAfterSec = 30;
  const deps = { now: 1700000100000, fetchJson: async () => { calls++; throw err; } };
  const r1 = await fetchCandles5mResult('PAIR429', {}, deps);
  const r2 = await fetchCandles5mResult('PAIR429', {}, deps);
  ok(r1.failed && r1.rateLimited && r1.retryAfterSec === 30 && calls === 1, 'candle 429: tanpa retry');
  ok(r2.cached && r2.rateLimited && calls === 1, 'candle gagal di-cache per batas 5 menit');
  const okDeps = { now: 1700000100000, fetchJson: async () => ({ data: { attributes: { ohlcv_list: [[1700000000, 1, 2, 0.5, 1.5, 100]] } } }) };
  const r3 = await fetchCandles5mResult('PAIROK', {}, okDeps);
  ok(!r3.failed && r3.candles.length === 1 && r3.candles[0].c === 1.5, 'candle sukses terparse');
}
// new_pools cacheOnly: discovery siklus tidak menarik halaman lagi.
{
  let calls = 0;
  const r = await discoverNewPools({ state: {}, cfg: {}, fetchJson: async () => { calls++; return { data: [] }; }, sleepFn: async () => {}, now: npNow, cacheOnly: true });
  ok(calls === 0 && r.cached && r.fetched.join() === 'cache', 'new_pools cacheOnly tanpa fetch');
}

// --- admission universe terfilter (2026-12-10: cap 60, MC>=$20K@>=10m,
// provisional <10m, cek candle tetap 18; rasio strategi tidak berubah) ---
{
  const acfg = { pullback_max_watched: 60, pullback_admission_min_mc_usd: 20000, pullback_admission_min_age_min: 10 };
  ok(admissionStatus({ ageDays: min(5), mcUsd: 8000 }, acfg) === 'provisional', 'admission: <10m MC kecil provisional');
  ok(admissionStatus({ ageDays: min(5), mcUsd: 25000 }, acfg) === 'admitted', 'admission: <10m MC cukup admitted');
  ok(admissionStatus({ ageDays: min(10), mcUsd: 20000 }, acfg) === 'admitted', 'admission: >=10m MC=20K admitted');
  ok(admissionStatus({ ageDays: min(30), mcUsd: 19999 }, acfg) === null, 'admission: >=10m MC<20K ditolak');
  ok(universeLabel(acfg).includes('terfilter') && universeLabel(acfg).includes('cap 60'), 'label universe terfilter cap 60');
  const nowA = Date.parse('2026-12-10T06:00:00Z');
  const mkTok = (mint, ageMin, mcUsd) => ({ mint, pairAddress: 'P'+mint, name: mint, symbol: mint, venue: 'pumpswap', mcUsd, priceUsd: 0.001, volumeH24Usd: 1000, pairCreatedAt: nowA - ageMin*60000, ageDays: min(ageMin) });
  // provisional menyeberang 10m tanpa data segar: pending, tidak dibuang MC basi
  let r = mergeWatchEntries({ Prov: { ...mkTok('Prov', 12, 8000), admission: 'provisional', lastSeen: nowA - 7*60000 } }, [], acfg, nowA, {});
  ok(r.entries.length === 1 && r.entries[0].admissionPending === true && r.pendingRefresh === 1, 'provisional menyeberang 10m pending refresh, bukan dibuang');
  // MC refresh <20K -> keluar universe; refresh >=20K -> admitted
  r = mergeWatchEntries({ Prov: { ...mkTok('Prov', 12, 8000), admission: 'provisional', lastSeen: nowA - 7*60000 } }, [mkTok('Prov', 12, 15000)], acfg, nowA, {});
  ok(r.entries.length === 0 && r.admissionRejected === 1, 'refresh MC<20K pada >=10m ditolak');
  r = mergeWatchEntries({ Prov: { ...mkTok('Prov', 12, 8000), admission: 'provisional', lastSeen: nowA - 7*60000 } }, [mkTok('Prov', 12, 30000)], acfg, nowA, {});
  ok(r.entries.length === 1 && r.entries[0].admission === 'admitted' && r.entries[0].mcUsd === 30000, 'refresh MC>=20K admitted');
  // sekali admitted, MC turun (koreksi ke zona) tidak mengusir
  r = mergeWatchEntries({ Adm: { ...mkTok('Adm', 30, 50000), admission: 'admitted', lastSeen: nowA } }, [mkTok('Adm', 35, 12000)], acfg, nowA, {});
  ok(r.entries.length === 1 && r.entries[0].admission === 'admitted', 'admitted tetap walau MC turun');
  // token baru >=10m MC kecil tidak masuk; provisional baru masuk
  r = mergeWatchEntries({}, [mkTok('SmallOld', 60, 5000), mkTok('Young', 3, 5000), mkTok('BigOld', 60, 50000)], acfg, nowA, {});
  ok(r.entries.map((e) => e.mint).sort().join() === 'BigOld,Young' && r.admitted === 1 && r.provisional === 1, 'admission token masuk + hitungan admitted/provisional');
  // cap 60: waiting tua dilindungi, terminal terbuang duluan
  const many = {}; const covMany = {};
  for (let i = 0; i < 70; i++) { const m = 'T'+i; many[m] = { ...mkTok(m, 20 + i, 50000), admission: 'admitted', lastSeen: nowA }; }
  many.WaitOld = { ...mkTok('WaitOld', 300, 50000), admission: 'admitted', lastSeen: nowA };
  many.DeadYoung = { ...mkTok('DeadYoung', 15, 50000), admission: 'admitted', lastSeen: nowA };
  covMany.WaitOld = { phase: 'waiting', depthPct: 50, lastCandleCheckAt: nowA };
  covMany.DeadYoung = { phase: 'invalid', depthPct: 90, lastCandleCheckAt: nowA };
  r = mergeWatchEntries(many, [], acfg, nowA, covMany);
  ok(r.entries.length === 60 && r.entries.some((e) => e.mint === 'WaitOld') && !r.entries.some((e) => e.mint === 'DeadYoung'), 'cap 60: waiting dilindungi, terminal terbuang');
}
// --- guard kewarasan data (insiden Snowball 2026-12-10 trade #4) ---
{
  // Angka persis insiden: kedalaman -50,47%, athMc $197.556, close
  // sinyal tersirat athMc*(1-depth)/supply; quote live rusak skala.
  const ath = 0.0001974, depthPct = 50.47385526586604;
  const signal = { ath, signalClose: ath * (1 - depthPct / 100), depthPct };
  const bad = validateEntryQuote({ price: 1.498e-10, mcUsd: 0.15, signal }, cfg);
  ok(!bad.ok && bad.reason === 'mc_entry_terlalu_kecil', 'Snowball: MC $0,15 ditolak');
  // MC lolos lantai tapi harga menyimpang candle tetap ditolak.
  const bad2 = validateEntryQuote({ price: 1.498e-10, mcUsd: 97842, signal }, cfg);
  ok(!bad2.ok && bad2.reason === 'harga_entry_menyimpang_candle' && bad2.priceRatio < 1e-5, 'Snowball: harga menyimpang ~650.000x close ditolak');
  // Quote waras sekelas close + MC konsisten athMc*(1-depth) lolos;
  // gerakan live +30% sesudah close juga masih wajar.
  ok(validateEntryQuote({ price: signal.signalClose, mcUsd: 97842, signal }, cfg).ok, 'entry waras lolos guard');
  ok(validateEntryQuote({ price: signal.signalClose * 1.3, mcUsd: 97842 * 1.3, signal }, cfg).ok, 'entry bergerak +30% sesudah close lolos');
  ok(!validateEntryQuote({ price: signal.signalClose * 3, mcUsd: 97842 * 3, signal }, cfg).ok, 'entry 3x close ditolak');
  ok(!validateEntryQuote({ price: 0, mcUsd: 97842, signal }, cfg).ok, 'harga entry 0 ditolak');
  // Exit: lonjakan 1.019.338x ditahan, konfirmasi sekelas diterima,
  // TP overshoot normal (+62%) tidak disentuh guard.
  const posSnow = { entryPrice: 1.498e-10 };
  const hold = validateExitQuote(posSnow, 0.00015269688597572485, cfg);
  ok(!hold.ok && hold.reason === 'lonjakan_exit_mustahil' && hold.jump > 1e6, 'exit lonjakan mustahil ditahan');
  ok(validateExitQuote({ ...posSnow, suspectExitPrice: hold.suspectExitPrice }, 0.00015, cfg).confirmedSuspect, 'lonjakan terkonfirmasi cek kedua diterima');
  ok(!validateExitQuote({ ...posSnow, suspectExitPrice: hold.suspectExitPrice }, 0.00005, cfg).ok, 'konfirmasi beda kelas tetap ditahan');
  ok(validateExitQuote({ entryPrice: 100 }, 162, cfg).ok, 'overshoot TP +62% lolos guard exit');
  // Repair: kas 101425,0698 -> 1,0037, statistik mengecualikan #4,
  // idempoten, riwayat mentah tetap ada.
  const tradesSnow = [
    { event: 'entry', positionId: 3, mint: 'Q', name: 'QTC', symbol: 'QTC' },
    { event: 'exit', positionId: 3, mint: 'Q', closed: true, pnlSol: -0.03198145436798436, totalPnlSol: -0.03198145436798436, totalPnlPct: -31.98, athMcUsd: 36487 },
    { event: 'entry', positionId: 4, mint: 'AWKsu6bMNeh6fCcMvpSUag8ZV2foZ3eh5HmoefckLfTR', name: 'Snowball', symbol: 'Snowball' },
    { event: 'exit', positionId: 4, mint: 'AWKsu6bMNeh6fCcMvpSUag8ZV2foZ3eh5HmoefckLfTR', closed: true, pnlSol: 101424.06608601217, totalPnlSol: 101424.06608601217, totalPnlPct: 101424066.09, athMcUsd: 197556 },
  ];
  const bookSnow = { cashSol: 101425.0698, positions: [], nextId: 5 };
  const plan = planInvalidation(tradesSnow, bookSnow, 4, cfg);
  ok(plan.ok && Math.abs(plan.cashAfterSol - 1.0037) < 0.0001, 'repair Snowball: kas kembali 1,0037');
  const corrected = [...tradesSnow, { event: 'correction', invalidatesPositionId: 4, cashAdjustmentSol: plan.cashAdjustmentSol }];
  const stSnow = pullbackStats(corrected);
  ok(stSnow.closed === 1 && stSnow.invalidatedClosed === 1 && Math.abs(stSnow.totalPnlSol + 0.03198) < 0.0001, 'statistik mengecualikan trade invalid, mentah tetap');
  ok(!planInvalidation(corrected, bookSnow, 4, cfg).ok, 'repair idempoten: invalidasi kedua ditolak');
  ok(!planInvalidation(tradesSnow, bookSnow, 99, cfg).ok, 'repair posisi tak dikenal ditolak');
}
{
  const t=[{mint:'single',ageDays:60/1440,sources:['new_pools']},{mint:'overlap',ageDays:60/1440,sources:['new_pools','dexscreener']}];
  const c={single:{phase:'tracking',lastCandleCheckAt:1},overlap:{phase:'tracking',lastCandleCheckAt:999}};
  ok(selectCandleChecks(t,c,1)[0].mint==='overlap','overlap >=2 sumber dicek sebelum rotasi umur');
}
console.log(`pullback ${n} check PASS`);

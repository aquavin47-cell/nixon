// Test offline cek rug 30 detik: flag, skip, penalti skor, tangga chart.
import assert from 'node:assert';
import { evaluateRugFlags, staircaseCheck } from '../src/rug.js';
import { buildChecklist, scoreChecklist, formatReport } from '../src/screen.js';

const cfg = { mc_min_usd: 6000, mc_max_usd: 15000, age_min_days: 1, age_max_days: 4, min_volume_h24_usd: 500, rug_top_holder_min_sol: 2, rug_wallet_max_pct: 5, rug_max_flags: 1 };
const base = {
  mint: 'Abc111111111111111111111111111111111111pump', pairAddress: 'Pair111',
  name: 'Demo Meme', symbol: 'DEMO', links: [{ type: 'twitter', url: 'https://x.com/demo' }],
  mcUsd: 9800, priceUsd: 0.0000098, priceNative: 0.000000163, // SOL ±$60
  volumeH24Usd: 4200, txnsH24: { buys: 120, sells: 90 }, ageDays: 2.3, venue: 'pumpswap',
};
const goodOc = { mintRevoked: true, freezeRevoked: true, top10Pct: 18, top1Pct: 4, lpSeparated: true };
const goodRug = { scoreNormalised: 5, risks: [], lpLockedPct: 100, creatorBalancePct: 0.4, creatorTokens: [], creator: 'DevDemo', topHolders: [], insiderNetworks: [], graphInsidersDetected: 0, totalHolders: 320 };
const goodCluster = { checkedWallets: 6, knownSources: 5, freshWallets: 1, largestClusterPct: 0, largestClusterWallets: 0, freshCluster: false, clusters: [] };
const flatCandles = Array.from({ length: 20 }, (_, i) => { const o = 100 + (i % 3); return { o, h: o + 2, l: o - 2, c: o + (i % 2 ? -1 : 1), v: 100 }; });
const stairCandles = Array.from({ length: 20 }, (_, i) => { const o = 100 * Math.pow(1.02, i); return { o, h: o * 1.021, l: o * 0.999, c: o * 1.02, v: 100 }; });
const V = (over = {}) => ({ onchain: goodOc, rug: goodRug, cluster: goodCluster, candles: flatCandles, ...over });
let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };
const flagOf = (r, key) => r.flags.find((f) => f.key === key).status;

check('token bersih: 0 flag, tidak skip', () => {
  const r = evaluateRugFlags(base, V(), cfg);
  assert.equal(r.count, 0); assert.equal(r.skip, false); assert.equal(r.penalty, 0);
});
check('top holder di bawah 2 SOL = flag (proxy nilai posisi)', () => {
  const r = evaluateRugFlags(base, V({ onchain: { ...goodOc, top1Pct: 1 } }), cfg); // 1% x $9.8K / $60 = 1,6 SOL
  assert.equal(flagOf(r, 'top_holder_kecil'), 'flag');
});
check('tanpa harga SOL = belum, bukan flag/bersih', () => {
  const r = evaluateRugFlags({ ...base, priceNative: null }, V(), cfg);
  assert.equal(flagOf(r, 'top_holder_kecil'), 'belum');
});
check('wallet di atas 5% = flag eksplisit', () => {
  const r = evaluateRugFlags(base, V({ onchain: { ...goodOc, top1Pct: 6 } }), cfg);
  assert.equal(flagOf(r, 'wallet_besar'), 'flag');
});
check('bundle fresh cluster / insider besar = flag', () => {
  assert.equal(flagOf(evaluateRugFlags(base, V({ cluster: { ...goodCluster, freshCluster: true } }), cfg), 'bundle'), 'flag');
  assert.equal(flagOf(evaluateRugFlags(base, V({ rug: { ...goodRug, insiderNetworks: [{ holdingPct: 14 }] } }), cfg), 'bundle'), 'flag');
});
check('chart tangga terdeteksi, chart datar tidak', () => {
  assert.equal(staircaseCheck(stairCandles).flag, true);
  assert.equal(staircaseCheck(flatCandles).flag, false);
  assert.equal(flagOf(evaluateRugFlags(base, V({ candles: stairCandles }), cfg), 'tangga'), 'flag');
});
check('candle kurang = belum', () => {
  assert.equal(staircaseCheck(flatCandles.slice(0, 5)), null);
  assert.equal(flagOf(evaluateRugFlags(base, V({ candles: null }), cfg), 'tangga'), 'belum');
});
check('cluster bubblemap >=10% = flag', () => {
  const r = evaluateRugFlags(base, V({ cluster: { ...goodCluster, largestClusterPct: 14, largestClusterWallets: 3 } }), cfg);
  assert.equal(flagOf(r, 'bubblemap'), 'flag');
});
check('satu flag: skor dipotong 1,5, tidak skip', () => {
  const v = V({ onchain: { ...goodOc, top1Pct: 6 } });
  const r = evaluateRugFlags(base, v, cfg);
  assert.equal(r.count, 1); assert.equal(r.skip, false);
  const cl = buildChecklist(base, { ...v, narrative: { xStatus: 'ada' }, rug30: r }, cfg);
  assert.equal(scoreChecklist(cl, r), scoreChecklist(cl) - 1.5);
});
check('dua flag = SKIP dan laporan berlabel SKIP', () => {
  const v = V({ onchain: { ...goodOc, top1Pct: 6 }, cluster: { ...goodCluster, largestClusterPct: 14, largestClusterWallets: 3 } });
  const r = evaluateRugFlags(base, v, cfg);
  assert.equal(r.count, 2); assert.equal(r.skip, true);
  const cl = buildChecklist(base, { ...v, narrative: { xStatus: 'ada' }, rug30: r }, cfg);
  const text = formatReport({ token: base, onchain: v.onchain, rug: goodRug, cluster: v.cluster, rug30: r, checklist: cl, score: scoreChecklist(cl, r) });
  assert.ok(text.includes('SKIP'));
  assert.ok(text.includes('Cek rug 30 detik: 2 red flag'));
  assert.ok(text.includes('tidak dibuka paper trade'));
});
check('semua data kosong: 0 flag terkonfirmasi, semua belum', () => {
  const r = evaluateRugFlags({ ...base, priceNative: null }, { onchain: null, rug: null, cluster: null, candles: null }, cfg);
  assert.equal(r.count, 0); assert.equal(r.skip, false);
  assert.ok(r.flags.every((f) => f.status === 'belum'));
});

console.log(`rug test: ${n} check lolos`);

// Test offline filter/skor/checklist kureen.
import assert from 'node:assert';
import { passesFilter, buildChecklist, scoreChecklist, formatReport } from '../src/screen.js';
import { top10FromRugCheck } from '../src/rugcheck.js';

const cfg = { mc_min_usd: 6000, mc_max_usd: 15000, age_min_days: 1, age_max_days: 4, min_volume_h24_usd: 500 };
const base = {
  mint: 'Abc111111111111111111111111111111111111pump', pairAddress: 'Pair111',
  name: 'Demo Meme', symbol: 'DEMO', links: [{ type: 'twitter', url: 'https://x.com/demo' }],
  mcUsd: 9800, volumeH24Usd: 4200, txnsH24: { buys: 120, sells: 90 }, ageDays: 2.3, venue: 'pumpswap',
};
const goodOc = { mintRevoked: true, freezeRevoked: true, top10Pct: 18, top1Pct: 4, lpSeparated: true };
const goodRug = {
  scoreNormalised: 5, risks: [], lpLockedPct: 100, creatorBalancePct: 0.4, creatorTokens: [],
  creator: 'DevDemo', topHolders: [], insiderNetworks: [], graphInsidersDetected: 0, totalHolders: 320,
};
const goodCluster = { checkedWallets: 6, knownSources: 5, freshWallets: 1, largestClusterPct: 0, largestClusterWallets: 0, freshCluster: false, clusters: [] };
const goodNar = { xStatus: 'ada', websiteStatus: null };
const V = (over = {}) => ({ onchain: goodOc, rug: goodRug, cluster: goodCluster, narrative: goodNar, ...over });
let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };

check('token sesuai ebook lolos filter', () => assert.equal(passesFilter(base, cfg), true));
check('venue bukan pumpswap ditolak', () => assert.equal(passesFilter({ ...base, venue: 'pumpfun' }, cfg), false));
check('MC di luar 6-15K ditolak', () => {
  assert.equal(passesFilter({ ...base, mcUsd: 5000 }, cfg), false);
  assert.equal(passesFilter({ ...base, mcUsd: 20000 }, cfg), false);
});
check('umur di luar 1-4 hari ditolak', () => {
  assert.equal(passesFilter({ ...base, ageDays: 0.5 }, cfg), false);
  assert.equal(passesFilter({ ...base, ageDays: 6 }, cfg), false);
});
check('volume mati ditolak', () => assert.equal(passesFilter({ ...base, volumeH24Usd: 10 }, cfg), false));
check('tanpa sosial ditolak', () => assert.equal(passesFilter({ ...base, links: [] }, cfg), false));

check('skor 10 saat semua sumber verifikasi lolos', () => {
  assert.equal(scoreChecklist(buildChecklist(base, V(), cfg)), 10);
});
check('LP belum terpisah memotong bobot Top10', () => {
  const cl = buildChecklist(base, V({ onchain: { ...goodOc, lpSeparated: false } }), cfg);
  assert.equal(scoreChecklist(cl), 9.3);
});
check('mint/freeze aktif gagal dan menurunkan skor', () => {
  const cl = buildChecklist(base, V({ onchain: { ...goodOc, mintRevoked: false, freezeRevoked: false } }), cfg);
  assert.equal(scoreChecklist(cl), 8.5);
  assert.equal(cl.find((i) => i.label.includes('Mint authority')).status, 'gagal');
});
check('Top10 besar gagal', () => {
  const cl = buildChecklist(base, V({ onchain: { ...goodOc, top10Pct: 55, top1Pct: 30 } }), cfg);
  assert.equal(cl.find((i) => i.label.startsWith('Top10')).status, 'gagal');
  assert.ok(scoreChecklist(cl) < 8.5);
});
check('semua sumber gagal = belum, bukan lolos', () => {
  const cl = buildChecklist(base, { onchain: null, rug: null, cluster: null, narrative: {} }, cfg);
  for (const label of ['Mint authority', 'Freeze authority', 'Top10', 'Skor risiko RugCheck', 'Cluster terbesar', 'Dev kecil', 'LP burned']) {
    assert.equal(cl.find((i) => i.label.startsWith(label)).status, 'belum', label);
  }
});
check('item manual murni tetap belum', () => {
  const cl = buildChecklist(base, V(), cfg);
  for (const frag of ['Engagement organik', 'Narasi fase', 'orisinal', 'Meme/tema']) {
    assert.equal(cl.find((i) => i.label.includes(frag)).status, 'belum', frag);
  }
});
check('RugCheck rugged = gagal', () => {
  const cl = buildChecklist(base, V({ rug: { ...goodRug, rugged: true } }), cfg);
  assert.equal(cl.find((i) => i.label.startsWith('Skor risiko')).status, 'gagal');
});
check('dev pegang besar gagal', () => {
  const cl = buildChecklist(base, V({ rug: { ...goodRug, creatorBalancePct: 12 } }), cfg);
  assert.equal(cl.find((i) => i.label.startsWith('Dev kecil')).status, 'gagal');
});
check('cluster fresh satu sumber gagal', () => {
  const cl = buildChecklist(base, V({ cluster: { ...goodCluster, freshCluster: true, largestClusterPct: 14, largestClusterWallets: 3 } }), cfg);
  assert.equal(cl.find((i) => i.label.includes('fresh wallet')).status, 'gagal');
  assert.equal(cl.find((i) => i.label.startsWith('Cluster terbesar')).status, 'gagal');
});
check('akun X tidak ditemukan gagal', () => {
  const cl = buildChecklist(base, V({ narrative: { xStatus: 'tidak-ada' } }), cfg);
  assert.equal(cl.find((i) => i.label.startsWith('Proof post')).status, 'gagal');
});
check('top10FromRugCheck mengeluarkan LP', () => {
  const rug = {
    topHolders: [
      { address: 'LpAcct', owner: 'Pair111', pct: 40 },
      { address: 'A1', owner: 'W1', pct: 5 }, { address: 'A2', owner: 'W2', pct: 3 },
    ],
    knownAccounts: {}, markets: [{ pubkey: 'Pair111', liquidityA: 'LpAcct' }],
  };
  const r = top10FromRugCheck(rug, 'Pair111');
  assert.equal(r.top10Pct, 8);
  assert.equal(r.top1Pct, 5);
  assert.equal(r.lpSeparated, true);
});
check('format laporan memuat skor, RugCheck, cluster, level pantau, CA', () => {
  const cl = buildChecklist(base, V(), cfg);
  const text = formatReport({ token: base, onchain: goodOc, rug: goodRug, cluster: goodCluster, checklist: cl, score: scoreChecklist(cl) });
  assert.ok(text.includes('[kureen-screen]'));
  assert.ok(text.includes('10/10'));
  assert.ok(text.includes('RugCheck: skor 5/100'));
  assert.ok(text.includes('Cluster RPC'));
  assert.ok(text.includes('$20K / $10K / $6K'));
  assert.ok(text.includes(base.mint));
  assert.ok(text.includes('Bukan sinyal beli'));
});

console.log(`screen test: ${n} check lolos`);

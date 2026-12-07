// Test offline menu Telegram: deteksi CA, routing, otorisasi, format laporan.
import assert from 'node:assert';
import { extractCA, isAuthorized, routeUpdate, formatCaReport, verdictOf, menuText, statusText, positionsText, MAIN_KEYBOARD } from '../src/telegram.js';
import { buildChecklist, scoreChecklist } from '../src/screen.js';
import { evaluateRugFlags } from '../src/rug.js';

const cfg = { mc_min_usd: 6000, mc_max_usd: 15000, age_min_days: 1, age_max_days: 4, min_volume_h24_usd: 500, min_score: 5, rug_top_holder_min_sol: 2, rug_wallet_max_pct: 5, rug_max_flags: 1 };
const CA = '7xKz9mQpR4vN8sT2wY5bH3jF6dL1aC9eG2hJ4kMpump';
let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };

check('deteksi CA polos, /cek, dan di dalam kalimat', () => {
  assert.equal(extractCA(CA), CA);
  assert.equal(extractCA(`/cek ${CA}`), CA);
  assert.equal(extractCA(`tolong cek ${CA} dong`), CA);
  assert.equal(extractCA('/cek bukan-ca'), null);
  assert.equal(extractCA('halo bot'), null);
  assert.equal(extractCA('0OIl-bukan-base58-0OIl-bukan-base58-00'), null);
});

check('otorisasi hanya chat terdaftar', () => {
  assert.equal(isAuthorized(12345, '12345'), true);
  assert.equal(isAuthorized('12345', 12345), true);
  assert.equal(isAuthorized(999, '12345'), false);
  assert.equal(isAuthorized(12345, null), false);
});

const msg = (text, chat = 12345) => ({ message: { chat: { id: chat }, text } });
const cb = (data, chat = 12345) => ({ callback_query: { id: 'x', data, message: { chat: { id: chat } } } });

check('routing perintah dan tombol menu', () => {
  assert.equal(routeUpdate(msg('/start'), '12345').type, 'menu');
  assert.equal(routeUpdate(msg('/menu'), '12345').type, 'menu');
  assert.equal(routeUpdate(msg('/status'), '12345').type, 'status');
  assert.equal(routeUpdate(msg('/posisi'), '12345').type, 'positions');
  assert.equal(routeUpdate(msg('/bantuan'), '12345').type, 'help');
  assert.equal(routeUpdate(msg('/cek'), '12345').type, 'ask_ca');
  assert.equal(routeUpdate(msg(`/cek ${CA}`), '12345').type, 'check_ca');
  assert.equal(routeUpdate(msg(CA), '12345').ca, CA);
  assert.equal(routeUpdate(msg('/cek xyz'), '12345').type, 'bad_ca');
  assert.equal(routeUpdate(cb('menu:cek'), '12345').type, 'ask_ca');
  assert.equal(routeUpdate(cb('menu:status'), '12345').type, 'status');
  assert.equal(routeUpdate(cb('menu:posisi'), '12345').type, 'positions');
  assert.equal(routeUpdate(cb('menu:bantuan'), '12345').type, 'help');
});

check('chat asing diabaikan total', () => {
  assert.equal(routeUpdate(msg('/start', 999), '12345').type, 'ignore');
  assert.equal(routeUpdate(msg(CA, 999), '12345').type, 'ignore');
  assert.equal(routeUpdate(cb('menu:cek', 999), '12345').type, 'ignore');
  assert.equal(routeUpdate({}, '12345').type, 'ignore');
});

const base = {
  mint: CA, pairAddress: 'Pair111', name: 'Demo <Meme>', symbol: 'DEMO',
  links: [{ type: 'twitter', url: 'https://x.com/demo' }],
  mcUsd: 9800, priceUsd: 0.0000098, priceNative: 0.000000163,
  volumeH24Usd: 4200, txnsH24: { buys: 120, sells: 90 }, ageDays: 2.3, venue: 'pumpswap',
};
const goodOc = { mintRevoked: true, freezeRevoked: true, top10Pct: 18, top1Pct: 4, lpSeparated: true };
const goodRug = { scoreNormalised: 5, risks: [], lpLockedPct: 100, creatorBalancePct: 0.4, creatorTokens: [], creator: 'DevDemo', topHolders: [], insiderNetworks: [], graphInsidersDetected: 0, totalHolders: 320 };
const goodCluster = { checkedWallets: 6, knownSources: 5, freshWallets: 1, largestClusterPct: 0, largestClusterWallets: 0, freshCluster: false, clusters: [] };
const flat = Array.from({ length: 20 }, (_, i) => { const o = 100 + (i % 3); return { o, h: o + 2, l: o - 2, c: o + (i % 2 ? -1 : 1), v: 100 }; });
const candidate = (t, oc = goodOc) => {
  const v = { onchain: oc, rug: goodRug, cluster: goodCluster, narrative: { xStatus: 'ada' }, candles: flat };
  const rug30 = evaluateRugFlags(t, v, cfg);
  const checklist = buildChecklist(t, { ...v, rug30 }, cfg);
  return { token: t, onchain: oc, rug: goodRug, cluster: goodCluster, rug30, checklist, score: scoreChecklist(checklist, rug30) };
};

check('laporan CA rapi: skor, verdict, checklist, link, CA monospace, HTML aman', () => {
  const c = candidate(base);
  const html = formatCaReport(c, cfg);
  assert.match(html, /Hasil cek CA/);
  assert.match(html, /Skor pantau: <b>[\d.]+\/10<\/b>/);
  assert.match(html, /Layak pantau/);
  assert.match(html, /Cek rug 30 detik: 0 red flag/);
  assert.match(html, /Checklist ebook/);
  assert.match(html, /dexscreener\.com\/solana\/Pair111/);
  assert.match(html, /rugcheck\.xyz\/tokens\//);
  assert.ok(html.includes(`<code>${CA}</code>`));
  assert.ok(html.includes('Demo &lt;Meme&gt;')); // nama token di-escape
  assert.ok(html.length < 4096);
});

check('token di luar band tetap dianalisis, verdict menandai yang gagal', () => {
  const c = candidate({ ...base, mcUsd: 90000, ageDays: 0.2, venue: 'raydium' });
  const v = verdictOf(c, cfg);
  assert.equal(v.label, 'Di luar filter ebook');
  assert.match(v.note, /MC/);
  assert.match(v.note, /umur/);
  assert.match(formatCaReport(c, cfg), /Di luar filter ebook/);
});

check('>=2 red flag = verdict SKIP', () => {
  const c = candidate(base, { ...goodOc, top1Pct: 1, top10Pct: 30 }); // top holder kecil + wallet? top1 1% = flag kecil saja
  const c2 = candidate({ ...base }, { ...goodOc, top1Pct: 8 }); // wallet >5% = 1 flag
  assert.equal(c.rug30.count >= 1, true);
  const both = candidate(base, { ...goodOc, top1Pct: 8 });
  both.rug30 = { ...both.rug30, count: 2, skip: true };
  assert.equal(verdictOf(both, cfg).label, 'SKIP — cek rug');
  assert.match(formatCaReport(both, cfg), /SKIP/);
  assert.equal(c2.rug30.skip, false);
});

check('menu, status, posisi terformat', () => {
  assert.match(menuText(), /nixon-screen/);
  assert.equal(MAIN_KEYBOARD.inline_keyboard.flat().length, 4);
  const st = statusText({ status: 'online', lastRunAt: Date.now(), lastChecked: 33, lastNew: 1, candidates: [{}], paper: { enabled: true, equitySol: 1.02, cashSol: 0.9, positions: [{}], stats: { closed: 2, winRatePct: 50, expectancyPct: 3.2 } } });
  assert.match(st, /Status bot/); assert.match(st, /1\.0200 SOL/);
  const pos = positionsText({ enabled: true, equitySol: 1.01, cashSol: 0.9, positions: [{ name: 'Demo', symbol: 'DEMO', mint: CA, entryMcUsd: 9000, lastMcUsd: 12000, score: 7, sizeSol: 0.1, remainingFraction: 0.5, tp1Done: true, entryPrice: 1, lastPrice: 1.4 }] });
  assert.match(pos, /RUNNER/); assert.match(pos, /\+40\.0%/);
  assert.match(positionsText({ enabled: true, equitySol: 1, cashSol: 1, positions: [] }), /Tidak ada posisi/);
});

console.log(`telegram test: ${n} check lolos`);

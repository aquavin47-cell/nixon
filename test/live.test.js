// Test kesiapan live: dormant default, filter, risk, kill switch,
// tanda tangan lokal. Tanpa network, tanpa key sungguhan.
import assert from 'node:assert';
import crypto from 'node:crypto';
import { base58 } from '../src/burst-event.js';
import {
  parseSecretKey, walletFromEnv, signSerializedTx, liveMode, LIVE_CONFIRM_PHRASE,
  summarizeRugCheck, evaluateFilters, RiskGuard, Executor, LiveEngine,
  FilterComparison, filterReasonKey, formatTokenUiAmount,
} from '../src/live.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// Wallet dari seed acak test (bukan key sungguhan)
const seed = crypto.randomBytes(32);
const w = walletFromEnv({ SOLANA_PRIVATE_KEY: JSON.stringify([...seed]) });
ok(w.publicKey.length >= 32, 'pubkey turunan');
const secret64 = Buffer.concat([seed, w.pubkeyBytes]);
ok(parseSecretKey(base58(secret64)).seed.equals(seed), 'parse base58 64 byte');
ok(walletFromEnv({}) === null, 'tanpa env = tanpa wallet');

// Tanda tangan transaksi legacy buatan: 1 signer = wallet kita
{
  const msg = Buffer.concat([
    Buffer.from([1, 0, 1]), Buffer.from([2]), w.pubkeyBytes,
    Buffer.alloc(32, 7), Buffer.alloc(32, 9), Buffer.from([0]),
  ]);
  const tx = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), msg]);
  const signed = signSerializedTx(tx, w);
  ok(!signed.subarray(1, 65).equals(Buffer.alloc(64)), 'signature terisi');
  const pub = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: w.pubkeyBytes.toString('base64url') }, format: 'jwk' });
  ok(crypto.verify(null, msg, pub, signed.subarray(1, 65)), 'signature valid');
}

// Mode live: paper default, butuh dua kunci dari user
ok(liveMode({}).live === false && liveMode({}).dryRun === true, 'default paper');
ok(liveMode({ DRY_RUN: 'false' }).live === false, 'DRY_RUN saja tidak cukup');
ok(liveMode({ DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE }).live === true, 'dua kunci = live');

// Filter RugCheck fixture
const report = {
  totalHolders: 250, creator: 'Dev111', creatorBalance: 5e12,
  token: { supply: 1e15 }, mintAuthority: null, freezeAuthority: null,
  rugged: false, score_normalised: 12,
  knownAccounts: { Pool111: { name: 'bonding curve', type: 'pool' } },
  topHolders: [
    { owner: 'Pool111', pct: 55 }, { owner: 'A', pct: 6 }, { owner: 'B', pct: 4 },
    { owner: 'C', pct: 3 }, { owner: 'D', pct: 2 },
    ...['E','F','G','H','I','J'].map(owner => ({ owner, pct: 0 })),
  ],
  insiderNetworks: [{ tokenAmountPct: 3 }],
};
const enrich = summarizeRugCheck(report);
ok(enrich.top10Pct === 15, 'top10 di luar pool');
ok(Math.abs(enrich.devPct - 0.5) < 1e-9, 'dev pct');
const stream = { cumVolumeSol: 400, mcSol: 100, top3BuyerShare: 0.4 };
// Cache RugCheck bersih untuk test order: unverified ditolak,
// jadi order hanya dari kandidat terverifikasi bersih.
const seedClean = (eng, mint) => eng.enrichCache.set(mint,
  { at: Date.now(), ttlMs: 60000, value: enrich });
ok(evaluateFilters(enrich, stream).pass, 'filter lolos');
const lowH = evaluateFilters({ ...enrich, totalHolders: 20 }, stream);
ok(!lowH.pass && lowH.reasons.length === 0 && lowH.unverified.some(u => u.startsWith('holders_rendah')), 'holders fresh rendah = unverified ditolak');
const zeroH = evaluateFilters({ ...enrich, totalHolders: 0, top10Pct: 99, largestPct: 99 }, stream);
ok(!zeroH.pass && zeroH.unverified.includes('holders_belum_terindeks') && zeroH.unverified.includes('top10_belum_terindeks'), 'holders 0: unverified ditolak');
ok(!evaluateFilters({ ...enrich, totalHolders: 250, top10Pct: 99 }, stream).pass, 'top10 besar saat terindeks tetap ditolak');
ok(!evaluateFilters({ ...enrich, devPct: 5 }, stream).pass, 'dev besar ditolak');
ok(!evaluateFilters(enrich, { ...stream, top3BuyerShare: 0.9 }).pass, 'bundler proxy ditolak');
ok(!evaluateFilters(enrich, { ...stream, cumVolumeSol: 1 }).pass, 'fee proxy ditolak');
const unv = evaluateFilters(null, stream);
ok(!unv.pass && unv.unverified.length > 0, 'unverified tercatat dan ditolak');

// Risk guard + kill switch
{
  let kill = false;
  const r = new RiskGuard({ maxOpenPositions: 1, dailyLossLimitSol: 0.1, maxSizeSol: 0.25 }, () => kill);
  ok(r.canOpen('m1', 0.1).ok, 'risk lolos');
  ok(!r.canOpen('m1', 1).ok, 'size kegedean ditolak');
  r.recordOpen('m1', 0.1);
  ok(!r.canOpen('m2', 0.1).ok, 'posisi penuh ditolak');
  r.recordClose('m1', -0.2);
  ok(!r.canOpen('m2', 0.1).ok, 'batas rugi harian');
  ok(new RiskGuard({}, () => false).cfg.dailyLossLimitSol === 0.2, 'default batas rugi harian 0,2 SOL');
  ok(new RiskGuard({}, () => false).cfg.dailyProfitTargetSol === 1, 'default target profit harian +1 SOL');
  const rp = new RiskGuard({}, () => false);
  rp.recordOpen('p1', 0.1); rp.recordClose('p1', 0.99);
  ok(rp.canOpen('p2', 0.1).ok, 'PnL +0,99 SOL belum berhenti');
  rp.recordOpen('p2', 0.1); rp.recordClose('p2', 0.01);
  const blocked = rp.canOpen('p3', 0.1);
  ok(!blocked.ok && blocked.reasons.includes('target_profit_harian_tercapai'), 'PnL >= +1 SOL berhenti entry hari itu');
  ok(rp.canOpen('p3', 0.1, Date.now() + 24 * 3600e3).ok, 'hari WIB berikutnya entry jalan lagi');
  const r2 = new RiskGuard({}, () => kill);
  kill = true;
  ok(!r2.canOpen('m', 0.1).ok, 'kill switch memblokir');
}

// Executor dormant: dry-run tidak menyentuh network
{
  let calls = 0;
  const ex = new Executor({ env: {}, fetchFn: async () => { calls++; throw new Error('tidak boleh dipanggil'); } });
  const o = await ex.execute('buy', 'Mint111', { amountSol: 0.1 });
  ok(o.simulated && calls === 0, 'dry-run tanpa network');
  ok(ex.readiness().walletConfigured === false, 'readiness tanpa wallet');
}

// LiveEngine paper: sinyal tier terpilih -> order simulasi -> exit
{
  const logs = [];
  const eng = new LiveEngine({
    cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 18 },
    env: {}, log: r => logs.push(r), enrichmentEnabled: false,
  });
  const mint = 'MintBurst1111111111111111111111111111111';
  for (let i = 0; i < 10; i++)
    eng.onTrade({ mint, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1e-7 });
  await eng.onSignal('longgar', { mint, entryPriceSol: 1e-7, mcSol: 100 });
  ok(eng.stats.candidates === 0, 'tier lain diabaikan');
  seedClean(eng, mint);
  await eng.onSignal('awal5', { mint, entryPriceSol: 1e-7, mcSol: 100 });
  ok(eng.stats.orders === 1 && eng.positions.size === 1, 'order paper terbuka');
  const openSt = eng.state();
  ok(openSt.openPositions.length === 1 && openSt.openPositions[0].mint === mint
    && Math.abs(openSt.openPositions[0].unrealizedNetPct + 3) < 0.01, 'posisi terbuka tampil + unrealized -biaya model');
  ok(openSt.openPositions[0].entryMcSol === 100 && openSt.openPositions[0].currentMcSol === 100,
    'MC entry & MC sekarang posisi terbuka (harga x supply 1 miliar)');
  ok(openSt.paperBalance.startSol === 0.5 && openSt.paperBalance.balanceSol === 0.5
    && openSt.paperBalance.openExposureSol === 0.1, 'saldo paper mulai modal acuan 0,5, exposure terbuka 0,1');
  const pos = eng.positions.get(mint); pos.openedAt -= 21000;
  eng.onTrade({ mint, owner: 'x', side: 'buy', sol: 1, priceSol: 1.1e-7 });
  await new Promise(r => setTimeout(r, 10));
  ok(eng.stats.exits === 1, 'exit time tertutup');
  const exit = logs.find(l => l.event === 'order_exit');
  ok(Math.abs(exit.netPct - 7) < 0.01, 'net +7% sesudah biaya 3%');
  ok(logs.every(l => l.mode === 'paper'), 'semua log paper');
  const closeSt = eng.state();
  ok(closeSt.openPositions.length === 0 && closeSt.closedTrades.length === 1
    && Math.abs(closeSt.closedTrades[0].netPct - 7) < 0.01
    && Math.abs(closeSt.closedTrades[0].pnlSol - 0.007) < 1e-9, 'trade close terakhir tercatat');
  ok(closeSt.closedTrades[0].entryMcSol === 100 && closeSt.closedTrades[0].exitMcSol === 110,
    'MC entry & MC exit trade close');
  ok(Math.abs(closeSt.paperBalance.balanceSol - 0.507) < 1e-9
    && Math.abs(closeSt.paperBalance.realizedPnlSol - 0.007) < 1e-9, 'saldo paper = 0,5 + PnL order tertutup');
}

{
  const eng = new LiveEngine({ cfg: { tier: 'awal5' }, env: {}, log: () => {}, enrichmentEnabled: false });
  eng.onTrade({ mint: 'Sepi111', owner: 'a', side: 'buy', sol: 1, priceSol: 1e-7 }, 0);
  eng.onTrade({ mint: 'Aktif111', owner: 'a', side: 'buy', sol: 1, priceSol: 1e-7 }, 601000);
  eng.enrichCache.set('Sepi111', { at: 0, value: null });
  const c = eng.cleanup(601000);
  ok(!eng.stream.has('Sepi111') && eng.stream.has('Aktif111') && eng.enrichCache.size === 0 && c.removed >= 1, 'cleanup live buang mint sepi + cache kedaluwarsa');
}

// Perbandingan filter shadow: lolos vs ditolak per alasan, agregat saja
{
  ok(filterReasonKey('dev_26.574%>1%') === 'dev', 'normalisasi alasan dev');
  ok(filterReasonKey('top3_buyer_share_0.982>0.6') === 'top3_buyer_share', 'normalisasi top3');
  ok(filterReasonKey('holders_rendah_2<30_belum_terindeks') === 'holders_rendah', 'normalisasi holders rendah');
  const closed = [];
  const fc = new FilterComparison({ exitSec: 18, sizeSol: 0.1, roundTripCostPct: 3, maxPending: 2 },
    r => closed.push(r));
  const t0 = 1000000;
  const pass = fc.start({ mint: 'Lolos111', at: t0, entryPriceSol: 1e-7, pass: true, unverified: [] });
  pass.ordered = true;
  fc.start({ mint: 'Tolak111', at: t0, entryPriceSol: 1e-7, pass: false,
    reasons: ['dev_26.574%>1%', 'top3_buyer_share_0.982>0.6'], unverified: ['holders_belum_terindeks'] });
  fc.start({ mint: 'Tolak222', at: t0, entryPriceSol: 1e-7, pass: false, reasons: ['dev_9%>1%'] });
  ok(fc.pending.size === 2 && fc.dropped === 1, 'pending shadow dibatasi cap RAM, tertua dibuang');
  // Tolak111 naik +20% (gross) -> net +17; Tolak222 turun -10% -> net -13
  fc.onTrade({ mint: 'Tolak111', priceSol: 1.2e-7 }, t0 + 34000);
  fc.onTrade({ mint: 'Tolak222', priceSol: 0.9e-7 }, t0 + 34000);
  const st = fc.state();
  const bucket = k => st.buckets.find(b => b.key === k);
  ok(bucket('ditolak_filter').n === 2 && Math.abs(bucket('ditolak_filter').expectancyNetPct - 2) < 0.01, 'expectancy ditolak = (+17-13)/2');
  ok(bucket('alasan:dev').n === 2 && bucket('alasan:top3_buyer_share').n === 1, 'agregat per alasan, tumpang tindih');
  ok(bucket('unverified:holders_belum_terindeks').n === 1, 'agregat unverified per jenis');
  ok(closed.length === 2 && closed[0].decision === 'ditolak_filter' && closed[0].reasons.length === 2, 'detail tiap kandidat ke log');
  ok(fc.pending.size === 0 && st.closed === 2, 'pending bersih sesudah exit, tanpa riwayat di RAM');
  // Stale: tanpa trade sesudah entry, sweep memakai harga terakhir
  fc.start({ mint: 'Sepi111', at: t0, entryPriceSol: 1e-7, pass: false, unverified: ['rugcheck_tidak_tersedia'] });
  fc.sweep(t0 + 44000);
  const st2 = fc.state();
  ok(st2.buckets.find(b => b.key === 'ditolak_unverified').stale === 1, 'shadow stale dilabeli');
  // Bucket ditolak_unverified = Tolak111 (+17, holders unverified)
  // + Sepi111 stale (-3): expectancy rata-rata +7.
  ok(Math.abs(st2.buckets.find(b => b.key === 'ditolak_unverified').expectancyNetPct - 7) < 0.01, 'expectancy ditolak unverified teragregat');
}

// LiveEngine: kandidat ditolak filter tetap dinilai shadow, tanpa order
{
  const logs = [];
  const badReport = { ...report, creatorBalance: 2.6e14 }; // dev 26%
  const eng = new LiveEngine({
    cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 18 }, env: {},
    log: r => logs.push(r),
    fetchFn: async () => ({ ok: true, json: async () => badReport }),
  });
  const mint = 'MintDitolak1111111111111111111111111111';
  for (let i = 0; i < 10; i++)
    eng.onTrade({ mint, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1e-7 });
  eng.prefetch(mint); // pra-hitung di latar, entry tidak menunggu
  await new Promise(r => setTimeout(r, 10));
  ok(eng.stats.prefetchDone === 1 && eng.enrichCache.has(mint), 'prefetch RugCheck mengisi cache');
  await eng.onSignal('awal5', { mint, entryPriceSol: 1e-7, mcSol: 100 });
  ok(eng.stats.filterReject === 1 && eng.stats.orders === 0, 'ditolak dev, tidak order');
  ok(eng.filterCompare.pending.size === 1, 'kandidat ditolak masuk shadow');
  for (const c of eng.filterCompare.pending.values()) c.openedAt -= 21000;
  eng.onTrade({ mint, owner: 'x', side: 'buy', sol: 1, priceSol: 1.2e-7 });
  const cmp = logs.find(l => l.event === 'filter_compare_exit');
  ok(cmp && cmp.decision === 'ditolak_filter' && Math.abs(cmp.netPct - 17) < 0.01, 'hasil shadow kandidat ditolak tercatat +17%');
  const st = eng.state().filterCompare;
  ok(st.buckets.find(b => b.key === 'alasan:dev').expectancyNetPct === 17, 'Mini App state: expectancy alasan dev');
}
// Filter non-blocking + saring sampah: cache miss = unverified
// DITOLAK seketika (tidak menunggu RugCheck menggantung, tidak
// order); cache bersih + bundle >10% = order pada harga sinyal;
// bundle <=10%/tidak terukur ditolak gate walau filter bersih.
{
  const logs = [];
  const eng = new LiveEngine({
    cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 18, minBundlePct: 10 }, env: {},
    log: r => logs.push(r),
    fetchFn: () => new Promise(() => {}), // tidak pernah selesai
  });
  const mint = 'MintNonBlock111111111111111111111111111';
  for (let i = 0; i < 10; i++)
    eng.onTrade({ mint, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1.2e-7 });
  const t0 = Date.now();
  await eng.onSignal('awal5', { mint, at: t0, entryPriceSol: 1e-7, mcSol: 100,
    bundle: { measured: true, bundlePct: 35 } });
  ok(eng.stats.orders === 0 && eng.stats.filterReject === 1 && eng.stats.unverified === 1
    && eng.stats.filterCacheMiss === 1
    && logs.find(l => l.event === 'filter_reject').reasons
      .includes('unverified_rugcheck_tidak_tersedia'),
    'cache miss unverified ditolak paper, tidak menunggu RugCheck, tidak order');
  seedClean(eng, mint);
  await eng.onSignal('awal5', { mint, at: t0, entryPriceSol: 1e-7, mcSol: 100,
    bundle: { measured: true, bundlePct: 35 } });
  ok(eng.stats.orders === 1, 'cache bersih + bundle 35% order');
  const open = logs.find(l => l.event === 'order_open');
  ok(open.entryPriceSol === 1e-7 && open.decisionDelayMs < 1000 && open.filterNonBlocking === true,
    'entry harga sinyal, delay keputusan ~0');
  ok(eng.positions.get(mint).openedAt === t0, 'exit dihitung dari waktu sinyal');
  // Gate bundle pertahanan kedua: bersih tapi bundle kecil/tak terukur
  for (const [m2, bundle] of [
    ['MintBundleKecil11111111111111111111111', { measured: true, bundlePct: 10 }],
    ['MintBundleButa111111111111111111111111', { measured: false, reason: 'create_tidak_teramati' }],
  ]) {
    for (let i = 0; i < 10; i++)
      eng.onTrade({ mint: m2, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1.2e-7 });
    seedClean(eng, m2);
    await eng.onSignal('awal5', { mint: m2, entryPriceSol: 1e-7, mcSol: 100, bundle });
  }
  ok(eng.stats.orders === 1 && eng.stats.bundleReject === 2
    && logs.filter(l => l.event === 'bundle_reject').length === 2,
    'bundle <=10% dan tidak terukur ditolak gate walau filter bersih');
}
console.log(`live.test PASS ${n} check`);

// Saldo wallet on-chain: hanya LIVE yang fetch getBalance; paper tidak
{
  let rpcCalls = 0; const methods = [];
  const fetchFn = async (url, opts) => { rpcCalls++; const body = JSON.parse(opts.body); methods.push(body.method);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result: { context: { slot: 1 }, value: 1234567890 } }) }; };
  const liveEnv = { DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE,
    SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]), SOLANA_RPC_URL: 'https://rpc.example' };
  const eng = new LiveEngine({ cfg: { tier: 'awal5' }, env: liveEnv, log: () => {}, fetchFn, enrichmentEnabled: false });
  await new Promise(r => setTimeout(r, 10)); // refresh awal konstruktor
  const st = eng.state();
  ok(st.balance.mode === 'live' && st.balance.source === 'onchain' && Math.abs(st.balance.sol - 1.23456789) < 1e-9, 'LIVE: saldo wallet on-chain dari getBalance');
  ok(st.balance.walletPublicKey === eng.executor.wallet().publicKey && st.balance.updatedAt > 0 && st.balance.error === null, 'LIVE: pubkey + waktu update saldo');
  ok(methods.every(m => m === 'getBalance') && rpcCalls >= 1, 'LIVE: hanya getBalance yang dipanggil untuk saldo');
  clearInterval(eng._balanceTimer);
  // RPC gagal: angka terakhir dipertahankan + error tercatat
  eng.executor.fetchFn = async () => { throw new Error('rpc mati'); };
  eng.executor.walletBalance.at = 0;
  await eng.executor.refreshWalletBalance();
  ok(Math.abs(eng.executor.walletBalance.sol - 1.23456789) < 1e-9 && /rpc mati/.test(eng.executor.walletBalance.error), 'getBalance gagal: saldo terakhir + error, bukan karangan');
  // Paper: saldo paper, tanpa fetch saldo wallet
  let paperCalls = 0;
  const peng = new LiveEngine({ cfg: { tier: 'awal5' }, env: {}, log: () => {},
    fetchFn: async () => { paperCalls++; throw new Error('tidak boleh'); }, enrichmentEnabled: false });
  const pst = peng.state();
  ok(pst.balance.mode === 'paper' && pst.balance.source === 'paper' && pst.balance.sol === 0.5 && paperCalls === 0, 'paper: saldo paper 0,5 tanpa fetch wallet');
}
console.log(`live.test balance PASS ${n} check`);

// Prefetch/cache RugCheck 2026-12-13: prioritas, TTL gagal pendek,
// refresh-ahead, jeda 429, unverified ditolak live & paper sama.
{
  // Antrean prioritas: penuh -> prioritas rendah digusur yang tinggi
  const eng = new LiveEngine({ cfg: { tier: 'awal5', prefetchMaxInFlight: 1, prefetchMaxQueue: 2 },
    env: {}, log: () => {}, fetchFn: () => new Promise(() => {}) });
  eng.prefetch('Sibuk111', 10); // masuk in-flight (fetch menggantung)
  eng.prefetch('Rendah111', 1); eng.prefetch('Sedang111', 5);
  eng.prefetch('Tinggi111', 90); // menggusur Rendah111
  const queued = eng.prefetchQueue.map(q => q.mint);
  ok(eng.prefetchInFlight.has('Tinggi111') && queued.includes('Sedang111') && !queued.includes('Rendah111')
    && eng.stats.prefetchEvicted === 1, 'antrean prioritas: rendah digusur, prioritas sinyal slot cadangan');
  eng.prefetch('Sedang111', 99); // upgrade prioritas antrean
  ok(eng.prefetchQueue.find(q => q.mint === 'Sedang111').priority === 99, 'prioritas antrean bisa naik');
}
{
  // Gagal fetch tidak mengunci cache 60dtk: backoff pendek lalu retry
  let calls = 0;
  const eng = new LiveEngine({ cfg: { tier: 'awal5' }, env: {}, log: () => {},
    fetchFn: async () => { calls++; if (calls === 1) throw new Error('timeout');
      return { ok: true, json: async () => report }; } });
  const mint = 'MintRetry111111111111111111111111111111';
  eng.prefetch(mint, 50);
  await new Promise(r => setTimeout(r, 10));
  ok(eng.enrichCache.get(mint).value === null && eng.stats.prefetchFailed === 1, 'gagal tercatat null + statistik');
  ok(eng.prefetch(mint, 50) === false && calls === 1, 'backoff: belum retry seketika');
  eng.enrichCache.get(mint).at -= 6000; // lewati TTL gagal 5dtk
  eng.prefetch(mint, 50);
  await new Promise(r => setTimeout(r, 10));
  ok(calls === 2 && eng.enrichCache.get(mint).value.totalHolders === 250, 'retry sesudah TTL gagal mengisi cache');
  // Refresh-ahead: cache lengkap menua tetap dilayani + refresh latar
  eng.enrichCache.get(mint).at -= 25000;
  const served = eng._enrichCached(mint);
  await new Promise(r => setTimeout(r, 10));
  ok(served.totalHolders === 250 && calls === 3, 'cache lengkap umur 25dtk dilayani + refresh-ahead');
}
{
  // Belum terindeks (holders rendah): TTL pendek, cepat di-refresh
  let calls = 0;
  const lowReport = { ...report, totalHolders: 5 };
  const eng = new LiveEngine({ cfg: { tier: 'awal5' }, env: {}, log: () => {},
    fetchFn: async () => { calls++; return { ok: true, json: async () => (calls === 1 ? lowReport : report) }; } });
  const mint = 'MintLowH1111111111111111111111111111111';
  eng.prefetch(mint, 50);
  await new Promise(r => setTimeout(r, 10));
  ok(eng.enrichCache.get(mint).value.totalHolders === 5, 'holders rendah ter-cache');
  eng.enrichCache.get(mint).at -= 9000; // lewati TTL belum-terindeks 8dtk
  ok(eng._enrichCached(mint) === null, 'cache belum terindeks kedaluwarsa tidak dilayani');
  await new Promise(r => setTimeout(r, 10));
  ok(calls === 2 && eng.enrichCache.get(mint).value.totalHolders === 250, 'refresh holders rendah -> terindeks');
}
{
  // 429: jeda prefetch, antrean jalan lagi sesudah jeda
  let calls = 0;
  const eng = new LiveEngine({ cfg: { tier: 'awal5', prefetchRateLimitPauseSec: 0.05 },
    env: {}, log: () => {},
    fetchFn: async () => { calls++; if (calls === 1) return { ok: false, status: 429, json: async () => ({}) };
      return { ok: true, json: async () => report }; } });
  eng.prefetch('Mint429a111111111111111111111111111111', 50);
  await new Promise(r => setTimeout(r, 10));
  ok(eng.stats.prefetchRateLimited === 1 && eng.prefetchPausedUntil > Date.now(), '429 tercatat + jeda prefetch');
  eng.prefetch('Mint429b111111111111111111111111111111', 50);
  await new Promise(r => setTimeout(r, 120));
  ok(calls === 2 && eng.enrichCache.get('Mint429b111111111111111111111111111111').value.totalHolders === 250,
    'antrean jalan lagi sesudah jeda 429');
}
{
  // Keputusan user 2026-12-13: tolak unverified — cache miss
  // live DITOLAK sama seperti paper, tidak ada buy terkirim.
  const logs = [];
  const liveEnv = { DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE,
    SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]), SOLANA_RPC_URL: 'https://rpc.example' };
  const eng = new LiveEngine({ cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 18 },
    env: liveEnv, log: r => logs.push(r),
    fetchFn: async (url, opts) => opts?.method === 'POST'
      ? { ok: true, json: async () => ({ result: { value: 500000000 } }) }
      : new Promise(() => {}) }); // RugCheck menggantung: cache miss
  eng.executor.walletBalance = { sol: 1, lamports: 1000000000, at: Date.now(), error: null };
  let buyCalls = 0;
  eng.executor.execute = async (action, mint) => { buyCalls++;
    return { simulated: false, route: 'pumpportal', action, mint,
      signature: 'buyUnverifiedSig', confirmation: 'confirmed',
      timing: { sentAt: Date.now(), buildMs: 1, sendMs: 1, confirmMs: 1, totalMs: 3 } }; };
  eng.executor.txSolDelta = async () => -0.102;
  const mint = 'MintLiveMiss111111111111111111111111111';
  for (let i = 0; i < 10; i++)
    eng.onTrade({ mint, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1e-7 });
  await eng.onSignal('awal5', { mint, entryPriceSol: 1e-7, mcSol: 100 });
  ok(buyCalls === 0 && eng.stats.orders === 0 && !eng.positions.has(mint)
    && eng.stats.filterReject === 1 && eng.stats.unverified === 1
    && logs.find(l => l.event === 'filter_reject').reasons
      .includes('unverified_rugcheck_tidak_tersedia'),
    'live cache miss unverified ditolak seperti paper, buy tidak terkirim');
  clearInterval(eng._balanceTimer);
}
{
  // Hard-reject filter tetap menolak live (dev besar), sama
  // seperti paper dan sama seperti unverified.
  const logs = [];
  const liveEnv = { DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE,
    SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]), SOLANA_RPC_URL: 'https://rpc.example' };
  const eng = new LiveEngine({ cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 18 },
    env: liveEnv, log: r => logs.push(r), enrichmentEnabled: false,
    fetchFn: async () => ({ ok: true, json: async () => ({ result: { value: 500000000 } }) }) });
  eng.executor.walletBalance = { sol: 1, lamports: 1000000000, at: Date.now(), error: null };
  let buyCalls = 0;
  eng.executor.execute = async () => { buyCalls++; throw new Error('tidak boleh order'); };
  const mint = 'MintLiveDev1111111111111111111111111111';
  eng.enrichCache.set(mint, { at: Date.now(), ttlMs: 60000,
    value: { ...enrich, devPct: 5 } });
  for (let i = 0; i < 10; i++)
    eng.onTrade({ mint, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1e-7 });
  await eng.onSignal('awal5', { mint, entryPriceSol: 1e-7, mcSol: 100 });
  ok(buyCalls === 0 && eng.stats.orders === 0 && eng.stats.filterReject === 1
    && logs.find(l => l.event === 'filter_reject').filter.reasons.some(r => r.startsWith('dev_')),
    'hard-reject dev tetap menolak live');
  clearInterval(eng._balanceTimer);
}
console.log(`live.test prefetch PASS ${n} check`);

// Bug live 2026-12-13: order_exit order:null, sell tidak terkirim,
// posisi tertinggal wallet. Sell wajib retry; catatan tidak ditutup
// sebelum ada signature sell.
{
  const mkLive = (logs, cfg = {}) => {
    const liveEnv = { DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE,
      SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]),
      SOLANA_RPC_URL: 'https://rpc.example' };
    const eng = new LiveEngine({ cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 18,
      sellRetryAttempts: 5, sellRetryDelayMs: 0, sellRetrySweepDelayMs: 5000, ...cfg },
      env: liveEnv, log: r => logs.push(r), enrichmentEnabled: false,
      fetchFn: async () => ({ ok: true, json: async () => ({ result: { value: 500000000 } }) }) });
    clearInterval(eng._balanceTimer);
    return eng;
  };
  const addPos = (eng, mint) => {
    const pos = { mint, tier: 'awal5', openedAt: Date.now() - 21000,
      entryPriceSol: 1e-7, entryMcSol: 100, sizeSol: 0.1,
      order: { simulated: false, action: 'buy', mint, signature: 'buySig' } };
    eng.positions.set(mint, pos); eng.risk.recordOpen(mint, 0.1);
    eng.stream.set(mint, { cumVolumeSol: 0, buyers: new Map(),
      lastPriceSol: 1.1e-7, lastAt: Date.now() });
    return pos;
  };
  // Gagal 2x lalu berhasil: retry sampai signature, baru tutup
  {
    const logs = []; const eng = mkLive(logs);
    let calls = 0;
    eng.executor.execute = async (action, mint) => {
      calls++;
      if (calls <= 2) throw new Error('pumpportal http 400: no balance');
      return { simulated: false, route: 'pumpportal', action, mint, signature: 'sellSig111' };
    };
    const pos = addPos(eng, 'MintSellRetry1111111111111111111111111');
    const rec = await eng._close(pos, 1.1e-7, 'time');
    ok(calls === 3 && rec.event === 'order_exit' && rec.order.signature === 'sellSig111',
      'sell retry sampai signature terkirim');
    ok(!eng.positions.has(pos.mint) && eng.stats.exits === 1
      && eng.stats.sellFailures === 2 && rec.sellAttempts === 2,
      'catatan ditutup sesudah signature, kegagalan terhitung');
    ok(logs.filter(l => l.event === 'sell_retry_failed').length === 2,
      'tiap kegagalan sell tercatat sell_retry_failed');
  }
  // Gagal semua retry: posisi TETAP terbuka, tanpa order_exit/PnL
  {
    const logs = []; const eng = mkLive(logs, { sellRetryAttempts: 3 });
    eng.executor.execute = async () => { throw new Error('rpc send: blockhash expired'); };
    const pos = addPos(eng, 'MintSellGagal111111111111111111111111');
    const rec = await eng._close(pos, 1.1e-7, 'time');
    ok(rec === null && eng.positions.has(pos.mint) && pos.exitPending === true,
      'sell gagal total: posisi tetap terbuka exitPending');
    ok(!logs.some(l => l.event === 'order_exit') && eng.stats.exits === 0
      && eng.realizedPnlSol === 0 && eng.closedTrades.length === 0,
      'tanpa order_exit/PnL sebelum sell terkirim (bukan order:null)');
    ok(logs.some(l => l.event === 'sell_failed_position_kept_open')
      && eng.state().openPositions[0].exitPending === true
      && eng.state().openPositions[0].sellAttempts === 3,
      'kegagalan sell terlihat di log + state Mini App');
    // Sweep mencoba lagi sesudah jadwal; kali ini berhasil -> tutup
    eng.executor.execute = async (action, mint) =>
      ({ simulated: false, route: 'pumpportal', action, mint, signature: 'sellSig222' });
    pos.nextSellRetryAt = Date.now() - 1;
    eng.sweep();
    await new Promise(r => setTimeout(r, 2000)); // refetch delta buy retry
    const exit = logs.find(l => l.event === 'order_exit');
    ok(!eng.positions.has(pos.mint) && exit.order.signature === 'sellSig222'
      && eng.stats.exits === 1, 'sweep retry sell berhasil lalu posisi ditutup');
  }
  // Sell "berhasil" tanpa signature di live = gagal, tidak ditutup
  {
    const logs = []; const eng = mkLive(logs, { sellRetryAttempts: 2 });
    eng.executor.execute = async (action, mint) =>
      ({ simulated: false, route: 'pumpportal', action, mint, signature: null });
    const pos = addPos(eng, 'MintSellNoSig111111111111111111111111');
    await eng._close(pos, 1.1e-7, 'time');
    ok(eng.positions.has(pos.mint) && !logs.some(l => l.event === 'order_exit'),
      'sell live tanpa signature tidak menutup catatan');
  }
}
console.log(`live.test sell-retry PASS ${n} check`);

// Audit jalur live 2026-12-13: konfirmasi tx, race risk, persistensi
// restart, sell timeout anti-dobel, PnL delta nyata, fallback env.
{
  // Fallback nama env lama .env VPS user
  const seed2 = crypto.randomBytes(32);
  ok(walletFromEnv({ BOT_WALLET_PRIVATE_KEY: JSON.stringify([...seed2]) })?.publicKey,
    'BOT_WALLET_PRIVATE_KEY fallback terbaca');
  const exRpc = new Executor({ env: { SOLANA_RPC_URLS: 'https://a.example, https://b.example' },
    fetchFn: async () => { throw new Error('x'); } });
  ok(exRpc.rpcUrl === 'https://a.example', 'SOLANA_RPC_URLS ambil pertama');
  // Filter: largest/score hilang = unverified berlabel (diterima kedua mode)
  const miss = evaluateFilters({ ...enrich, largestPct: null, scoreNormalised: null }, stream);
  ok(miss.unverified.includes('largest_belum_terindeks')
    && miss.unverified.includes('score_belum_terindeks'), 'largest/score hilang unverified');
}
{
  // Executor: konfirmasi failed/confirmed + delta SOL + saldo token
  const liveEnv = { DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE,
    SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]),
    SOLANA_RPC_URL: 'https://rpc.example' };
  const mkFetch = status => async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.method === 'getSignatureStatuses')
      return { ok: true, json: async () => ({ result: { value: [status] } }) };
    if (body.method === 'getTransaction')
      return { ok: true, json: async () => ({ result: {
        transaction: { message: { accountKeys: [ex.wallet().publicKey, 'Lain111'] } },
        meta: { preBalances: [500000000, 0], postBalances: [398000000, 0] } } }) };
    if (body.method === 'getTokenAccountsByOwner')
      return { ok: true, json: async () => ({ result: { value: [
        { account: { data: { parsed: { info: { tokenAmount: { amount: '12345' } } } } } },
        { account: { data: { parsed: { info: { tokenAmount: { amount: '55' } } } } } }] } }) };
    throw new Error('method tak dikenal ' + body.method);
  };
  const ex = new Executor({ env: liveEnv, cfg: { confirmTimeoutMs: 100, confirmPollMs: 10 },
    fetchFn: mkFetch({ confirmationStatus: 'confirmed', err: null, slot: 7 }) });
  ok((await ex.confirmSignature('sig1')).status === 'confirmed', 'konfirmasi confirmed');
  ok(Math.abs(await ex.txSolDelta('sig1') + 0.102) < 1e-9, 'delta SOL wallet dari meta tx');
  ok(await ex.tokenBalanceRaw('Mint111') === 12400n, 'saldo token raw sebenarnya');
  ex.fetchFn = mkFetch({ confirmationStatus: 'confirmed', err: { InstructionError: [0, 'Custom'] } });
  ok((await ex.confirmSignature('sig2')).status === 'failed', 'konfirmasi err = failed');
  ex.fetchFn = mkFetch(null);
  ok((await ex.confirmSignature('sig3')).status === 'timeout', 'belum ada status = timeout');
}
{
  const mkLive = (logs, cfg = {}, fetchFn = null) => {
    const liveEnv = { DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE,
      SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]),
      SOLANA_RPC_URL: 'https://rpc.example' };
    const eng = new LiveEngine({ cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 18,
      sellRetryAttempts: 3, sellRetryDelayMs: 0, ...cfg },
      env: liveEnv, log: r => logs.push(r),
      fetchFn: fetchFn || (async url => String(url).includes('rugcheck')
        ? { ok: true, json: async () => report }
        : { ok: true, json: async () => ({ result: { value: 500000000 } }) }) });
    clearInterval(eng._balanceTimer);
    return eng;
  };
  const seedStream = (eng, mint) => {
    for (let i = 0; i < 10; i++)
      eng.onTrade({ mint, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1e-7 });
  };
  const warm = async (eng, ...mints) => { // isi cache RugCheck bersih
    for (const m of mints) eng.prefetch(m, 90);
    await new Promise(r => setTimeout(r, 10));
  };
  // Buy tx gagal on-chain: tidak ada posisi hantu, slot risk kembali
  {
    const logs = []; const eng = mkLive(logs);
    eng.executor.execute = async () => { const e = new Error('tx buy gagal on-chain');
      e.txFailed = true; e.signature = 'buyFailSig'; throw e; };
    const mint = 'MintBuyFail1111111111111111111111111111';
    seedStream(eng, mint); await warm(eng, mint);
    await eng.onSignal('awal5', { mint, entryPriceSol: 1e-7, mcSol: 100 });
    ok(eng.positions.size === 0 && eng.risk.open.size === 0
      && eng.risk.tradesToday === 1 && eng.stats.orders === 0,
      'buy gagal on-chain: tanpa posisi hantu, slot kembali, trade tetap terhitung (fee terbakar)');
  }
  // Race: buy paralel tidak menembus maks posisi
  {
    const logs = []; const eng = mkLive(logs, { risk: { maxOpenPositions: 1 } });
    eng.executor.execute = async (action, mint) => {
      await new Promise(r => setTimeout(r, 30));
      return { simulated: false, action, mint, signature: 'sig' + mint.slice(0, 4), confirmation: 'confirmed' };
    };
    const m1 = 'MintRaceA111111111111111111111111111111';
    const m2 = 'MintRaceB111111111111111111111111111111';
    seedStream(eng, m1); seedStream(eng, m2); await warm(eng, m1, m2);
    await Promise.all([
      eng.onSignal('awal5', { mint: m1, entryPriceSol: 1e-7, mcSol: 100 }),
      eng.onSignal('awal5', { mint: m2, entryPriceSol: 1e-7, mcSol: 100 }),
    ]);
    ok(eng.positions.size === 1 && eng.stats.orders === 1 && eng.stats.riskReject === 1,
      'race buy paralel: maks posisi tidak tembus');
    for (const p of eng.positions.values()) clearTimeout(p.exitTimer);
  }
  // Sell konfirmasi timeout: tidak dobel kirim; sweep cek signature
  // lama, confirmed -> tutup dengan PnL delta nyata buy+sell.
  {
    const logs = []; const eng = mkLive(logs);
    let sellCalls = 0;
    eng.executor.execute = async (action, mint) => { sellCalls++;
      return { simulated: false, action, mint, signature: 'sellPendingSig',
        confirmation: 'timeout', solDelta: null }; };
    const mint = 'MintSellTimeout11111111111111111111111';
    const pos = { mint, tier: 'awal5', openedAt: Date.now() - 21000,
      entryPriceSol: 1e-7, entryMcSol: 100, sizeSol: 0.1, buySolDelta: -0.102,
      order: { simulated: false, action: 'buy', mint, signature: 'buySig' } };
    eng.positions.set(mint, pos); eng.risk.recordOpen(mint, 0.1);
    eng.stream.set(mint, { cumVolumeSol: 0, buyers: new Map(), lastPriceSol: 1.1e-7, lastAt: Date.now() });
    const rec1 = await eng._close(pos, 1.1e-7, 'time');
    ok(rec1 === null && sellCalls === 1 && eng.positions.has(mint)
      && pos.pendingSell.signature === 'sellPendingSig'
      && logs.some(l => l.event === 'sell_unconfirmed'),
      'sell timeout: catatan tetap terbuka, pending signature tercatat');
    eng.executor.confirmSignature = async () => ({ status: 'confirmed' });
    eng.executor.txSolDelta = async () => 0.115;
    pos.nextSellRetryAt = Date.now() - 1;
    eng.sweep();
    await new Promise(r => setTimeout(r, 10));
    const exit = logs.find(l => l.event === 'order_exit');
    ok(sellCalls === 1 && !eng.positions.has(mint) && exit
      && Math.abs(exit.pnlSol - 0.013) < 1e-9
      && exit.pnlModel === 'actual_wallet_sol_delta',
      'sweep konfirmasi sell lama tanpa dobel kirim, PnL delta nyata +0,013');
  }
  // Persistensi: posisi live + risk harian selamat dari restart
  {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nixon-live-'));
    const stateFile = path.join(dir, 'live-state.json');
    const key = JSON.stringify([...crypto.randomBytes(32)]);
    const mk = logs => {
      const eng = new LiveEngine({ cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 18, stateFile },
        env: { DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE,
          SOLANA_PRIVATE_KEY: key, SOLANA_RPC_URL: 'https://rpc.example' },
        log: r => logs.push(r),
        fetchFn: async url => String(url).includes('rugcheck')
          ? { ok: true, json: async () => report }
          : { ok: true, json: async () => ({ result: { value: 500000000 } }) } });
      clearInterval(eng._balanceTimer);
      return eng;
    };
    const logs1 = []; const eng1 = mk(logs1);
    eng1.executor.execute = async (action, mint) =>
      ({ simulated: false, action, mint, signature: 'buyPersistSig',
        confirmation: 'confirmed', solDelta: -0.102 });
    const mint = 'MintPersist1111111111111111111111111111';
    seedStream(eng1, mint);
    eng1.prefetch(mint, 90); await new Promise(r => setTimeout(r, 10));
    await eng1.onSignal('awal5', { mint, at: Date.now() - 25000, entryPriceSol: 1e-7, mcSol: 100 });
    ok(fs.existsSync(stateFile), 'state live tertulis ke disk sesudah buy');
    eng1.positions.get(mint).openedAt -= 25000; eng1._persistLiveState();
    for (const p of eng1.positions.values()) clearTimeout(p.exitTimer);
    const logs2 = []; const eng2 = mk(logs2); // restart
    const restored = eng2.positions.get(mint);
    ok(restored && restored.restored && restored.exitPending
      && eng2.risk.open.has(mint) && eng2.risk.tradesToday === 1
      && logs2.some(l => l.event === 'positions_restored'),
      'restart: posisi lewat deadline dipulihkan exitPending, cap harian utuh');
    eng2.executor.execute = async (action, m) =>
      ({ simulated: false, action, mint: m, signature: 'sellPersistSig',
        confirmation: 'confirmed', solDelta: 0.09 });
    eng2.sweep();
    await new Promise(r => setTimeout(r, 10));
    ok(!eng2.positions.has(mint) && logs2.some(l => l.event === 'order_exit'),
      'posisi pulihan dijual sweep sesudah restart');
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    ok(saved.positions.length === 0, 'state disk bersih sesudah exit pulihan');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
console.log(`live.test audit PASS ${n} check`);

// Fix 0x1786 SellZeroAmount + audit ulang jalur live 2026-12-13
{
  ok(formatTokenUiAmount(123456789n, 6) === '123.456789', 'format UI amount eksak');
  ok(formatTokenUiAmount(1000000n, 6) === '1', 'format UI amount bulat');
  ok(formatTokenUiAmount(5n, 6) === '0.000005', 'format UI amount kecil');
  const liveEnv = { DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE,
    SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]),
    SOLANA_RPC_URL: 'https://rpc.example' };
  // Executor sell saldo nol: berhenti sebelum PumpPortal (tanpa 0x1786)
  {
    let portalCalls = 0;
    const ex = new Executor({ env: liveEnv, fetchFn: async url => {
      if (String(url).includes('pumpportal')) { portalCalls++; throw new Error('tidak boleh dipanggil'); }
      return { ok: true, json: async () => ({ result: { value: [
        { account: { data: { parsed: { info: { tokenAmount: { amount: '0', decimals: 6 } } } } } }] } }) };
    } });
    let err = null;
    try { await ex.execute('sell', 'MintKosong111'); } catch (e) { err = e; }
    ok(err?.sellZeroBalance && portalCalls === 0,
      'sell saldo nol: sell_zero_balance tanpa kirim tx 0 amount');
  }
  const mkLive = (logs, cfg = {}) => {
    const eng = new LiveEngine({ cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 18,
      sellRetryAttempts: 5, sellRetryDelayMs: 0, ...cfg },
      env: liveEnv, log: r => logs.push(r), enrichmentEnabled: false,
      fetchFn: async () => ({ ok: true, json: async () => ({ result: { value: 500000000 } }) }) });
    clearInterval(eng._balanceTimer);
    return eng;
  };
  const addPos = (eng, mint, extra = {}) => {
    const pos = { mint, tier: 'awal5', openedAt: Date.now() - 21000,
      entryPriceSol: 1e-7, entryMcSol: 100, sizeSol: 0.1,
      order: { simulated: false, action: 'buy', mint, signature: 'buySig' }, ...extra };
    eng.positions.set(mint, pos); eng.risk.recordOpen(mint, 0.1);
    eng.stream.set(mint, { cumVolumeSol: 0, buyers: new Map(),
      lastPriceSol: 1.1e-7, lastAt: Date.now() });
    return pos;
  };
  // Saldo kosong + buy terkonfirmasi: tutup sekali, tanpa retry
  {
    const logs = []; const eng = mkLive(logs); let calls = 0;
    eng.executor.execute = async () => { calls++;
      const e = new Error('sell: saldo token wallet 0'); e.sellZeroBalance = true; throw e; };
    const pos = addPos(eng, 'MintZeroClose111111111111111111111111');
    const rec = await eng._close(pos, 1.1e-7, 'time');
    ok(calls === 1 && rec.event === 'order_exit' && rec.order.alreadyEmpty
      && !eng.positions.has(pos.mint) && eng.stats.sellZeroBalance === 1,
      'saldo kosong: catatan ditutup alreadyEmpty tanpa retry 0x1786');
  }
  // Saldo kosong tapi buy belum terkonfirmasi: JANGAN tutup
  {
    const logs = []; const eng = mkLive(logs);
    eng.executor.execute = async () => { const e = new Error('saldo 0');
      e.sellZeroBalance = true; throw e; };
    eng.executor.confirmSignature = async () => ({ status: 'timeout' });
    const pos = addPos(eng, 'MintZeroUnconf11111111111111111111111', { buyUnconfirmed: true });
    const rec = await eng._close(pos, 1.1e-7, 'time');
    ok(rec === null && eng.positions.has(pos.mint) && pos.exitPending
      && !logs.some(l => l.event === 'order_exit'),
      'saldo 0 + buy unconfirmed: posisi tidak ditutup (buy bisa mendarat)');
  }
  // Buy unconfirmed LEWAT blockhash expiry + saldo 0: expired, tutup.
  // (Regresi posisi tertahan 532 dtk sell_zero_balance_buy_unconfirmed.)
  {
    const logs = []; const eng = mkLive(logs);
    eng.executor.execute = async () => { const e = new Error('saldo 0');
      e.sellZeroBalance = true; throw e; };
    eng.executor.confirmSignature = async () =>
      ({ status: 'timeout', seen: false, lastError: null });
    eng.executor.tokenBalanceRaw = async () => 0n;
    const pos = addPos(eng, 'MintBuyExpired1111111111111111111111',
      { buyUnconfirmed: true, buySentAt: Date.now() - 532000,
        openedAt: Date.now() - 532000 });
    const rec = await eng._close(pos, 1.1e-7, 'time');
    ok(rec.event === 'order_exit' && rec.order.alreadyEmpty
      && !eng.positions.has(pos.mint) && !eng.risk.open.has(pos.mint)
      && logs.some(l => l.event === 'buy_expired_unconfirmed')
      && eng.stats.buyExpired === 1,
      'buy lama lewat expiry + saldo 0: expired, posisi ditutup alreadyEmpty');
  }
  // Buy lama tapi saldo >0: buy mendarat, sell diulang (bukan alreadyEmpty)
  {
    const logs = []; const eng = mkLive(logs); let calls = 0;
    eng.executor.execute = async (action, mint) => { calls++;
      if (calls === 1) { const e = new Error('saldo 0');
        e.sellZeroBalance = true; throw e; }
      return { simulated: false, action, mint, signature: 'sellAfterBuySig',
        confirmation: 'confirmed', solDelta: 0.09 }; };
    eng.executor.confirmSignature = async () =>
      ({ status: 'timeout', seen: false, lastError: null });
    eng.executor.tokenBalanceRaw = async () => 123456n;
    eng.executor.txSolDelta = async () => -0.102;
    const pos = addPos(eng, 'MintBuyLanded11111111111111111111111',
      { buyUnconfirmed: true, buySentAt: Date.now() - 300000,
        openedAt: Date.now() - 300000 });
    const rec = await eng._close(pos, 1.1e-7, 'time');
    ok(calls === 2 && rec.event === 'order_exit' && !rec.order.alreadyEmpty
      && rec.order.signature === 'sellAfterBuySig'
      && logs.some(l => l.event === 'buy_confirmed_late' && l.via === 'token_balance'),
      'buy lama saldo >0: confirmed via saldo, sell diulang sampai terkirim');
  }
  // Buy lama tapi RPC sakit (lastError): belum boleh diputuskan expired
  {
    const logs = []; const eng = mkLive(logs);
    eng.executor.execute = async () => { const e = new Error('saldo 0');
      e.sellZeroBalance = true; throw e; };
    eng.executor.confirmSignature = async () =>
      ({ status: 'timeout', seen: false, lastError: 'rpc getSignatureStatuses: 429' });
    let balanceChecked = false;
    eng.executor.tokenBalanceRaw = async () => { balanceChecked = true; return 0n; };
    const pos = addPos(eng, 'MintBuyRpcSick1111111111111111111111',
      { buyUnconfirmed: true, buySentAt: Date.now() - 300000,
        openedAt: Date.now() - 300000 });
    const rec = await eng._close(pos, 1.1e-7, 'time');
    ok(rec === null && eng.positions.has(pos.mint) && pos.buyUnconfirmed
      && !balanceChecked && !logs.some(l => l.event === 'buy_expired_unconfirmed'),
      'buy lama + RPC sakit: tidak expired, posisi ditahan');
  }
  // Sweep standalone: posisi pulihan exitPending buy expired tertutup
  {
    const logs = []; const eng = mkLive(logs);
    eng.executor.execute = async () => { const e = new Error('saldo 0');
      e.sellZeroBalance = true; throw e; };
    eng.executor.confirmSignature = async () =>
      ({ status: 'timeout', seen: false, lastError: null });
    eng.executor.tokenBalanceRaw = async () => 0n;
    const pos = addPos(eng, 'MintBuySweepExp111111111111111111111',
      { buyUnconfirmed: true, buySentAt: Date.now() - 532000,
        openedAt: Date.now() - 532000, exitPending: true,
        nextSellRetryAt: Date.now() + 60000 });
    eng.sweep();
    await new Promise(r => setTimeout(r, 2000));
    ok(!eng.positions.has(pos.mint)
      && logs.some(l => l.event === 'buy_expired_unconfirmed')
      && logs.some(l => l.event === 'order_exit' && l.order.alreadyEmpty),
      'sweep: buy expired posisi pulihan tertutup tanpa tunggu retry sell');
  }
  // confirmSignature: seen/lastError membedakan tidak-terlihat vs RPC sakit
  {
    const exOk = new Executor({ env: liveEnv, fetchFn: async () =>
      ({ ok: true, json: async () => ({ result: { value: [null] } }) }) });
    const c1 = await exOk.confirmSignature('sigTidakAda', { timeoutMs: 10, pollMs: 1 });
    ok(c1.status === 'timeout' && c1.seen === false && c1.lastError === null,
      'confirmSignature: signature tidak terlihat, RPC sehat');
    const exBad = new Executor({ env: liveEnv, fetchFn: async () =>
      ({ ok: true, json: async () => ({ error: { message: 'rate limited' } }) }) });
    const c2 = await exBad.confirmSignature('sigRpcSakit', { timeoutMs: 10, pollMs: 1 });
    ok(c2.status === 'timeout' && c2.lastError.includes('rate limited'),
      'confirmSignature: RPC sakit tercatat lastError');
  }
  // Slippage sell naik tiap retry
  {
    const logs = []; const eng = mkLive(logs); const slips = [];
    eng.executor.execute = async (action, mint, opts) => { slips.push(opts.slippagePct);
      if (slips.length < 3) { const e = new Error('tx sell gagal on-chain: 0x1787'); e.txFailed = true; throw e; }
      return { simulated: false, action, mint, signature: 'sellSlipSig' }; };
    const pos = addPos(eng, 'MintSlipEsc11111111111111111111111111');
    await eng._close(pos, 1.1e-7, 'time');
    ok(JSON.stringify(slips) === '[15,25,40]', 'slippage sell eskalasi 15->25->40');
  }
  // Error persisten: berhenti di batas total, tandai manual
  {
    const logs = []; const eng = mkLive(logs, { sellRetryAttempts: 2, sellMaxTotalAttempts: 3 });
    eng.executor.execute = async () => { throw new Error('rpc send: pool tutup'); };
    const pos = addPos(eng, 'MintExhaust1111111111111111111111111');
    await eng._close(pos, 1.1e-7, 'time');
    pos.nextSellRetryAt = Date.now() - 1; eng.sweep();
    await new Promise(r => setTimeout(r, 10));
    ok(pos.sellExhausted && eng.positions.has(pos.mint)
      && logs.some(l => l.event === 'sell_exhausted_manual_close')
      && eng.state().openPositions[0].sellExhausted === true,
      'sell persisten gagal: berhenti di batas total, label manual');
  }
}
console.log(`live.test sell-zero PASS ${n} check`);

// Audit tuntas 2026-12-13: regresi temuan filter/live
{
  // Top3 tidak dirusak agregat: 250 buyer 1 SOL -> share kecil
  const eng = new LiveEngine({ cfg: { tier: 'awal5' }, env: {}, log: () => {}, fetchFn: async () => { throw new Error('x'); } });
  for (let i = 0; i < 250; i++)
    eng.onTrade({ mint: 'MintTop3', owner: `b${i}`, side: 'buy', sol: 1, priceSol: 1e-7 });
  const st = eng._streamStats('MintTop3', 100);
  ok(st.top3BuyerShare < 0.02, 'top3 250 buyer merata tidak ditolak agregat');
  // NaN/creator hilang/rugged hilang = unverified
  const v = evaluateFilters({ ...enrich, creator: null, rugged: undefined, devPct: NaN }, stream);
  ok(v.unverified.includes('creator_belum_terindeks')
    && v.unverified.includes('rugged_belum_terindeks')
    && v.unverified.includes('dev_pct'), 'data hilang/NaN = unverified');
  // Cakupan holder kurang = top10 null
  const cov = summarizeRugCheck({ ...report, topHolders: [{ owner: 'A', pct: 6 }] });
  ok(cov.top10Pct === null, 'top10 cakupan kurang = null');
  // Risk exposure: posisi ketiga 0,1 menembus batas rugi 0,2 worst-case
  const rg = new RiskGuard({}, () => false);
  rg.recordOpen('a', 0.1); rg.recordOpen('b', 0.1);
  ok(!rg.canOpen('c', 0.1).ok, 'exposure terbuka ikut batas rugi');
  console.log(`live.test audit-tuntas PASS ${n} check`);
}

// Percepat buy/sell 2026-12-13: baseline paralel build, saldo sell
// prefetch sebelum deadline, buy tidak menunggu delta SOL, poll
// konfirmasi rapat, kirim tx identik paralel (anti-dobel utuh).
{
  const liveEnv = { DRY_RUN: 'false', LIVE_CONFIRM: LIVE_CONFIRM_PHRASE,
    SOLANA_PRIVATE_KEY: JSON.stringify([...crypto.randomBytes(32)]),
    SOLANA_RPC_URLS: 'https://rpc1.example,https://rpc2.example' };
  const calls = [];
  let ex;
  const fetchFn = async (url, opts) => {
    if (String(url).includes('pumpportal')) {
      calls.push('build');
      await new Promise(r => setTimeout(r, 120));
      const msg = Buffer.concat([Buffer.from([1, 0, 1]), Buffer.from([2]),
        ex.wallet().pubkeyBytes, Buffer.alloc(32, 7), Buffer.alloc(32, 9), Buffer.from([0])]);
      const tx = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), msg]);
      return { ok: true, arrayBuffer: async () => tx };
    }
    const body = JSON.parse(opts.body);
    calls.push(body.method);
    if (body.method === 'sendTransaction') {
      calls.push(body.params[1].skipPreflight ? 'skipPreflight' : 'preflight');
      calls.push(body.params[0]);
      return { ok: true, json: async () => ({ result: 'sigX' }) };
    }
    if (body.method === 'getSignatureStatuses')
      return { ok: true, json: async () => ({ result: { value: [{ confirmationStatus: 'confirmed', err: null, slot: 1 }] } }) };
    if (body.method === 'getTransaction') {
      await new Promise(r => setTimeout(r, 300));
      return { ok: true, json: async () => ({ result: {
        transaction: { message: { accountKeys: [ex.wallet().publicKey] } },
        meta: { preBalances: [500000000], postBalances: [400000000] } } }) };
    }
    if (body.method === 'getTokenAccountsByOwner')
      return { ok: true, json: async () => ({ result: { value: [
        { account: { data: { parsed: { info: { tokenAmount: { amount: '5000000', decimals: 6 } } } } } }] } }) };
    throw new Error('method tak dikenal ' + body.method);
  };
  ex = new Executor({ env: liveEnv, fetchFn });
  ok(ex.cfg.confirmPollMs === 200 && ex.cfg.buyConfirmWaitMs === 3000
    && ex.cfg.sellConfirmWaitMs === 6000, 'default poll rapat + tunggu konfirmasi pendek');
  // Buy: baseline 120ms paralel build 120ms; delta SOL tidak ditunggu
  const t0 = Date.now();
  const baselinePromise = new Promise(r => setTimeout(() => r('0'), 120));
  const buy = await ex.execute('buy', 'MintSpeed111', { amountSol: 0.1, baselinePromise });
  const buyMs = Date.now() - t0;
  ok(buy.confirmation === 'confirmed' && buyMs < 220,
    `buy baseline paralel build (${buyMs}ms < serial 240ms+)`);
  ok(!calls.includes('getTransaction') && buy.solDelta === null,
    'buy tidak menunggu delta SOL (diambil di latar)');
  ok(buy.timing && buy.timing.buildMs >= 100 && buy.timing.sentAt >= t0
    && buy.timing.totalMs >= buy.timing.buildMs, 'timing buy tercatat (ukur delay)');
  const sends = calls.filter(c => typeof c === 'string' && c.length > 100);
  ok(calls.includes('skipPreflight') && sends.length === 2 && sends[0] === sends[1],
    'skipPreflight + tx identik dikirim paralel 2 endpoint (signature sama)');
  // Sell: saldo prefetch segar dipakai, tanpa RPC saldo di deadline
  calls.length = 0;
  const sell = await ex.execute('sell', 'MintSpeed111', { baselineRaw: '0',
    prefetchedBalance: { raw: '5000000', decimals: 6, at: Date.now() } });
  ok(sell.confirmation === 'confirmed' && sell.timing.balancePrefetched === true
    && !calls.includes('getTokenAccountsByOwner'),
    'sell pakai saldo prefetch sebelum deadline, tanpa RPC saldo');
  ok(sell.solDelta === -0.1, 'sell tetap PnL delta SOL nyata');
  // Prefetch basi/nol tidak dipakai: baca segar
  calls.length = 0;
  const sell2 = await ex.execute('sell', 'MintSpeed111', { baselineRaw: '0',
    prefetchedBalance: { raw: '0', decimals: 6, at: Date.now() } });
  ok(sell2.timing.balancePrefetched === false
    && calls.includes('getTokenAccountsByOwner'),
    'prefetch nol/basi ditolak, saldo dibaca segar (tidak tutup palsu)');
  console.log(`live.test speed PASS ${n} check`);
}

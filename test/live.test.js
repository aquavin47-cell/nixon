// Test kesiapan live: dormant default, filter, risk, kill switch,
// tanda tangan lokal. Tanpa network, tanpa key sungguhan.
import assert from 'node:assert';
import crypto from 'node:crypto';
import { base58 } from '../src/burst-event.js';
import {
  parseSecretKey, walletFromEnv, signSerializedTx, liveMode, LIVE_CONFIRM_PHRASE,
  summarizeRugCheck, evaluateFilters, RiskGuard, Executor, LiveEngine,
  FilterComparison, filterReasonKey,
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
  ],
  insiderNetworks: [{ tokenAmountPct: 3 }],
};
const enrich = summarizeRugCheck(report);
ok(enrich.top10Pct === 15, 'top10 di luar pool');
ok(Math.abs(enrich.devPct - 0.5) < 1e-9, 'dev pct');
const stream = { cumVolumeSol: 400, mcSol: 100, top3BuyerShare: 0.4 };
ok(evaluateFilters(enrich, stream).pass, 'filter lolos');
const lowH = evaluateFilters({ ...enrich, totalHolders: 20 }, stream);
ok(lowH.pass && lowH.unverified.some(u => u.startsWith('holders_rendah')), 'holders fresh rendah = unverified, bukan hard-reject');
const zeroH = evaluateFilters({ ...enrich, totalHolders: 0, top10Pct: 99, largestPct: 99 }, stream);
ok(zeroH.pass && zeroH.unverified.includes('holders_belum_terindeks') && zeroH.unverified.includes('top10_belum_terindeks'), 'holders 0: top10 belum terindeks tidak hard-reject');
ok(!evaluateFilters({ ...enrich, totalHolders: 250, top10Pct: 99 }, stream).pass, 'top10 besar saat terindeks tetap ditolak');
ok(!evaluateFilters({ ...enrich, devPct: 5 }, stream).pass, 'dev besar ditolak');
ok(!evaluateFilters(enrich, { ...stream, top3BuyerShare: 0.9 }).pass, 'bundler proxy ditolak');
ok(!evaluateFilters(enrich, { ...stream, cumVolumeSol: 1 }).pass, 'fee proxy ditolak');
const unv = evaluateFilters(null, stream);
ok(unv.pass && unv.unverified.length > 0, 'unverified tercatat');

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
    cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 20 },
    env: {}, log: r => logs.push(r), enrichmentEnabled: false,
  });
  const mint = 'MintBurst1111111111111111111111111111111';
  for (let i = 0; i < 10; i++)
    eng.onTrade({ mint, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1e-7 });
  await eng.onSignal('longgar', { mint, entryPriceSol: 1e-7, mcSol: 100 });
  ok(eng.stats.candidates === 0, 'tier lain diabaikan');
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
  const fc = new FilterComparison({ exitSec: 33, sizeSol: 0.1, roundTripCostPct: 3, maxPending: 2 },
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
  fc.start({ mint: 'Sepi111', at: t0, entryPriceSol: 1e-7, pass: true, unverified: ['rugcheck_tidak_tersedia'] });
  fc.sweep(t0 + 44000);
  const st2 = fc.state();
  ok(st2.buckets.find(b => b.key === 'lolos_unverified').stale === 1, 'shadow stale dilabeli');
  ok(Math.abs(st2.buckets.find(b => b.key === 'lolos_unverified').expectancyNetPct + 3) < 0.01, 'stale harga entry = net -biaya');
}

// LiveEngine: kandidat ditolak filter tetap dinilai shadow, tanpa order
{
  const logs = [];
  const badReport = { ...report, creatorBalance: 2.6e14 }; // dev 26%
  const eng = new LiveEngine({
    cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 20 }, env: {},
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
// Filter non-blocking: RugCheck menggantung tidak menahan entry paper,
// entry pada harga sinyal, exit 20; bundle besar tidak ditolak.
{
  const logs = [];
  const eng = new LiveEngine({
    cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 20 }, env: {},
    log: r => logs.push(r),
    fetchFn: () => new Promise(() => {}), // tidak pernah selesai
  });
  const mint = 'MintNonBlock111111111111111111111111111';
  for (let i = 0; i < 10; i++)
    eng.onTrade({ mint, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1.2e-7 });
  const t0 = Date.now();
  await eng.onSignal('awal5', { mint, at: t0, entryPriceSol: 1e-7, mcSol: 100,
    bundle: { measured: true, bundlePct: 35 } });
  ok(eng.stats.orders === 1 && eng.stats.filterCacheMiss === 1, 'cache miss paper tetap order, tidak menunggu RugCheck');
  const open = logs.find(l => l.event === 'order_open');
  ok(open.entryPriceSol === 1e-7 && open.decisionDelayMs < 1000 && open.filterNonBlocking === true,
    'entry harga sinyal, delay keputusan ~0, bundle 35% tidak ditolak');
  ok(eng.positions.get(mint).openedAt === t0, 'exit dihitung dari waktu sinyal');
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

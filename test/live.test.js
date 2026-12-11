// Test kesiapan live: dormant default, filter, risk, kill switch,
// tanda tangan lokal. Tanpa network, tanpa key sungguhan.
import assert from 'node:assert';
import crypto from 'node:crypto';
import { base58 } from '../src/burst-event.js';
import {
  parseSecretKey, walletFromEnv, signSerializedTx, liveMode, LIVE_CONFIRM_PHRASE,
  summarizeRugCheck, evaluateFilters, RiskGuard, Executor, LiveEngine,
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
    cfg: { tier: 'awal5', sizeSol: 0.1, exitSec: 33 },
    env: {}, log: r => logs.push(r), enrichmentEnabled: false,
  });
  const mint = 'MintBurst1111111111111111111111111111111';
  for (let i = 0; i < 10; i++)
    eng.onTrade({ mint, owner: `b${i}`, side: 'buy', sol: 2, priceSol: 1e-7 });
  await eng.onSignal('longgar', { mint, entryPriceSol: 1e-7, mcSol: 100 });
  ok(eng.stats.candidates === 0, 'tier lain diabaikan');
  await eng.onSignal('awal5', { mint, entryPriceSol: 1e-7, mcSol: 100 });
  ok(eng.stats.orders === 1 && eng.positions.size === 1, 'order paper terbuka');
  const pos = eng.positions.get(mint); pos.openedAt -= 34000;
  eng.onTrade({ mint, owner: 'x', side: 'buy', sol: 1, priceSol: 1.1e-7 });
  await new Promise(r => setTimeout(r, 10));
  ok(eng.stats.exits === 1, 'exit time tertutup');
  const exit = logs.find(l => l.event === 'order_exit');
  ok(Math.abs(exit.netPct - 7) < 0.01, 'net +7% sesudah biaya 3%');
  ok(logs.every(l => l.mode === 'paper'), 'semua log paper');
}

{
  const eng = new LiveEngine({ cfg: { tier: 'awal5' }, env: {}, log: () => {}, enrichmentEnabled: false });
  eng.onTrade({ mint: 'Sepi111', owner: 'a', side: 'buy', sol: 1, priceSol: 1e-7 }, 0);
  eng.onTrade({ mint: 'Aktif111', owner: 'a', side: 'buy', sol: 1, priceSol: 1e-7 }, 601000);
  eng.enrichCache.set('Sepi111', { at: 0, value: null });
  const c = eng.cleanup(601000);
  ok(!eng.stream.has('Sepi111') && eng.stream.has('Aktif111') && eng.enrichCache.size === 0 && c.removed >= 1, 'cleanup live buang mint sepi + cache kedaluwarsa');
}
console.log(`live.test PASS ${n} check`);

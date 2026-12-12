import assert from 'node:assert';
import { classifyLogs, parseTrade, pumpswapFetchEnabled, queueLimits } from '../src/burst-parse.js';
import { BurstDetector, PaperBook } from '../src/burst.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

ok(classifyLogs(['Program log: Instruction: Buy']) === 'buy', 'classify buy');
ok(classifyLogs(['Program log: Instruction: Sell']) === 'sell', 'classify sell');
ok(classifyLogs(['Program log: Instruction: Create']) === null, 'classify lain');

const tx = {
  slot: 1, blockTime: 1700000000,
  transaction: { signatures: ['sig'], message: { accountKeys: [{ pubkey: 'buyer' }, { pubkey: 'pool' }] } },
  meta: {
    err: null, preBalances: [5e9, 0], postBalances: [4e9, 0],
    preTokenBalances: [{ owner: 'buyer', mint: 'MINT', uiTokenAmount: { uiAmount: 0 } }],
    postTokenBalances: [{ owner: 'buyer', mint: 'MINT', uiTokenAmount: { uiAmount: 1000000 } }],
  },
};
const tr = parseTrade(tx, 'buy');
ok(tr.side === 'buy' && tr.sol === 1 && tr.tokens === 1000000 && tr.priceSol === 1e-6, 'parse buy');

const d = new BurstDetector();
let sig = null;
for (let i = 0; i < 7; i++) {
  sig = d.add({ mint: 'M', owner: 'u' + i, side: 'buy', sol: 1, tokens: 1e6, priceSol: 1e-6 }, 1000 + i * 1000) || sig;
}
ok(sig && sig.features.w15.netBuySol >= 3 && sig.features.w15.buyShare === 1, 'burst terdeteksi');
ok(d.add({ mint: 'M', owner: 'x', side: 'buy', sol: 5, tokens: 1, priceSol: 1e-6 }, 8000) === null, 'cooldown sinyal');

const d2 = new BurstDetector();
let sig2 = null;
for (let i = 0; i < 6; i++) sig2 = d2.add({ mint: 'N', owner: 'u' + i, side: i % 2 ? 'sell' : 'buy', sol: 1, tokens: 1, priceSol: 1 }, i * 1000) || sig2;
ok(sig2 === null, 'buy share rendah tidak sinyal');

const book = new PaperBook({ roundTripCostPct: 3 });
book.openSignal({ mint: 'M', at: 0, entryPriceSol: 1e-6 });
const ex1 = book.onTrade({ mint: 'M', priceSol: 1.1e-6 }, 34000).filter(e => e.kind === 'time');
ok(ex1.length === 2 && ex1.some(e => e.sec === 20) && ex1.some(e => e.sec === 33 && Math.abs(e.netPct - 7) < 0.01), 'exit 20 utama + 33 pembanding net');
ok(book.stats().exit20s.n === 1, 'stats exit20 tampil sebelum posisi selesai');
const ex2 = book.onTrade({ mint: 'M', priceSol: 0.9e-6 }, 61000).filter(e => e.kind === 'time');
ok(ex2.length === 1 && ex2[0].sec === 60 && ex2[0].netPct < 0, 'exit 60 rugi');
ok(book.stats().exit33s.n === 1, 'stats');

const book2 = new PaperBook();
ok(book2.cfg.sizeSol === 0.1, 'size default 0.1 SOL');
book2.openSignal({ mint: 'Z', at: 0, entryPriceSol: 1 });
book2.onTrade({ mint: 'Z', priceSol: 1.2 }, 5000);
const swept = book2.sweep(100000).filter(e => e.kind === 'time');
ok(swept.length === 3 && swept.every(e => e.stale && e.priceSol === 1.2 && e.pnlSol != null), 'sweep pakai harga terakhir, stale dilabeli, PnL dihitung');
ok(Math.abs(swept[0].netPct - 17) < 0.01 && Math.abs(swept[0].pnlSol - 0.017) < 1e-9, 'pnl size 0.1 dari harga terakhir');
ok(book2.stats().exit33s.n === 1 && book2.stats().exit33s.stale === 1 && book2.stats().exit33s.fresh.n === 0, 'stats stale terpisah tapi terhitung');

const book3 = new PaperBook({ roundTripCostPct: 3 });
book3.openSignal({ mint: 'V', at: 0, entryPriceSol: 1 });
const vEx = book3.onTrade({ mint: 'V', priceSol: 1.25 }, 10000).filter(e => e.kind === 'variant');
ok(vEx.some(e => e.variant === 'tp10_sl10' && e.reason === 'tp') && vEx.some(e => e.variant === 'tp20_sl10' && e.reason === 'tp'), 'varian TP kena');
ok(!vEx.some(e => e.variant === 'tp30_sl15'), 'varian TP30 belum kena');
const vEx2 = book3.onTrade({ mint: 'V', priceSol: 0.79 }, 20000).filter(e => e.kind === 'variant');
ok(vEx2.some(e => e.variant === 'tp30_sl15' && e.reason === 'sl') && vEx2.some(e => e.variant === 'tp50_sl20' && e.reason === 'sl'), 'varian SL kena');
book3.sweep(100000);
ok(book3.variantStats().tp10_sl10.tp === 1 && book3.variantStats().tp50_sl20.sl === 1, 'variant stats');

ok(pumpswapFetchEnabled({}, {}) === false, 'default pump.fun saja');
ok(pumpswapFetchEnabled({ BURST_PUMPSWAP_FETCH: '1' }, {}) === true, 'env aktifkan pumpswap');
ok(pumpswapFetchEnabled({ BURST_PUMPSWAP_FETCH: '0' }, { burst_pumpswap_fetch: true }) === false, 'env menang config');
ok(pumpswapFetchEnabled({}, { burst_pumpswap_fetch: true }) === true, 'config aktifkan pumpswap');
const ql = queueLimits({ burst_max_queue: 9999, burst_max_in_flight: 99, burst_fetch_stale_ms: 99999 });
ok(ql.maxQueue === 200 && ql.maxInFlight === 8 && ql.staleMs === 4000, 'antrean di-clamp');
const qd = queueLimits({});
ok(qd.maxQueue === 100 && qd.maxInFlight === 4 && qd.staleMs === 2000, 'antrean default ketat');
// Tier shadow awal 5 dtk + filter umur/MC
const earlyCfg = { windowSec: 5, minTrades: 3, minNetBuySol: 1.5, minBuyShare: 0.8, maxMomentumPct: 15, minUniqueBuyers: 3, minObservedAgeSec: 60, minMcSol: 30, maxMcSol: 300 };
const de = new BurstDetector(earlyCfg);
// token baru terlihat: burst 5dtk tertolak umur
let esig = null;
for (let i = 0; i < 4; i++) esig = de.add({ mint: 'E', owner: 'u'+i, side: 'buy', sol: 0.6, tokens: 6e6, priceSol: 1e-7 }, 1000 + i*500) || esig;
ok(esig === null && de.filterStats.rejectedAge >= 1, 'shadow awal: launch baru tertolak umur');
// sesudah 61 dtk, MC 100 SOL: lolos di jendela 5 dtk
esig = null;
for (let i = 0; i < 5; i++) esig = de.add({ mint: 'E', owner: 'v'+i, side: 'buy', sol: 0.6, tokens: 6e6, priceSol: 1e-7 }, 62000 + i*500) || esig;
ok(esig && esig.windowSec === 5 && esig.mcSol === 100 && esig.observedAgeSec >= 60 && de.filterStats.accepted === 1, 'shadow awal: lolos umur+MC jendela 5dtk');
ok(esig.continuation && esig.continuation.trades >= 2 && esig.continuation.buys >= 1, 'sinyal hanya sesudah aktivitas berlanjut');
// MC terlalu besar tertolak
const de2 = new BurstDetector(earlyCfg);
de2.add({ mint: 'F', owner: 'a', side: 'sell', sol: 0.1, tokens: 1, priceSol: 1e-6 }, 0);
let fsig = null;
for (let i = 0; i < 4; i++) fsig = de2.add({ mint: 'F', owner: 'u'+i, side: 'buy', sol: 0.6, tokens: 6e5, priceSol: 1e-6 }, 70000 + i*500) || fsig;
ok(fsig === null && de2.filterStats.rejectedMcHigh >= 1, 'shadow awal: MC >300 SOL tertolak');
// Anti-stale: burst berhenti sesudah trigger = tidak ada sinyal
const dc = new BurstDetector();
let csig = null;
for (let i = 0; i < 5; i++) csig = dc.add({ mint: 'C', owner: 'u'+i, side: 'buy', sol: 1, tokens: 1e6, priceSol: 1e-6 }, 1000 + i*500) || csig;
ok(csig === null && dc.filterStats.pendingContinuation === 1, 'trigger menunggu konfirmasi aktivitas');
dc.sweep(1000 + 4*500 + 4000);
ok(dc.filterStats.rejectedNoContinuation === 1 && dc.filterStats.accepted === 0, 'tanpa aktivitas berlanjut tertolak anti-stale');
// Aktivitas berlanjut tapi sell mendominasi: belum konfirmasi
const dc2 = new BurstDetector();
let csig2 = null;
for (let i = 0; i < 5; i++) csig2 = dc2.add({ mint: 'D', owner: 'u'+i, side: 'buy', sol: 1, tokens: 1e6, priceSol: 1e-6 }, 1000 + i*500) || csig2;
csig2 = dc2.add({ mint: 'D', owner: 's1', side: 'sell', sol: 2, tokens: 2e6, priceSol: 1e-6 }, 3500) || csig2;
csig2 = dc2.add({ mint: 'D', owner: 's2', side: 'sell', sol: 2, tokens: 2e6, priceSol: 1e-6 }, 4000) || csig2;
ok(csig2 === null, 'lanjutan sell-dominan tidak konfirmasi');
// Tier shadow ketat+umur/MC
const ketatAgeCfg = { windowSec: 15, minTrades: 10, minNetBuySol: 8, minBuyShare: 0.9, minObservedAgeSec: 60, minMcSol: 30, maxMcSol: 300 };
const dk = new BurstDetector(ketatAgeCfg);
dk.add({ mint: 'K', owner: 'a', side: 'sell', sol: 0.1, tokens: 1e6, priceSol: 1e-7 }, 0);
let ksig = null;
for (let i = 0; i < 12; i++) ksig = dk.add({ mint: 'K', owner: 'u'+i, side: 'buy', sol: 1, tokens: 1e7, priceSol: 1e-7 }, 70000 + i*500) || ksig;
ok(ksig && ksig.windowSec === 15 && ksig.mcSol === 100 && dk.filterStats.accepted === 1, 'shadow ketat-umur: lolos umur+MC ambang ketat');
const dk2 = new BurstDetector(ketatAgeCfg);
let ksig2 = null;
for (let i = 0; i < 12; i++) ksig2 = dk2.add({ mint: 'K2', owner: 'u'+i, side: 'buy', sol: 1, tokens: 1e7, priceSol: 1e-7 }, 1000 + i*500) || ksig2;
ok(ksig2 === null && dk2.filterStats.rejectedAge >= 1, 'shadow ketat-umur: launch baru tertolak umur');
// Hemat RAM: cleanup mint sepi, cap tracked, firstSeen hanya tier umur
{
  const d = new BurstDetector({ mintIdleSec: 180, maxTrackedMints: 3 });
  for (let i = 0; i < 5; i++) d.add({ mint: 'M'+i, owner: 'u', side: 'sell', sol: 0.1, priceSol: 1e-7 }, 1000 + i);
  ok(d.firstSeen.size === 0, 'firstSeen tidak disimpan tier tanpa filter umur');
  const c1 = d.cleanup(2000);
  ok(d.byMint.size === 3 && c1.removed === 2, 'cap tracked mint evict terlama');
  const c2 = d.cleanup(2000 + 181000);
  ok(d.byMint.size === 0 && c2.removed === 3, 'mint sepi >180dtk dibuang');
  const da = new BurstDetector({ minObservedAgeSec: 60, firstSeenKeepSec: 60 });
  da.add({ mint: 'A', owner: 'u', side: 'sell', sol: 0.1, priceSol: 1e-7 }, 0);
  da.cleanup(181001);
  ok(da.firstSeen.size === 0 && da.byMint.size === 0, 'firstSeen kedaluwarsa dibuang');
}

// Momentum <=15% syarat utama awal5: spike saat konfirmasi ditolak
{
  const spike = new BurstDetector(earlyCfg);
  spike.add({ mint: 'SP', owner: 'a', side: 'sell', sol: 0.1, priceSol: 1e-7 }, 0);
  let ssig = null;
  for (let i = 0; i < 6; i++) ssig = spike.add({ mint: 'SP', owner: 'u'+i, side: 'buy', sol: 0.6, priceSol: (1 + i*0.05)*1e-7 }, 70000 + i*500) || ssig;
  ok(ssig === null && spike.filterStats.rejectedMomentum === 1 && spike.filterStats.accepted === 0, 'momentum utama: spike >15% ditolak sebelum sinyal');
  const calm = new BurstDetector(earlyCfg);
  calm.add({ mint: 'CA', owner: 'a', side: 'sell', sol: 0.1, priceSol: 1e-7 }, 0);
  let csig3 = null;
  for (let i = 0; i < 6; i++) csig3 = calm.add({ mint: 'CA', owner: 'u'+i, side: 'buy', sol: 0.6, priceSol: (1 + i*0.02)*1e-7 }, 70000 + i*500) || csig3;
  ok(csig3 && csig3.triggerMetrics.momentumPct <= 15 && calm.filterStats.rejectedMomentum === 0, 'momentum utama: <=15% lolos');
}
// Buyer unik >=3 syarat utama: burst 1-2 buyer ditolak
{
  const du = new BurstDetector(earlyCfg);
  du.add({ mint: 'UB', owner: 'a', side: 'sell', sol: 0.1, priceSol: 1e-7 }, 0);
  let usig = null;
  for (let i = 0; i < 6; i++) usig = du.add({ mint: 'UB', owner: 'same'+(i%2), side: 'buy', sol: 0.6, priceSol: 1e-7 }, 70000 + i*500) || usig;
  ok(usig === null && du.filterStats.rejectedUniqueBuyers === 1 && du.filterStats.accepted === 0, 'buyer unik <3 ditolak sebelum sinyal');
}
// Pembanding trigger: momentum + buyer unik utama, dinilai exit 20
{
  const b = new PaperBook({ roundTripCostPct: 3 });
  const mk = (mint, momentumPct, uniqueBuyers, exitPrice) => {
    b.openSignal({ mint, at: 0, entryPriceSol: 1, windowSec: 5, triggerMetrics: { momentumPct, uniqueBuyers } });
    b.onTrade({ mint, priceSol: exitPrice }, 34000);
  };
  mk('T1', 5, 4, 1.10);   // keduanya, net +7
  mk('T2', 25, 1, 0.90);  // spike + buyer kurang, net -13
  mk('T3', 10, 2, 1.00);  // momentum ok saja, net -3
  const tc = b.triggerCompareStats();
  const by = k => tc.buckets.find(x => x.key === k);
  ok(by('utama').signals === 3 && by('utama').n === 3 && Math.abs(by('utama').expectancyNetPct - (-3)) < 0.01, 'triggerCompare utama semua sinyal');
  ok(by('momentum_belum_ekstrem').n === 2 && Math.abs(by('momentum_belum_ekstrem').expectancyNetPct - 2) < 0.01, 'momentum <=15% expectancy');
  ok(by('spike_ditolak').n === 1 && by('spike_ditolak').expectancyNetPct === -13, 'spike >15% kelompok tertolak');
  ok(by('buyer_unik_cukup').n === 1 && by('buyer_unik_cukup').expectancyNetPct === 7 && tc.exitSec === 20, 'buyer unik >=3 utama, compare exit 20');
  ok(by('buyer_unik_kurang').n === 2 && by('keduanya').signals === 1 && by('keduanya').n === 1, 'buyer kurang + keduanya');
  ok(by('utama').seNetPct != null && !('nets' in b.triggerCompare.utama), 'agregat hemat RAM tanpa nets');
  // momentum jendela dari detector features
  const dm = new BurstDetector({ windowSec: 5 });
  dm.add({ mint: 'MM', owner: 'a', side: 'buy', sol: 1, priceSol: 1e-7 }, 1000);
  dm.add({ mint: 'MM', owner: 'b', side: 'buy', sol: 1, priceSol: 1.2e-7 }, 2000);
  ok(dm.features('MM', 2000).w5.priceChangePct === 20 && dm.features('MM', 2000).w5.uniqueBuyers === 2, 'features momentum jendela + buyer unik');
}
// Hemat RAM: PaperBook cap done, statistik kumulatif utuh via arsip
{
  const mk = maxDone => {
    const b = new PaperBook({ maxDone, curveMaxPoints: 10 });
    for (let i = 0; i < 50; i++) {
      b.openSignal({ mint: 'P'+i, at: i * 100000, entryPriceSol: 1e-6, features: { big: 'x'.repeat(100) } });
      b.onTrade({ mint: 'P'+i, priceSol: 1.1e-6 }, i * 100000 + 61000);
      b.sweep(i * 100000 + 71000);
    }
    return b;
  };
  const capped = mk(5), full = mk(10000);
  ok(capped.done.length === 5 && capped.archivedPositions === 45, 'done dibatasi, sisanya arsip');
  ok(!('features' in capped.done[0]), 'payload features dibuang dari done');
  const a = capped.stats().exit33s, f = full.stats().exit33s;
  ok(a.n === f.n && a.expectancyNetPct === f.expectancyNetPct && a.totalPnlSol === f.totalPnlSol && a.medianNetPct === f.medianNetPct, 'statistik arsip = statistik penuh');
  const va = capped.variantStats().tp10_sl10, vf = full.variantStats().tp10_sl10;
  ok(va.n === vf.n && va.tp === vf.tp && va.expectancyNetPct === vf.expectancyNetPct, 'statistik varian arsip utuh');
  ok(capped.curve(33).length <= 11 && Math.abs(capped.curve(33).at(-1).pnl - f.totalPnlSol) < 1e-6, 'kurva ringkas, ujung = total PnL');
}
console.log('burst-stream ' + n + ' check PASS');

import { parsePumpEvent } from '../src/burst-event.js';
const ev = parsePumpEvent(['Program data: vdt/007mYe7k1lLLhK4zi72HjPmxyttJeSIAaK+a14txo502D4+Fz3H40wUAAAAAYW2GBZgAAAABc5jZze/w+Llip9nTGcBu56FZ6KFbFfmdlV8D8M+RJQwwyBtrAAAAAJ8JRi0QAAAAXuj+pF+lAQCfXSIxCQAAAF5Q7FjOpgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABfAAAAAAAAAHksDgAAAAAADTSKtBujRAVSUFqqFOT0vbH/nBAkRj4EV6jUGQn+8qQeAAAAAAAAANZ5BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEgAAAGJ1eV9leGFjdF9xdW90ZV9pbgAAAAAAAAAAAAAAAAAAAAAAiBMAAAAAAAA8FgcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHH40wUAAAAAnwlGLRAAAACfXSIxCQAAAB4AAAAAAAAA1nkEAAAAAADHiHEaAAAAAAAAAAAAAAAAAAAAAAAAAAA='], 'sig');
ok(ev && ev.mint === 'GQHWDomYL8JUbnFJSg49KemTGF8PAiWQWU4ME9Rypump' && ev.side === 'buy' && Math.abs(ev.sol - 0.097777777) < 1e-9, 'pump event decode');
console.log(`burst-stream event check PASS`);

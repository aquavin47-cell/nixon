import assert from 'node:assert';
import fs from 'node:fs';
import { BurstDetector, PaperBook } from '../src/burst.js';
import { LiveEngine } from '../src/live.js';

let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const cfg = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const CH = cfg.burst_choomr_tier;
ok(CH && CH.windowSec === 60 && CH.minTrades === 10 && CH.minUniqueBuyers === 4
  && CH.minMcSol === 15 && CH.maxMcSol === 150, 'config choomr60 burst 60dtk MC kecil');
ok(cfg.burst_live.tier === 'choomr60' && cfg.burst_live.exitSec === 60, 'order paper exit 60');
ok(cfg.burst_rpc_hemat.commitment === 'confirmed'
  && cfg.burst_rpc_hemat.subscribePrograms.join() === 'pumpswap'
  && cfg.burst_rpc_hemat.resolveMintOnlyCandidate === true, 'hemat RPC: PumpSwap saja, confirmed, resolve kandidat saja');
ok(!cfg.burst_early_tier && !cfg.burst_bundle_gate, 'play fresh awal5/bundle gate tidak aktif lagi');

const detCfg = { ...cfg.burst_continuation, ...cfg.burst_memory, ...CH, cooldownSec: cfg.burst_signal_cooldown_sec };
const buy = (pool, i, at, priceSol = 1e-7, mcSol = 100) =>
  ({ mint: pool, pool, owner: 'u' + i, side: 'buy', sol: 0.5, tokens: 5e6, priceSol, mcSol });

// Burst token lama MC 100 SOL: sinyal sesudah konfirmasi 1 buy.
{
  const d = new BurstDetector(detCfg);
  let sig = null;
  for (let i = 0; i < 12; i++) sig = d.add(buy('POOL1', i, 1000 + i * 3000), 1000 + i * 3000) || sig;
  ok(sig && sig.windowSec === 60 && sig.mcSol === 100 && sig.triggerMetrics.uniqueBuyers >= 4,
    'burst 60dtk token lama jadi sinyal');
  ok(d.add(buy('POOL1', 99, 40000), 40000) === null, 'cooldown 600dtk per pool');
}
// MC besar (baru migrasi) ditolak band.
{
  const d = new BurstDetector(detCfg);
  let sig = null;
  for (let i = 0; i < 12; i++) sig = d.add(buy('POOL2', i, 1000 + i * 3000, 5e-7, 500), 1000 + i * 3000) || sig;
  ok(sig === null && d.filterStats.rejectedMcHigh >= 1, 'MC 500 SOL (fresh migrasi) ditolak');
}
// Aktivitas kurang: 6 trade/60dtk tidak sinyal.
{
  const d = new BurstDetector(detCfg);
  let sig = null;
  for (let i = 0; i < 6; i++) sig = d.add(buy('POOL3', i, 1000 + i * 5000), 1000 + i * 5000) || sig;
  ok(sig === null, 'burst lemah tidak sinyal');
}
// Spike momentum >35% dalam jendela ditolak.
{
  const d = new BurstDetector(detCfg);
  let sig = null;
  for (let i = 0; i < 12; i++) {
    const price = (1 + i * 0.04) * 1e-7;
    sig = d.add(buy('POOL4', i, 1000 + i * 3000, price, price * 8e8), 1000 + i * 3000) || sig;
  }
  ok(sig === null && d.filterStats.rejectedMomentum >= 1, 'spike >35% ditolak, tidak kejar puncak');
}
// Paper exit 60 utama, 30/90 pembanding, tanpa TP/SL.
{
  const b = new PaperBook({ exitsSec: cfg.burst_exits_sec, roundTripCostPct: 3, tpslVariants: [] });
  b.openSignal({ mint: 'POOL1', at: 0, entryPriceSol: 1e-7, windowSec: 60 });
  const ex = b.onTrade({ mint: 'POOL1', priceSol: 1.1e-7 }, 61000).filter(e => e.kind === 'time');
  ok(ex.some(e => e.sec === 60 && Math.abs(e.netPct - 7) < 0.01), 'exit60 net +7% sesudah biaya 3%');
  ok(b.stats().exit60s.n === 1, 'stats exit60');
}
// Order paper choomr60 tanpa bundle gate: unverified ditolak,
// bukan bundle_reject (token lama bundle tidak terukur wajar).
{
  const logs = [];
  const eng = new LiveEngine({ cfg: { tier: 'choomr60', sizeSol: 0.1, exitSec: 60 },
    env: { DRY_RUN: 'true' }, log: r => logs.push(r), enrichmentEnabled: false });
  await eng.onSignal('choomr60', { mint: 'MintLama111111111111111111111111111111111', pool: 'POOL1', at: Date.now(), entryPriceSol: 1e-7, mcSol: 100 });
  ok(!logs.some(l => l.event === 'bundle_reject'), 'tidak ada bundle gate di play choomr');
  ok(logs.some(l => l.event === 'filter_reject'), 'unverified tetap ditolak (sampah dibuang)');
}
console.log('choomr ' + n + ' check PASS');

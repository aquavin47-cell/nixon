import assert from 'node:assert';
import { evaluateExit, openPosition, applyExit, entryCostSol, paperStats } from '../src/paper.js';

const cfg = { paper_size_sol: 0.1, tp1_pct: 40, runner_tp_pct: 200, sl_pct: 25, sl_mc_usd: 6000, time_stop_days: 4, fee_pct_per_side: 0.5 };
const now = Date.now();
const mk = () => openPosition({ id: 1, token: { mint: 'M', name: 'N', symbol: 'S', priceUsd: 1, mcUsd: 10000 }, score: 7, now, cfg });
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

// TP1 +40% jual separuh
let p = mk();
let a = evaluateExit(p, 1.4, 14000, now, cfg);
ok(a.length === 1 && a[0].type === 'tp1' && a[0].fraction === 0.5, 'tp1');
let ex = applyExit(p, a[0], 1.4, 14000, now, cfg);
ok(p.tp1Done && p.remainingFraction === 0.5 && !ex.closed, 'tp1 state');
// fee: proceeds 0.1*0.5*1.4*0.995=0.06965, modal fraksi 0.05025, pnl 0.0194
ok(Math.abs(ex.pnlSol - 0.0194) < 1e-9, 'fee pnl tp1');
ok(Math.abs(entryCostSol(0.1, cfg) - 0.1005) < 1e-9, 'entry cost fee');

// runner +200% setelah TP1
a = evaluateExit(p, 3.0, 30000, now, cfg);
ok(a.length === 1 && a[0].type === 'runner_tp' && a[0].fraction === 0.5, 'runner');
ex = applyExit(p, a[0], 3.0, 30000, now, cfg);
ok(ex.closed && ex.totalPnlSol > 0, 'runner closed profit');

// lonjakan langsung +200%: TP1 lalu runner dalam satu siklus
p = mk(); a = evaluateExit(p, 3.2, 32000, now, cfg);
ok(a.map((x) => x.type).join() === 'tp1,runner_tp', 'tp1+runner same cycle');

// breakeven: setelah TP1 harga kembali ke entry
p = mk(); applyExit(p, evaluateExit(p, 1.5, 15000, now, cfg)[0], 1.5, 15000, now, cfg);
a = evaluateExit(p, 1.0, 10000, now, cfg);
ok(a.length === 1 && a[0].type === 'breakeven' && a[0].fraction === 0.5, 'breakeven');

// SL -25% penuh (sebelum TP1)
p = mk(); a = evaluateExit(p, 0.75, 7500, now, cfg);
ok(a.length === 1 && a[0].type === 'sl' && a[0].fraction === 1, 'sl');
ex = applyExit(p, a[0], 0.75, 7500, now, cfg);
ok(ex.closed && ex.totalPnlPct < -25 && ex.totalPnlPct > -27, 'sl pnl incl fee');

// MC floor < $6.000 walau harga belum -25%
p = mk(); a = evaluateExit(p, 0.9, 5900, now, cfg);
ok(a.length === 1 && a[0].type === 'mc_floor', 'mc floor');

// time-stop 4 hari
p = mk(); a = evaluateExit(p, 1.1, 11000, now + 4 * 86400e3, cfg);
ok(a.length === 1 && a[0].type === 'time_stop' && a[0].fraction === 1, 'time stop');

// belum ada aksi di zona netral
p = mk(); ok(evaluateExit(p, 1.1, 11000, now, cfg).length === 0, 'no action');

// statistik
const stats = paperStats([
  { event: 'exit', closed: true, totalPnlSol: 0.02, totalPnlPct: 20 },
  { event: 'exit', closed: true, totalPnlSol: -0.01, totalPnlPct: -10 },
  { event: 'exit', closed: false, totalPnlSol: null, totalPnlPct: null },
]);
ok(stats.closed === 2 && stats.winRatePct === 50 && stats.expectancyPct === 5, 'stats');

console.log(`paper test: ${n} check lolos`);

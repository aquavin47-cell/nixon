import assert from 'node:assert';
import { evaluateExit, openPosition, applyExit, entryCostSol, paperStats, fillDueStages, avgEntry, dcaTriggers, filledSizeSol } from '../src/paper.js';

const cfg = {
  paper_size_sol: 0.1, tp1_pct: 40, runner_tp_pct: 200, sl_pct: 25, sl_mc_usd: 6000,
  time_stop_days: 4, fee_pct_per_side: 0.5,
  dca_enabled: true, tp2_pct: 100, trailing_pct: 30,
  dca_levels: [{ mc: 20000, size: 0.03, sl_pct: 60 }, { mc: 10000, size: 0.03, sl_pct: 50 }, { mc: 6000, size: 0.04, sl_pct: 25 }],
};
const now = Date.now();
// harga sebanding MC: price = mc/10000
const mk = (mc) => openPosition({ id: 1, token: { mint: 'M', name: 'N', symbol: 'S', priceUsd: mc / 10000, mcUsd: mc }, score: 7, now, cfg });
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

// kandidat MC $11K: tahap $20K langsung terisi pada MC aktual, sisanya menunggu
let p = mk(11000);
let fills = fillDueStages(p, 1.1, 11000, now, cfg);
ok(fills.length === 1 && fills[0].levelMc === 20000 && fills[0].mcUsd === 11000, 'tahap terlewati langsung terisi');
ok(Math.abs(filledSizeSol(p) - 0.03) < 1e-9 && p.entryAt === now, 'size terisi tahap 1');
// turun ke $9.500: tahap $10K terisi
fills = fillDueStages(p, 0.95, 9500, now + 600e3, cfg);
ok(fills.length === 1 && fills[0].levelMc === 10000, 'tahap 2 terisi saat level tersentuh');
// tidak terisi ulang
ok(fillDueStages(p, 0.95, 9500, now + 1200e3, cfg).length === 0, 'tidak dobel isi');
// turun ke $6.000: tahap terakhir terisi, rata-rata tertimbang
fills = fillDueStages(p, 0.6, 6000, now + 1800e3, cfg);
ok(fills.length === 1 && Math.abs(filledSizeSol(p) - 0.1) < 1e-9, 'semua tahap terisi 0.1 SOL');
const avg = avgEntry(p);
// (11000*.03 + 9500*.03 + 6000*.04)/0.1 = 8550
ok(Math.abs(avg.mcUsd - 8550) < 1e-6, 'rata-rata entry tertimbang');
// trigger: TP1 8550*1.4=11970, runner 25650, SL 6000*0.75=4500
const trig = dcaTriggers(p, cfg);
ok(Math.abs(trig.tp1McUsd - 11970) < 1e-6 && Math.abs(trig.runnerMcUsd - 25650) < 1e-6, 'trigger TP dari rata-rata');
ok(trig.slMcUsd === 4500 && trig.nextStage === null && trig.filledCount === 3, 'SL $4.500 semua terisi');

// kandidat langsung MC $6K: ketiga tahap terisi sekaligus
p = mk(6000); fills = fillDueStages(p, 0.6, 6000, now, cfg);
ok(fills.length === 3 && Math.abs(avgEntry(p).mcUsd - 6000) < 1e-6, 'langsung semua tahap');

// penurunan bertahap 20K->10K->6K: semua tahap terisi tanpa SL kena
p = mk(20000); fillDueStages(p, 2.0, 20000, now, cfg);
ok(dcaTriggers(p, cfg).slMcUsd === 8000 && dcaTriggers(p, cfg).slPct === 60, 'SL tahap1 -60% = $8.000');
ok(evaluateExit(p, 1.0, 10000, now, cfg).length === 0, 'turun ke 10K belum SL');
fillDueStages(p, 1.0, 10000, now + 600e3, cfg);
ok(dcaTriggers(p, cfg).slMcUsd === 5000 && dcaTriggers(p, cfg).slPct === 50, 'SL tahap2 -50% = $5.000');
ok(evaluateExit(p, 0.6, 6000, now + 600e3, cfg).length === 0, 'turun ke 6K belum SL');
fillDueStages(p, 0.6, 6000, now + 1200e3, cfg);
ok(filledSizeSol(p) === 0.1 && dcaTriggers(p, cfg).slMcUsd === 4500 && dcaTriggers(p, cfg).slPct === 25, 'semua terisi, SL akhir -25% = $4.500');
// isian MC aktual kandidat memakai persen tahapnya: tahap1 @ $11K -> SL -60% = $4.400
p = mk(11000); fillDueStages(p, 1.1, 11000, now, cfg);
ok(dcaTriggers(p, cfg).slMcUsd === 4400, 'SL persen tahap dari MC aktual');
let a = evaluateExit(p, 0.44, 4400, now, cfg);
ok(a.length === 1 && a[0].type === 'sl' && a[0].fraction === 1, 'SL kena di trigger tahap1');
// lantai MC $6K lama TIDAK jadi SL mode uji: semua terisi, MC $5.900 aman
p = mk(6000); fillDueStages(p, 0.6, 6000, now, cfg);
ok(evaluateExit(p, 0.59, 5900, now, cfg).length === 0, 'MC <6K bukan SL mode DCA');
a = evaluateExit(p, 0.45, 4500, now, cfg);
ok(a.length === 1 && a[0].type === 'sl', 'SL tepat $4.500');
let ex = applyExit(p, a[0], 0.45, 4500, now, cfg);
ok(ex.closed && ex.totalPnlPct < -25 && ex.totalPnlPct > -27, 'SL pnl termasuk fee');

// TP1 +40% dari rata-rata jual separuh terisi, fee per tahap
p = mk(10000); fillDueStages(p, 1.0, 10000, now, cfg); // tahap 20K+10K @10K, avg 10K, terisi 0.06
ok(Math.abs(filledSizeSol(p) - 0.06) < 1e-9, 'dua tahap @10K');
a = evaluateExit(p, 1.4, 14000, now, cfg);
ok(a.length === 1 && a[0].type === 'tp1' && a[0].fraction === 0.5, 'tp1 dari rata-rata');
ex = applyExit(p, a[0], 1.4, 14000, now, cfg);
// proceeds 0.06*0.5*1.4*0.995=0.04179 modal fraksi 0.03*1.005=0.03015 pnl 0.01164
ok(Math.abs(ex.pnlSol - 0.01164) < 1e-9 && p.tp1Done && !ex.closed, 'tp1 pnl fee');
// runner +200% dari rata-rata
a = evaluateExit(p, 3.0, 30000, now, cfg);
ok(a.length === 1 && a[0].type === 'runner_tp' && a[0].fraction === 0.5, 'runner');
ex = applyExit(p, a[0], 3.0, 30000, now, cfg);
ok(ex.closed && ex.totalPnlSol > 0, 'runner tutup profit');

// lonjakan langsung +200%: TP1 lalu runner satu siklus
p = mk(10000); fillDueStages(p, 1.0, 10000, now, cfg);
ok(evaluateExit(p, 3.2, 32000, now, cfg).map((x) => x.type).join() === 'tp1,runner_tp', 'tp1+runner');

// impas setelah TP1 kembali ke rata-rata
p = mk(10000); fillDueStages(p, 1.0, 10000, now, cfg);
applyExit(p, evaluateExit(p, 1.4, 14000, now, cfg)[0], 1.4, 14000, now, cfg);
a = evaluateExit(p, 1.0, 10000, now, cfg);
ok(a.length === 1 && a[0].type === 'breakeven', 'breakeven rata-rata');

// TP2 +100% dari rata-rata tutup semua sisa setelah TP1
p = mk(10000); fillDueStages(p, 1.0, 10000, now, cfg);
applyExit(p, evaluateExit(p, 1.4, 14000, now, cfg)[0], 1.4, 14000, now, cfg);
a = evaluateExit(p, 2.0, 20000, now, cfg);
ok(a.length === 1 && a[0].type === 'tp2' && a[0].fraction === 0.5, 'tp2 +100%');
ex = applyExit(p, a[0], 2.0, 20000, now, cfg);
ok(ex.closed && ex.totalPnlSol > 0, 'tp2 tutup profit');
// lonjakan langsung +100%: TP1 lalu TP2 satu siklus
p = mk(10000); fillDueStages(p, 1.0, 10000, now, cfg);
ok(evaluateExit(p, 2.1, 21000, now, cfg).map((x) => x.type).join() === 'tp1,tp2', 'tp1+tp2');

// trailing -30% dari peak setelah TP1
p = mk(10000); fillDueStages(p, 1.0, 10000, now, cfg);
applyExit(p, evaluateExit(p, 1.4, 14000, now, cfg)[0], 1.4, 14000, now, cfg);
ok(p.peakMcUsd === 14000, 'peak mulai di TP1');
ok(evaluateExit(p, 1.8, 18000, now, cfg).length === 0 && p.peakMcUsd === 18000, 'peak naik persisten');
ok(Math.abs(dcaTriggers(p, cfg).trailingMcUsd - 12600) < 1e-6, 'trigger trailing 18000*0.7');
a = evaluateExit(p, 1.26, 12600, now, cfg);
ok(a.length === 1 && a[0].type === 'trailing_stop' && a[0].fraction === 0.5, 'trailing kena');
ex = applyExit(p, a[0], 1.26, 12600, now, cfg);
ok(ex.closed && ex.totalPnlSol > 0, 'trailing tutup tetap profit');

// time-stop 4 hari dari tahap pertama
p = mk(11000); fillDueStages(p, 1.1, 11000, now, cfg);
a = evaluateExit(p, 1.1, 11000, now + 4 * 86400e3, cfg);
ok(a.length === 1 && a[0].type === 'time_stop', 'time stop');
// rencana belum terisi: tidak ada exit
p = mk(25000);
ok(evaluateExit(p, 2.5, 25000, now, cfg).length === 0, 'belum terisi tanpa exit');
ok(Math.abs(entryCostSol(0.03, cfg) - 0.03015) < 1e-9, 'fee tahap');

const stats = paperStats([
  { event: 'exit', closed: true, totalPnlSol: 0.02, totalPnlPct: 20 },
  { event: 'exit', closed: true, totalPnlSol: -0.01, totalPnlPct: -10 },
]);
ok(stats.closed === 2 && stats.winRatePct === 50 && stats.expectancyPct === 5, 'stats');

console.log(`paper test: ${n} check lolos`);

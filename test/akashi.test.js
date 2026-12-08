import assert from 'node:assert';
import {
  detectSetup, stochRsi, pickRotation, filterAkashiUniverse, akashiPriority, openAkashiPosition, fillAkashiStages,
  evaluateAkashiExit, applyAkashiExit, akashiAvgEntry, akashiFilledSizeSol,
  akashiTriggers, akashiStats,
} from '../src/akashi.js';

const cfg = {
  akashi_min_vol5m_usd: 2000, akashi_tp_pct: 35, akashi_cl_ath_pct: 85,
  akashi_time_stop_min: 240, akashi_fee_pct_per_side: 0.5,
  akashi_stage_sizes_sol: [0.057, 0.029, 0.014], akashi_stage_drops_pct: [0, 15, 30],
};
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
const mk = (closes, vols) => closes.map((c, i) => ({ ts: i * 60, o: c, h: c * 1.01, l: c * 0.99, c, v: vols ? vols[i] : 100 }));

// Setup sintetis: ATH 101, kapitulasi trough 19,8 (-80%), rebound 50,5,
// retracement ~45%, volume 5m $3.400, StochRSI cross up K<20.
let closes = [...Array(15).fill(50)];
for (let i = 0; i < 20; i++) closes.push(50 + i * 2.5);
closes.push(100, 80, 60, 45, 35, 28, 23, 20, 21, 24, 28, 33, 39, 45, 50,
  48, 45, 42, 39, 36, 34, 32, 30.5, 29.5, 28.8, 28.2, 27.8, 27.5, 27.3, 27.6);
let vols = closes.map(() => 100); vols[vols.length - 1] = 3000;
const setup = detectSetup(mk(closes, vols), cfg);
ok(setup && setup.retracementPct > 40 && setup.retracementPct < 55, 'setup terdeteksi di zona 40-55%');
ok(setup.capitulationPct > 70 && setup.capitulationPct < 85, 'kapitulasi -70..-85% ATH');
ok(setup.vol5mUsd > 2000 && setup.stochK < 20, 'volume 5m dan StochRSI K<20');
// volume kecil -> bukan setup
ok(detectSetup(mk(closes), cfg) === null, 'volume 5m kecil ditolak');
// tanpa kapitulasi -> bukan setup
ok(detectSetup(mk(Array(80).fill(50), Array(80).fill(3000)), cfg) === null, 'tanpa kapitulasi ditolak');
// candle kurang -> null
ok(detectSetup(mk(closes.slice(0, 40), vols.slice(0, 40)), cfg) === null, 'candle <60 ditolak');
const { k, d } = stochRsi(closes);
ok(k[k.length - 2] <= d[d.length - 2] && k[k.length - 1] > d[d.length - 1], 'StochRSI cross up di candle terakhir');

// Rotasi token melingkar, token tanpa pair dilewati
const toks = Array.from({ length: 10 }, (_, i) => ({ mint: 'M' + i, pairAddress: 'P' + i, priceUsd: 1 }));
toks.push({ mint: 'X', pairAddress: null, priceUsd: 1 });
let r = pickRotation(toks, 8, 4);
ok(r.picked.map((t) => t.mint).join() === 'M0,M1,M2,M3' && r.priorityChecked === 2, 'separuh slot prioritas teratas + rotasi sisanya');
ok(pickRotation([], 0, 4).picked.length === 0, 'universe kosong aman');

// Universe tersaring volume + prioritas koreksi dalam
const uni = [
  { mint: 'NAIK', pairAddress: 'P', priceUsd: 1, volumeH24Usd: 9000, priceChangeH24Pct: 30 },
  { mint: 'DALAM', pairAddress: 'P', priceUsd: 1, volumeH24Usd: 3000, priceChangeH24Pct: -60 },
  { mint: 'SEPI', pairAddress: 'P', priceUsd: 1, volumeH24Usd: 100, priceChangeH24Pct: -80 },
  { mint: 'TAKVOL', pairAddress: 'P', priceUsd: 1, volumeH24Usd: null, priceChangeH6Pct: -30 },
  { mint: 'SEDANG', pairAddress: 'P', priceUsd: 1, volumeH24Usd: 5000, priceChangeH6Pct: -18 },
];
const f = filterAkashiUniverse(uni, { akashi_min_volume_h24_usd: 2000 });
ok(f.universeTotal === 5 && f.universeFiltered === 4 && f.unknownVolume === 1 && f.deepCorrection === 2, 'filter volume: sepi dibuang, tak-volume tetap lewat');
ok(f.tokens.map((t) => t.mint).join() === 'DALAM,TAKVOL,SEDANG,NAIK', 'urutan koreksi dalam > sedang > naik');
ok(akashiPriority({ priceChangeH24Pct: -41 }).tier === 0 && akashiPriority({ priceChangeH6Pct: -16 }).tier === 1 && akashiPriority({}).tier === 2, 'tier prioritas h24/h6');
const rot = pickRotation(uni, 0, 2, { akashi_min_volume_h24_usd: 2000 }, new Set(['DALAM']));
ok(rot.picked[0].mint === 'TAKVOL' && rot.universeFiltered === 3, 'posisi terbuka dikeluarkan dari rotasi');
const rot2 = pickRotation(uni, 0, 4, { akashi_min_volume_h24_usd: 2000 });
ok(rot2.picked.map((t) => t.mint).join() === 'DALAM,TAKVOL,SEDANG,NAIK', 'prioritas teratas selalu dicek, sisanya rotasi');

// Paper: DCA mengecil 0,057/0,029/0,014 di 0/-15%/-30% entry pertama
const now = Date.now();
const token = { mint: 'M', name: 'N', symbol: 'S', pairAddress: 'P', priceUsd: 27.6, mcUsd: 27600 };
let pos = openAkashiPosition({ id: 1, token, setup, now, cfg });
ok(Math.abs(pos.plannedSizeSol - 0.1) < 1e-9, 'total rencana 0,1 SOL');
ok(Math.abs(pos.clPrice - setup.ath * 0.15) < 1e-9, 'CL di 15% ATH (-85%)');
let fills = fillAkashiStages(pos, 27.6, 27600, now, cfg);
ok(fills.length === 1 && fills[0].sizeSol === 0.057, 'tahap 1 langsung terisi 0,057');
ok(fillAkashiStages(pos, 25, 25000, now, cfg).length === 0, 'tahap 2 belum di -15%');
fills = fillAkashiStages(pos, 27.6 * 0.85, 23460, now, cfg);
ok(fills.length === 1 && fills[0].sizeSol === 0.029, 'tahap 2 terisi di -15% sebesar 0,029');
fills = fillAkashiStages(pos, 27.6 * 0.70, 19320, now, cfg);
ok(fills.length === 1 && fills[0].sizeSol === 0.014 && Math.abs(akashiFilledSizeSol(pos) - 0.1) < 1e-9, 'tahap 3 terisi di -30%, total 0,1');
const avg = akashiAvgEntry(pos);
ok(avg.price < 27.6 && avg.price > 27.6 * 0.85, 'rata-rata entry tertimbang di antara tahap');
const trig = akashiTriggers(pos, cfg);
ok(Math.abs(trig.tpPrice - avg.price * 1.35) < 1e-9 && trig.nextStage === null, 'TP +35% dari rata-rata');

// Exit TP
ok(evaluateAkashiExit(pos, avg.price * 1.35, now, cfg)?.type === 'tp', 'TP kena di +35% rata-rata');
const rec = applyAkashiExit(pos, { type: 'tp' }, avg.price * 1.35, 30000, now, cfg);
ok(rec.closed && rec.play === 'akashi' && rec.pnlSol > 0 && rec.pnlPct > 30, 'exit TP PnL positif setelah fee');
// Exit CL -85% ATH
pos = openAkashiPosition({ id: 2, token, setup, now, cfg });
fillAkashiStages(pos, 27.6, 27600, now, cfg);
ok(evaluateAkashiExit(pos, pos.clPrice, now, cfg)?.type === 'cl_ath', 'CL kena di -85% ATH');
// Time-stop 240 menit
ok(evaluateAkashiExit(pos, 27.6, now + 240 * 60e3, cfg)?.type === 'time_stop', 'time-stop 240 menit');
ok(evaluateAkashiExit(pos, 27.6, now + 239 * 60e3, cfg) === null, 'sebelum time-stop belum exit');
// Statistik terpisah
const stats = akashiStats([rec, { event: 'exit', closed: true, totalPnlSol: -0.01, totalPnlPct: -10 }]);
ok(stats.closed === 2 && stats.wins === 1 && stats.winRatePct === 50, 'statistik akashi sendiri');

console.log(`[akashi] ${n} check PASS`);

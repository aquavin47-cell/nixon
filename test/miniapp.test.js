import assert from 'node:assert';
import { renderMiniApp } from '../src/miniapp.js';

const state = {
  startedAt: Date.now() - 3600000, updatedAt: Date.now(), endpoint: 'helius',
  notifications: 1000, trades: 100, fetchErrors: 1, droppedQueue: 2,
  tiers: ['choomr60'].map(name => ({
    name, cfg: { windowSec: 60, minTrades: 10, minNetBuySol: 1, minBuyShare: 0.6, maxMomentumPct: 35, minUniqueBuyers: 4, minMcSol: 15, maxMcSol: 150 }, filterStats: { candidates: 5, rejectedAge: 1, rejectedMcLow: 0, rejectedMcHigh: 0, rejectedNoContinuation: 1, rejectedMomentum: 2 },
    signals: 3, uniqueMints: 3, signalsPerDay: 72, open: 1,
    paper: {
      exit30s: { n: 2, wr: 0.5, expectancyNetPct: 1.2, totalPnlSol: 0.024 },
      exit60s: { n: 2, wr: 0.5, expectancyNetPct: 2.0, totalPnlSol: 0.04, stale: 1 },
      exit90s: { n: 2, wr: 0.5, expectancyNetPct: -0.5, totalPnlSol: -0.01 },
    },
    triggerCompare: { exitSec: 60, maxMomentumPct: 35, minUniqueBuyers: 4, buckets: [{ key:'utama', label:'Utama (momentum ≤35%)', signals:3, n:2, wr:0.5, expectancyNetPct:1.2, seNetPct:2.1, totalPnlSol:0.024, stale:0 }, { key:'keduanya', label:'Utama + shadow buyer unik', signals:1, n:1, wr:1, expectancyNetPct:7, seNetPct:null, totalPnlSol:0.007, stale:0 }] },
    rejectedFreshPool: 2,
    curve60: [{ at: 1, pnl: 0.01 }, { at: 2, pnl: -0.01 }],
  })),
  live: { readiness: { live: false, dryRun: true, route: 'pumpportal', walletConfigured: false },
    tier: 'choomr60', sizeSol: 0.1, exitSec: 60,
    risk: { dailyPnlSol: 0.007, tradesToday: 2, openPositions: 1, killSwitch: false },
    balance: { mode: 'paper', source: 'paper', sol: 0.507, startSol: 0.5, realizedPnlSol: 0.007, openExposureSol: 0.1, unrealizedPnlSol: -0.002, closedTrades: 1 },
    paperBalance: { startSol: 0.5, realizedPnlSol: 0.007, balanceSol: 0.507, openExposureSol: 0.1, unrealizedPnlSol: -0.002, equitySol: 0.505, closedTrades: 1 },
    openPositions: [{ mint: 'MintOpen111111111111111111111111111111111', tier: 'choomr60', openedAt: Date.now() - 10000, sizeSol: 0.1, ageSec: 10, exitInSec: 23, entryMcSol: 100, currentMcSol: 98, unrealizedNetPct: -2, unrealizedPnlSol: -0.002 }],
    closedTrades: [{ mint: 'MintClose11111111111111111111111111111111', tier: 'choomr60', openedAt: Date.now() - 70000, closedAt: Date.now() - 10000, sizeSol: 0.1, holdSec: 60, reason: 'time', entryMcSol: 100, exitMcSol: 110, netPct: 7, pnlSol: 0.007 }],
    stats: { candidates: 1, filterPass: 1, filterReject: 0, unverified: 0, orders: 1, exits: 0, riskReject: 0, errors: 0 },
    filterCompare: { exitSec: 60, pending: 1, closed: 2, dropped: 0, buckets: [
      { key: 'lolos_filter', label: 'Lolos filter', n: 1, wr: 1, expectancyNetPct: 7, seNetPct: null, totalPnlSol: 0.007, stale: 0 },
      { key: 'alasan:dev', label: 'Ditolak: dev', n: 1, wr: 1, expectancyNetPct: 17, seNetPct: null, totalPnlSol: 0.017, stale: 0 },
    ] } },
  lastTradeAt: Date.now() - 2000,
  previousSession: { startedAt: Date.now() - 7200000, savedAt: Date.now() - 3600000, notifications: 9999, trades: 555,
    tiers: [{ name: 'choomr60', signals: 42, open: 0, paper: { exit20s: { n: 40, wr: 0.4, expectancyNetPct: 0.5, totalPnlSol: 0.02 }, exit33s: { n: 40, wr: 0.45, expectancyNetPct: 1.1, totalPnlSol: 0.044 }, exit60s: { n: 40, wr: 0.5, expectancyNetPct: 0.2, totalPnlSol: 0.008 } } }] },
  recentSignals: [{ tier: 'choomr60', mint: 'Mint1111111111111111111111111111111111111', pool: 'Pool111', mcSol: 100, conviction: 'kuat', at: Date.now(), windowSec: 60, features: { w60: { trades: 15, netBuySol: 3.8, buyShare: 0.8, uniqueBuyers: 9 } } }],
  wsBytes: 1048576, estHeliusCredits: 20, poolResolveCalls: 3, poolResolved: 5, poolCacheSize: 5, pumpswapOutOfBand: 999,
};
const html = renderMiniApp(state);
assert.match(html, /NIXON/);
assert.match(html, /PAPER TRADING/);
assert.match(html, /bukan janji profit/);
assert.match(html, /Tier choomr60/);
assert.match(html, /Sinyal live terbaru/);
assert.match(html, /15000/);
assert.match(html, /Sesi sebelumnya \(sebelum restart\)/);
assert.match(html, /tidak dicampur ke statistik sesi berjalan/);
assert.match(html, /trade band MC/);
assert.match(html, /menunggu sinyal pertama sesi ini/);
assert.match(html, /gagal memuat data/);
assert.match(html, /\/api\/state\?t=/);
assert.match(html, /Pengungkapan risiko/);
assert.match(html, /Kesiapan live/);
assert.match(html, /Perbandingan filter \(shadow paper\)/);
assert.match(html, /Exit 60s \(utama\)/);
assert.match(html, /WR 60s/);
assert.match(html, /filtercmp/);
assert.match(html, /Perbandingan trigger/);
assert.match(html, /syarat trigger utama/);
assert.match(html, /tertolak spike momentum/);
assert.match(html, /triggercmp/);
assert.match(html, /Hemat RPC/);
assert.match(html, /rpchemat/);
assert.match(html, /Subscribe hanya PumpSwap commitment confirmed/);
assert.match(html, /pool baru migrasi sesi ini ditolak/);
assert.match(html, /unverified ditolak/);
assert.match(html, /min-width:1024px/);
assert.match(html, /max-width:1440px/);
assert.match(html, /<details>/);
assert.doesNotMatch(html, /PnL sinyal 60s/); // angka utama sederhana, PnL sinyal hanya di detail
assert.match(html, /Saldo wallet/);
assert.match(html, /PnL hari ini/);
assert.match(html, /Trade hari ini/);
assert.match(html, /LIVE — uang sungguhan, saldo wallet on-chain/);
assert.match(html, /getBalance RPC, sinkron/);
assert.match(html, /Saldo paper/);
assert.match(html, /Posisi &amp; trade terakhir/);
assert.match(html, /Posisi terbuka/);
assert.match(html, /Trade close terakhir/);
assert.match(html, /bukan PnL semua sinyal dan bukan saldo wallet/);
assert.match(html, /openpos/);
assert.match(html, /closedtrades/);
assert.match(html, /MC '\+fmt\(p\.entryMcSol,1\)\+' → '\+fmt\(p\.currentMcSol,1\)/);
assert.match(html, /MC '\+fmt\(p\.entryMcSol,1\)\+' → '\+fmt\(p\.exitMcSol,1\)/);
assert.ok(html.length > 5000);
console.log('miniapp PASS');

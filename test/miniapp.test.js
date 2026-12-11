import assert from 'node:assert';
import { renderMiniApp } from '../src/miniapp.js';

const state = {
  startedAt: Date.now() - 3600000, updatedAt: Date.now(), endpoint: 'helius',
  notifications: 1000, trades: 100, fetchErrors: 1, droppedQueue: 2,
  tiers: ['longgar', 'sedang', 'ketat', 'ARC'].map(name => ({
    name, cfg: { minTrades15: 10, minNetBuySol15: 12, minBuyShare15: 1 },
    signals: 3, uniqueMints: 3, signalsPerDay: 72, open: 1,
    paper: {
      exit33s: { n: 2, wr: 0.5, expectancyNetPct: 1.2, totalPnlSol: 0.024 },
      exit60s: { n: 2, wr: 0.5, expectancyNetPct: -0.5, totalPnlSol: -0.01 },
    },
    curve33: [{ at: 1, pnl: 0.05 }, { at: 2, pnl: 0.024 }],
    curve60: [{ at: 1, pnl: 0.01 }, { at: 2, pnl: -0.01 }],
  })),
  live: { readiness: { live: false, dryRun: true, route: 'pumpportal', walletConfigured: false },
    tier: 'ketat', sizeSol: 0.1, exitSec: 33,
    risk: { dailyPnlSol: 0, tradesToday: 0, openPositions: 0, killSwitch: false },
    stats: { candidates: 1, filterPass: 1, filterReject: 0, unverified: 0, orders: 1, exits: 0, riskReject: 0, errors: 0 } },
  recentSignals: [{ tier: 'ARC', mint: 'Mint1111111111111111111111111111111111111', at: Date.now(), features: { w15: { trades: 10, netBuySol: 13.8, buyShare: 1, uniqueBuyers: 9 } } }],
};
const html = renderMiniApp(state);
assert.match(html, /NIXON/);
assert.match(html, /PAPER TRADING/);
assert.match(html, /bukan janji profit/);
assert.match(html, /Kalibrasi ambang \+ shadow awal/);
assert.match(html, /Sinyal live terbaru/);
assert.match(html, /15000/);
assert.match(html, /Pengungkapan risiko/);
assert.match(html, /Kesiapan live \(dormant\)/);
assert.match(html, /min-width:1024px/);
assert.match(html, /max-width:1440px/);
assert.ok(html.length > 5000);
console.log('miniapp PASS');

// Detektor burst buy sub-menit + paper exit 33/60 detik.
export class BurstDetector {
  constructor(cfg = {}) {
    this.cfg = {
      windowsSec: [15, 30, 60],
      minTrades15: 5, minNetBuySol15: 3, minBuyShare15: 0.8,
      cooldownSec: 120, ...cfg,
    };
    this.byMint = new Map();
    this.lastSignal = new Map();
  }
  features(mint, now) {
    const arr = this.byMint.get(mint) || [];
    const out = {};
    for (const w of this.cfg.windowsSec) {
      const s = arr.filter(t => now - t.at <= w * 1000);
      const buys = s.filter(t => t.side === 'buy');
      const sells = s.filter(t => t.side === 'sell');
      out[`w${w}`] = {
        trades: s.length, buys: buys.length, sells: sells.length,
        uniqueBuyers: new Set(buys.map(t => t.owner)).size,
        buySol: +buys.reduce((a, t) => a + t.sol, 0).toFixed(4),
        sellSol: +sells.reduce((a, t) => a + t.sol, 0).toFixed(4),
        netBuySol: +(buys.reduce((a, t) => a + t.sol, 0) - sells.reduce((a, t) => a + t.sol, 0)).toFixed(4),
        buyShare: s.length ? +(buys.length / s.length).toFixed(3) : 0,
      };
    }
    return out;
  }
  add(trade, now = Date.now()) {
    const t = { ...trade, at: now };
    const arr = this.byMint.get(t.mint) || [];
    arr.push(t);
    while (arr.length && now - arr[0].at > 120000) arr.shift();
    this.byMint.set(t.mint, arr);
    if (t.side !== 'buy') return null;
    const f = this.features(t.mint, now);
    const w = f.w15;
    const hit = w.trades >= this.cfg.minTrades15
      && w.netBuySol >= this.cfg.minNetBuySol15
      && w.buyShare >= this.cfg.minBuyShare15;
    if (!hit) return null;
    if (this.lastSignal.has(t.mint) && now - this.lastSignal.get(t.mint) < this.cfg.cooldownSec * 1000) return null;
    this.lastSignal.set(t.mint, now);
    return { mint: t.mint, at: now, entryPriceSol: t.priceSol, trigger: t, features: f };
  }
}

export class PaperBook {
  constructor(cfg = {}) {
    this.cfg = { sizeSol: 1, exitsSec: [33, 60], roundTripCostPct: 3, ...cfg };
    this.open = [];
    this.done = [];
  }
  openSignal(signal) {
    const pos = { ...signal, exits: {}, openedAt: signal.at };
    this.open.push(pos);
    return pos;
  }
  // Panggil tiap trade masuk; kembalikan exit yang baru tertutup.
  onTrade(trade, now = Date.now()) {
    const closed = [];
    for (const pos of this.open) {
      if (pos.mint !== trade.mint) continue;
      for (const sec of this.cfg.exitsSec) {
        if (pos.exits[sec]) continue;
        if (now - pos.openedAt >= sec * 1000) {
          const grossPct = (trade.priceSol / pos.entryPriceSol - 1) * 100;
          pos.exits[sec] = {
            sec, at: now, priceSol: trade.priceSol,
            grossPct: +grossPct.toFixed(3),
            netPct: +(grossPct - this.cfg.roundTripCostPct).toFixed(3),
            pnlSol: +(this.cfg.sizeSol * (grossPct - this.cfg.roundTripCostPct) / 100).toFixed(6),
            stale: false, fillModel: 'last_trade_price_cost_model_not_executable_quote',
          };
          closed.push({ mint: pos.mint, ...pos.exits[sec] });
        }
      }
    }
    this.open = this.open.filter(p => {
      const full = this.cfg.exitsSec.every(s => p.exits[s]);
      if (full) this.done.push(p);
      return !full;
    });
    return closed;
  }
  // Tandai exit basi bila tidak ada trade lanjutan 30 detik sesudah deadline.
  sweep(now = Date.now()) {
    const closed = [];
    for (const pos of this.open) {
      for (const sec of this.cfg.exitsSec) {
        if (pos.exits[sec]) continue;
        if (now - pos.openedAt >= (sec + 30) * 1000) {
          pos.exits[sec] = { sec, at: now, priceSol: null, grossPct: null, netPct: null, pnlSol: null, stale: true };
          closed.push({ mint: pos.mint, ...pos.exits[sec] });
        }
      }
    }
    this.open = this.open.filter(p => {
      const full = this.cfg.exitsSec.every(s => p.exits[s]);
      if (full) this.done.push(p);
      return !full;
    });
    return closed;
  }
  stats() {
    const out = {};
    for (const sec of this.cfg.exitsSec) {
      const xs = this.done.map(p => p.exits[sec]).filter(e => e && !e.stale);
      out[`exit${sec}s`] = {
        n: xs.length,
        wr: xs.length ? +(xs.filter(e => e.netPct > 0).length / xs.length).toFixed(3) : null,
        expectancyNetPct: xs.length ? +(xs.reduce((a, e) => a + e.netPct, 0) / xs.length).toFixed(3) : null,
        totalPnlSol: +xs.reduce((a, e) => a + e.pnlSol, 0).toFixed(6),
        stale: this.done.filter(p => p.exits[sec]?.stale).length,
      };
    }
    return out;
  }
}

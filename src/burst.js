// Detektor burst buy sub-menit + paper exit 33/60 detik.
// Varian TP/SL shadow dinilai dari stream yang sama (bukan aturan utama)
// supaya pilihan TP/SL vs time-exit diputuskan dari data, bukan tebakan.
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

export const DEFAULT_TPSL_VARIANTS = [
  { name: 'tp10_sl10', tpPct: 10, slPct: -10, maxHoldSec: 60 },
  { name: 'tp20_sl10', tpPct: 20, slPct: -10, maxHoldSec: 60 },
  { name: 'tp30_sl15', tpPct: 30, slPct: -15, maxHoldSec: 60 },
  { name: 'tp20_sl20', tpPct: 20, slPct: -20, maxHoldSec: 60 },
  { name: 'tp50_sl20', tpPct: 50, slPct: -20, maxHoldSec: 60 },
];

export class PaperBook {
  constructor(cfg = {}) {
    this.cfg = {
      sizeSol: 0.1, exitsSec: [33, 60], roundTripCostPct: 3,
      // Grace menunggu trade pertama sesudah deadline sebelum memakai
      // harga terakhir yang diketahui.
      exitGraceSec: 10,
      // Harga terakhir lebih tua dari ini dari deadline = stale
      // (tetap dihitung, tapi dilabeli dan dilaporkan terpisah).
      stalePriceAgeSec: 10,
      tpslVariants: DEFAULT_TPSL_VARIANTS,
      ...cfg,
    };
    this.open = [];
    this.done = [];
  }
  openSignal(signal) {
    const pos = {
      ...signal, exits: {}, variants: {}, openedAt: signal.at,
      lastPriceSol: signal.entryPriceSol, lastTradeAt: signal.at,
    };
    this.open.push(pos);
    return pos;
  }
  _exitRecord(pos, { sec, at, priceSol, priceAt, reason, variant = null }) {
    const grossPct = (priceSol / pos.entryPriceSol - 1) * 100;
    const deadline = pos.openedAt + sec * 1000;
    const priceAgeSec = Math.max(0, (deadline - priceAt) / 1000);
    return {
      kind: variant ? 'variant' : 'time',
      ...(variant ? { variant } : {}),
      sec, at, priceSol, priceAt,
      priceAgeSec: +priceAgeSec.toFixed(1),
      holdSec: +((priceAt - pos.openedAt) / 1000).toFixed(1),
      reason,
      grossPct: +grossPct.toFixed(3),
      netPct: +(grossPct - this.cfg.roundTripCostPct).toFixed(3),
      pnlSol: +(this.cfg.sizeSol * (grossPct - this.cfg.roundTripCostPct) / 100).toFixed(6),
      sizeSol: this.cfg.sizeSol,
      stale: priceAgeSec > this.cfg.stalePriceAgeSec,
      fillModel: 'last_trade_price_cost_model_not_executable_quote',
    };
  }
  _prune() {
    this.open = this.open.filter(p => {
      const full = this.cfg.exitsSec.every(s => p.exits[s])
        && this.cfg.tpslVariants.every(v => p.variants[v.name]);
      if (full) this.done.push(p);
      return !full;
    });
  }
  // Panggil tiap trade masuk; kembalikan exit yang baru tertutup.
  onTrade(trade, now = Date.now()) {
    const closed = [];
    for (const pos of this.open) {
      if (pos.mint !== trade.mint || !trade.priceSol) continue;
      pos.lastPriceSol = trade.priceSol;
      pos.lastTradeAt = now;
      const grossPct = (trade.priceSol / pos.entryPriceSol - 1) * 100;
      // Varian TP/SL shadow: sentuhan pertama pada harga trade.
      for (const v of this.cfg.tpslVariants) {
        if (pos.variants[v.name] || now <= pos.openedAt) continue;
        let reason = null;
        if (grossPct >= v.tpPct) reason = 'tp';
        else if (grossPct <= v.slPct) reason = 'sl';
        else if (now - pos.openedAt >= v.maxHoldSec * 1000) reason = 'time';
        if (!reason) continue;
        pos.variants[v.name] = this._exitRecord(pos, {
          sec: v.maxHoldSec, at: now, priceSol: trade.priceSol, priceAt: now,
          reason, variant: v.name,
        });
        closed.push({ mint: pos.mint, ...pos.variants[v.name] });
      }
      for (const sec of this.cfg.exitsSec) {
        if (pos.exits[sec]) continue;
        if (now - pos.openedAt >= sec * 1000) {
          pos.exits[sec] = this._exitRecord(pos, {
            sec, at: now, priceSol: trade.priceSol, priceAt: now, reason: 'time',
          });
          closed.push({ mint: pos.mint, ...pos.exits[sec] });
        }
      }
    }
    this._prune();
    return closed;
  }
  // Tidak ada trade sesudah deadline+grace: exit memakai harga trade
  // terakhir yang diketahui (minimal harga entry), dilabeli stale bila
  // harga itu tua. PnL tetap dihitung — bukan null lagi.
  sweep(now = Date.now()) {
    const closed = [];
    for (const pos of this.open) {
      for (const v of this.cfg.tpslVariants) {
        if (pos.variants[v.name]) continue;
        if (now - pos.openedAt >= (v.maxHoldSec + this.cfg.exitGraceSec) * 1000) {
          pos.variants[v.name] = this._exitRecord(pos, {
            sec: v.maxHoldSec, at: now, priceSol: pos.lastPriceSol,
            priceAt: pos.lastTradeAt, reason: 'time_last_known', variant: v.name,
          });
          closed.push({ mint: pos.mint, ...pos.variants[v.name] });
        }
      }
      for (const sec of this.cfg.exitsSec) {
        if (pos.exits[sec]) continue;
        if (now - pos.openedAt >= (sec + this.cfg.exitGraceSec) * 1000) {
          pos.exits[sec] = this._exitRecord(pos, {
            sec, at: now, priceSol: pos.lastPriceSol,
            priceAt: pos.lastTradeAt, reason: 'time_last_known',
          });
          closed.push({ mint: pos.mint, ...pos.exits[sec] });
        }
      }
    }
    this._prune();
    return closed;
  }
  _summarize(xs) {
    const fresh = xs.filter(e => !e.stale);
    const agg = list => ({
      n: list.length,
      wr: list.length ? +(list.filter(e => e.netPct > 0).length / list.length).toFixed(3) : null,
      expectancyNetPct: list.length ? +(list.reduce((a, e) => a + e.netPct, 0) / list.length).toFixed(3) : null,
      medianNetPct: list.length ? +[...list].sort((a, b) => a.netPct - b.netPct)[Math.floor(list.length / 2)].netPct.toFixed(3) : null,
      totalPnlSol: +list.reduce((a, e) => a + e.pnlSol, 0).toFixed(6),
    });
    return { ...agg(xs), stale: xs.length - fresh.length, fresh: agg(fresh) };
  }
  stats() {
    const out = {};
    for (const sec of this.cfg.exitsSec) {
      const xs = this.done.map(p => p.exits[sec]).filter(e => e && e.pnlSol != null);
      out[`exit${sec}s`] = this._summarize(xs);
    }
    return out;
  }
  variantStats() {
    const out = {};
    for (const v of this.cfg.tpslVariants) {
      const xs = this.done.map(p => p.variants[v.name]).filter(e => e && e.pnlSol != null);
      out[v.name] = {
        ...this._summarize(xs),
        tp: xs.filter(e => e.reason === 'tp').length,
        sl: xs.filter(e => e.reason === 'sl').length,
        time: xs.filter(e => e.reason.startsWith('time')).length,
      };
    }
    return out;
  }
}

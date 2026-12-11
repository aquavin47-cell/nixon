// Detektor burst buy sub-menit + paper exit 33/60 detik.
// Varian TP/SL shadow dinilai dari stream yang sama (bukan aturan utama)
// supaya pilihan TP/SL vs time-exit diputuskan dari data, bukan tebakan.
export class BurstDetector {
  constructor(cfg = {}) {
    this.cfg = {
      windowsSec: [5, 15, 30, 60],
      windowSec: 15,
      minTrades15: 5, minNetBuySol15: 3, minBuyShare15: 0.8,
      cooldownSec: 120,
      // Anti-stale: sinyal hanya diterbitkan bila aktivitas berlanjut
      // sesudah trigger (trade tambahan dalam jendela pendek, ada buy,
      // net buy tidak negatif). Entry = harga trade konfirmasi.
      continuationSec: 3, continuationMinTrades: 2,
      continuationMinBuys: 1, continuationMinNetBuySol: 0, ...cfg,
    };
    // Nama generik untuk tier jendela lain (mis. shadow awal 5 dtk);
    // nama lama *15 tetap berlaku untuk 4 tier kalibrasi.
    this.cfg.minTrades = cfg.minTrades ?? this.cfg.minTrades15;
    this.cfg.minNetBuySol = cfg.minNetBuySol ?? this.cfg.minNetBuySol15;
    this.cfg.minBuyShare = cfg.minBuyShare ?? this.cfg.minBuyShare15;
    this.byMint = new Map();
    this.firstSeen = new Map();
    this.lastSignal = new Map();
    // Pencatatan terkontrol kandidat yang tertolak filter umur/MC,
    // supaya tier shadow bisa dibandingkan adil dgn 4 tier lama.
    this.filterStats = { candidates: 0, accepted: 0, rejectedAge: 0, rejectedMcLow: 0, rejectedMcHigh: 0, rejectedNoContinuation: 0, pendingContinuation: 0 };
    this.lastRejectCount = new Map();
    this.pending = new Map(); // mint -> kandidat menunggu konfirmasi aktivitas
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
  _expirePending(now) {
    for (const [mint, cand] of this.pending) {
      if (now - cand.triggerAt > this.cfg.continuationSec * 1000) {
        this.pending.delete(mint);
        this.filterStats.rejectedNoContinuation++;
      }
    }
    this.filterStats.pendingContinuation = this.pending.size;
  }
  sweep(now = Date.now()) { this._expirePending(now); return this.filterStats; }
  add(trade, now = Date.now()) {
    const t = { ...trade, at: now };
    if (!this.firstSeen.has(t.mint)) this.firstSeen.set(t.mint, now);
    const arr = this.byMint.get(t.mint) || [];
    arr.push(t);
    while (arr.length && now - arr[0].at > 120000) arr.shift();
    this.byMint.set(t.mint, arr);
    this._expirePending(now);
    const cand = this.pending.get(t.mint);
    if (cand && now > cand.triggerAt) {
      cand.contTrades++;
      if (t.side === 'buy') { cand.contBuys++; cand.contNetBuySol += t.sol || 0; }
      else cand.contNetBuySol -= t.sol || 0;
      const confirmed = cand.contTrades >= this.cfg.continuationMinTrades
        && cand.contBuys >= this.cfg.continuationMinBuys
        && cand.contNetBuySol >= this.cfg.continuationMinNetBuySol;
      if (!confirmed) return null;
      this.pending.delete(t.mint);
      this.filterStats.pendingContinuation = this.pending.size;
      this.filterStats.accepted++;
      const mcSol = t.priceSol ? +(t.priceSol * 1e9).toFixed(2) : cand.mcSol;
      return {
        mint: t.mint, at: now, triggerAt: cand.triggerAt,
        entryPriceSol: t.priceSol || cand.entryPriceSol, trigger: cand.trigger,
        features: cand.features, featuresConfirm: this.features(t.mint, now),
        windowSec: this.cfg.windowSec,
        observedAgeSec: +((now - this.firstSeen.get(t.mint)) / 1000).toFixed(1),
        mcSol,
        continuation: {
          trades: cand.contTrades, buys: cand.contBuys,
          netBuySol: +cand.contNetBuySol.toFixed(4),
          delayMs: now - cand.triggerAt,
        },
      };
    }
    if (cand) return null; // trade se-timestamp dgn trigger, tunggu berikutnya
    if (t.side !== 'buy') return null;
    const f = this.features(t.mint, now);
    const w = f[`w${this.cfg.windowSec}`];
    const hit = w.trades >= this.cfg.minTrades
      && w.netBuySol >= this.cfg.minNetBuySol
      && w.buyShare >= this.cfg.minBuyShare;
    if (!hit) return null;
    if (this.lastSignal.has(t.mint) && now - this.lastSignal.get(t.mint) < this.cfg.cooldownSec * 1000) return null;
    // Filter umur/MC (tier shadow awal): umur = sejak pertama terlihat
    // di stream sesi ini (batas bawah umur token, bukan umur on-chain);
    // MC SOL = harga x suplai pump.fun 1 miliar token.
    const observedAgeSec = +((now - this.firstSeen.get(t.mint)) / 1000).toFixed(1);
    const mcSol = t.priceSol ? +(t.priceSol * 1e9).toFixed(2) : null;
    if (this.cfg.minObservedAgeSec != null || this.cfg.minMcSol != null || this.cfg.maxMcSol != null) {
      // Hitung kandidat tertolak maks 1x/15dtk/mint supaya angka
      // terkontrol (bukan per trade evaluasi).
      const countReject = key => {
        if (this.lastRejectCount.has(t.mint) && now - this.lastRejectCount.get(t.mint) < 15000) return;
        this.lastRejectCount.set(t.mint, now);
        this.filterStats.candidates++; this.filterStats[key]++;
      };
      if (this.cfg.minObservedAgeSec != null && observedAgeSec < this.cfg.minObservedAgeSec) { countReject('rejectedAge'); return null; }
      if (this.cfg.minMcSol != null && (mcSol == null || mcSol < this.cfg.minMcSol)) { countReject('rejectedMcLow'); return null; }
      if (this.cfg.maxMcSol != null && (mcSol == null || mcSol > this.cfg.maxMcSol)) { countReject('rejectedMcHigh'); return null; }
      this.filterStats.candidates++;
    } else {
      this.filterStats.candidates++;
    }
    this.lastSignal.set(t.mint, now);
    if (!(this.cfg.continuationSec > 0)) {
      this.filterStats.accepted++;
      return { mint: t.mint, at: now, triggerAt: now, entryPriceSol: t.priceSol, trigger: t, features: f, windowSec: this.cfg.windowSec, observedAgeSec, mcSol, continuation: null };
    }
    this.pending.set(t.mint, {
      triggerAt: now, entryPriceSol: t.priceSol, trigger: t, features: f,
      observedAgeSec, mcSol, contTrades: 0, contBuys: 0, contNetBuySol: 0,
    });
    this.filterStats.pendingContinuation = this.pending.size;
    return null;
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

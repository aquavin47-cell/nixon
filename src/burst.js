// Detektor burst buy sub-menit + paper exit 18 (utama)/30/60 detik.
// Keputusan user 2026-12-13: exit order 18 detik; 30/60 pembanding.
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
      continuationMinBuys: 1, continuationMinNetBuySol: 0,
      // Momentum jendela utama awal5 (dipromosikan dari shadow
      // 2026-12-12): sinyal ditolak bila harga sudah melonjak
      // >maxMomentumPct dalam jendela sampai harga konfirmasi.
      // null = mati (tier generik/test lama).
      // Hemat RAM: state mint sepi/selesai screening dibuang berkala,
      // peta dibatasi keras (evict terlama) supaya sesi panjang stabil.
      mintIdleSec: 180, maxTrackedMints: 4000, firstSeenKeepSec: 1800,
      ...cfg,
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
    this.filterStats = { candidates: 0, accepted: 0, rejectedAge: 0, rejectedMcLow: 0, rejectedMcHigh: 0, rejectedNoContinuation: 0, rejectedMomentum: 0, rejectedUniqueBuyers: 0, pendingContinuation: 0 };
    this.lastRejectCount = new Map();
    this.pending = new Map(); // mint -> kandidat menunggu konfirmasi aktivitas
    this.lastReject = new Map(); // cooldown pendek kandidat ditolak/gagal konfirmasi
    if (!this.cfg.windowsSec.includes(this.cfg.windowSec))
      this.cfg.windowsSec = [...this.cfg.windowsSec, this.cfg.windowSec];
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
        buyers: [...new Set(buys.map(t => t.owner))],
        buySol: +buys.reduce((a, t) => a + t.sol, 0).toFixed(4),
        sellSol: +sells.reduce((a, t) => a + t.sol, 0).toFixed(4),
        netBuySol: +(buys.reduce((a, t) => a + t.sol, 0) - sells.reduce((a, t) => a + t.sol, 0)).toFixed(4),
        buyShare: s.length ? +(buys.length / s.length).toFixed(3) : 0,
        // Momentum jendela: harga trade pertama -> terakhir di jendela.
        // Dipakai trigger utama awal5 (tolak spike >15%) + pembanding buyer unik.
        priceChangePct: (() => {
          const priced = s.filter(t => t.priceSol > 0);
          return priced.length >= 2 ? +((priced[priced.length - 1].priceSol / priced[0].priceSol - 1) * 100).toFixed(3) : null;
        })(),
      };
    }
    return out;
  }
  _expirePending(now) {
    for (const [mint, cand] of this.pending) {
      if (now - cand.triggerAt > this.cfg.continuationSec * 1000) {
        this.pending.delete(mint);
        this.lastReject.set(mint, now);
        this.filterStats.rejectedNoContinuation++;
      }
    }
    this.filterStats.pendingContinuation = this.pending.size;
  }
  // Buang state mint yang selesai screening / sepi: jendela trade
  // (maks 60dtk) dan cooldown (120dtk) sudah lewat, jadi tidak ada
  // keputusan masa depan yang membutuhkannya. firstSeen disimpan
  // lebih lama (filter umur) tapi tetap dibatasi umur + jumlah.
  cleanup(now = Date.now()) {
    this._expirePending(now);
    const idleMs = this.cfg.mintIdleSec * 1000;
    let removed = 0;
    for (const [mint, arr] of this.byMint) {
      const last = arr.length ? arr[arr.length - 1].at : 0;
      if (now - last > idleMs && !this.pending.has(mint)) { this.byMint.delete(mint); removed++; }
    }
    for (const [mint, at] of this.lastSignal)
      if (now - at > this.cfg.cooldownSec * 1000) this.lastSignal.delete(mint);
    for (const [mint, at] of this.lastRejectCount)
      if (now - at > 60000) this.lastRejectCount.delete(mint);
    for (const [mint, at] of this.firstSeen)
      if (now - at > this.cfg.firstSeenKeepSec * 1000 && !this.byMint.has(mint)) this.firstSeen.delete(mint);
    // Batas keras: evict mint paling lama tidak aktif.
    while (this.byMint.size > this.cfg.maxTrackedMints) {
      const oldest = this.byMint.keys().next().value;
      if (this.pending.has(oldest)) break;
      this.byMint.delete(oldest); removed++;
    }
    while (this.firstSeen.size > this.cfg.maxTrackedMints) {
      let evicted = false;
      for (const mint of this.firstSeen.keys()) {
        if (this.pending.has(mint) || this.byMint.has(mint)) continue;
        this.firstSeen.delete(mint); evicted = true; break;
      }
      if (!evicted) break; // semua aktif: cap lunak, jangan reset umur mint aktif
    }
    return { removed, tracked: this.byMint.size, firstSeen: this.firstSeen.size };
  }
  sweep(now = Date.now()) { this._expirePending(now); return this.filterStats; }
  add(trade, now = Date.now()) {
    const t = { ...trade, at: now };
    if (this.cfg.minObservedAgeSec != null) {
      if (!this.firstSeen.has(t.mint)) this.firstSeen.set(t.mint, now);
      else { const v = this.firstSeen.get(t.mint); this.firstSeen.delete(t.mint); this.firstSeen.set(t.mint, v); }
    }
    const arr = this.byMint.get(t.mint) || [];
    arr.push(t);
    while (arr.length && now - arr[0].at > 120000) arr.shift();
    if (arr.length > 2000) arr.splice(0, arr.length - 2000);
    this.byMint.delete(t.mint); this.byMint.set(t.mint, arr); // urutan = terakhir aktif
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
      const confirmFeatures = this.features(t.mint, now);
      const confirmWindow = confirmFeatures[`w${this.cfg.windowSec}`] || {};
      // Momentum dari harga trigger (baseline tetap), bukan awal
      // jendela bergeser yang bisa sudah sesudah spike.
      const fromTrigger = cand.entryPriceSol > 0 && t.priceSol > 0
        ? +((t.priceSol / cand.entryPriceSol - 1) * 100).toFixed(3) : null;
      const momentumPct = Math.max(confirmWindow.priceChangePct ?? -Infinity, fromTrigger ?? -Infinity);
      const momentumVal = Number.isFinite(momentumPct) ? momentumPct : null;
      // Cek ulang band MC + metrik inti burst saat konfirmasi:
      // harga bisa anjlok/tembus band dalam 3 dtk continuation.
      const confirmMcSol = t.mcSol ?? (t.priceSol ? t.priceSol * 1e9 : null);
      const recheckFail = (this.cfg.minMcSol != null && (confirmMcSol == null || confirmMcSol < this.cfg.minMcSol))
        || (this.cfg.maxMcSol != null && (confirmMcSol == null || confirmMcSol > this.cfg.maxMcSol))
        || confirmWindow.trades < this.cfg.minTrades
        || confirmWindow.netBuySol < this.cfg.minNetBuySol
        || confirmWindow.buyShare < this.cfg.minBuyShare;
      if (recheckFail) {
        this.pending.delete(t.mint); this.lastReject.set(t.mint, now);
        this.filterStats.pendingContinuation = this.pending.size;
        this.filterStats.rejectedNoContinuation++;
        return null;
      }
      if (this.cfg.maxMomentumPct != null && !(momentumVal != null && momentumVal <= this.cfg.maxMomentumPct)) {
        this.pending.delete(t.mint); this.lastReject.set(t.mint, now);
        this.filterStats.pendingContinuation = this.pending.size;
        this.filterStats.rejectedMomentum++;
        return null;
      }
      // Buyer unik >=3 syarat trigger utama (eliminasi 2026-12-12:
      // +1,08% n=914 vs <3 -3,00% n=133, exit 33). Dinilai jendela
      // konfirmasi yang sama dengan metrik shadow sebelumnya.
      const unionBuyers = new Set([...(cand.buyers || []), ...(confirmWindow.buyers || [])]).size;
      if (this.cfg.minUniqueBuyers != null && !(unionBuyers >= this.cfg.minUniqueBuyers)) {
        this.pending.delete(t.mint); this.lastReject.set(t.mint, now);
        this.filterStats.pendingContinuation = this.pending.size;
        this.filterStats.rejectedUniqueBuyers++;
        return null;
      }
      this.pending.delete(t.mint);
      this.lastSignal.set(t.mint, now); // cooldown hanya sinyal diterima
      this.filterStats.pendingContinuation = this.pending.size;
      this.filterStats.accepted++;
      const mcSol = t.mcSol != null ? +t.mcSol.toFixed(2) : (t.priceSol ? +(t.priceSol * 1e9).toFixed(2) : cand.mcSol);
      return {
        mint: t.mint, at: now, triggerAt: cand.triggerAt,
        entryPriceSol: t.priceSol || cand.entryPriceSol, trigger: cand.trigger,
        features: cand.features, featuresConfirm: confirmFeatures,
        triggerMetrics: { momentumPct: momentumVal, uniqueBuyers: unionBuyers },
        windowSec: this.cfg.windowSec,
        observedAgeSec: this.firstSeen.has(t.mint) ? +((now - this.firstSeen.get(t.mint)) / 1000).toFixed(1) : null,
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
    if (this.lastReject.has(t.mint) && now - this.lastReject.get(t.mint) < 15000) return null;
    // Filter umur/MC (tier shadow awal): umur = sejak pertama terlihat
    // di stream sesi ini (batas bawah umur token, bukan umur on-chain);
    // MC SOL = harga x suplai pump.fun 1 miliar token.
    const observedAgeSecRaw = this.firstSeen.has(t.mint) ? (now - this.firstSeen.get(t.mint)) / 1000 : 0;
    const observedAgeSec = +observedAgeSecRaw.toFixed(1);
    const mcSolRaw = t.mcSol ?? (t.priceSol ? t.priceSol * 1e9 : null); // mcSol dari supply event PumpSwap bila ada
    const mcSol = mcSolRaw == null ? null : +mcSolRaw.toFixed(2);
    if (this.cfg.minObservedAgeSec != null || this.cfg.minMcSol != null || this.cfg.maxMcSol != null) {
      // Hitung kandidat tertolak maks 1x/15dtk/mint supaya angka
      // terkontrol (bukan per trade evaluasi).
      const countReject = key => {
        if (this.lastRejectCount.has(t.mint) && now - this.lastRejectCount.get(t.mint) < 15000) return;
        this.lastRejectCount.set(t.mint, now);
        this.filterStats.candidates++; this.filterStats[key]++;
      };
      if (this.cfg.minObservedAgeSec != null && observedAgeSecRaw < this.cfg.minObservedAgeSec) { countReject('rejectedAge'); return null; }
      if (this.cfg.minMcSol != null && (mcSolRaw == null || mcSolRaw < this.cfg.minMcSol)) { countReject('rejectedMcLow'); return null; }
      if (this.cfg.maxMcSol != null && (mcSolRaw == null || mcSolRaw > this.cfg.maxMcSol)) { countReject('rejectedMcHigh'); return null; }
      this.filterStats.candidates++;
    } else {
      this.filterStats.candidates++;
    }
    if (!(this.cfg.continuationSec > 0) && this.cfg.maxMomentumPct != null && !(w.priceChangePct != null && w.priceChangePct <= this.cfg.maxMomentumPct)) {
      this.filterStats.rejectedMomentum++;
      return null;
    }
    if (!(this.cfg.continuationSec > 0) && this.cfg.minUniqueBuyers != null && !(w.uniqueBuyers >= this.cfg.minUniqueBuyers)) {
      this.filterStats.rejectedUniqueBuyers++;
      return null;
    }
    if (!(this.cfg.continuationSec > 0)) {
      this.lastSignal.set(t.mint, now);
      this.filterStats.accepted++;
      return { mint: t.mint, at: now, triggerAt: now, entryPriceSol: t.priceSol, trigger: t, features: f, windowSec: this.cfg.windowSec, observedAgeSec, mcSol, continuation: null, triggerMetrics: { momentumPct: w.priceChangePct ?? null, uniqueBuyers: w.uniqueBuyers ?? null } };
    }
    this.pending.set(t.mint, {
      triggerAt: now, entryPriceSol: t.priceSol, trigger: t, features: f,
      observedAgeSec, mcSol, buyers: w.buyers || [], contTrades: 0, contBuys: 0, contNetBuySol: 0,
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
      sizeSol: 0.1, exitsSec: [18, 30, 60], roundTripCostPct: 3,
      // Grace menunggu trade pertama sesudah deadline sebelum memakai
      // harga terakhir yang diketahui.
      exitGraceSec: 10,
      // Harga terakhir lebih tua dari ini dari deadline = stale
      // (tetap dihitung, tapi dilabeli dan dilaporkan terpisah).
      stalePriceAgeSec: 10,
      tpslVariants: DEFAULT_TPSL_VARIANTS,
      // Hemat RAM: posisi selesai diarsipkan jadi agregat ringkas;
      // statistik kumulatif & kurva tetap utuh, objek besar dibuang.
      maxDone: 2000, curveMaxPoints: 300,
      // Pembanding trigger awal5: momentum <=15% kini syarat utama
      // detector; buyer unik tetap shadow. Dinilai exit utama 18dtk.
      triggerShadow: { maxMomentumPct: 15, minUniqueBuyers: 3, exitSec: 18 },
      // Bundle block-0 syarat utama (2026-12-13): sinyal hanya
      // diterbitkan bila bundle terukur >10% (gate di index.js);
      // kelompok di sini untuk laporan — sinyal yang masuk book
      // normalnya hanya kelompok >10%/ekstrem, kelompok <=10% dan
      // tidak terukur terhitung sebagai kandidat tertolak gate di
      // tier.bundleGate, bukan di book ini.
      bundleGate: { minBundlePct: 10, windowSec: 1, exitSec: 18 },
      ...cfg,
    };
    this.open = [];
    this.done = [];
    this.archive = { exits: {}, variants: {} }; // key -> agregat + nets[]
    this.archivedPositions = 0;
    // Agregat angka saja per kelompok trigger (hemat RAM: tanpa
    // riwayat per sinyal, tanpa nets[]; SE dari sumSq).
    this.triggerCompare = {};
    for (const key of ['utama','momentum_belum_ekstrem','spike_ditolak','buyer_unik_cukup','buyer_unik_kurang','keduanya'])
      this.triggerCompare[key] = { signals: 0, n: 0, wins: 0, sumNet: 0, sumSq: 0, sumPnl: 0, stale: 0 };
    // Agregat shadow bundle block-0, pola sama (angka saja).
    this.bundleCompare = {};
    for (const key of ['bundle_le10','bundle_gt10','bundle_ekstrem','bundle_tidak_terukur'])
      this.bundleCompare[key] = { signals: 0, n: 0, wins: 0, sumNet: 0, sumSq: 0, sumPnl: 0, stale: 0, sumBundlePct: 0 };
  }
  _aggNew() { return { n: 0, wins: 0, sumNet: 0, sumPnl: 0, stale: 0, nets: [],
    fresh: { n: 0, wins: 0, sumNet: 0, sumPnl: 0 }, tp: 0, sl: 0, time: 0,
    curvePnl: 0, curvePoints: [] }; }
  _aggAdd(a, e) {
    a.n++; a.sumNet += e.netPct; a.sumPnl += e.pnlSol; a.nets.push(e.netPct);
    // Batas RAM arsip: nets untuk median tidak boleh tumbuh tanpa
    // batas sesi panjang; downsample separuh (median jadi aproksimasi
    // sesudah 10rb exit arsip, expectancy/PnL tetap eksak dari agregat).
    if (a.nets.length > 10000) a.nets = a.nets.filter((_, i) => i % 2 === 0);
    if (e.netPct > 0) a.wins++;
    if (e.stale) a.stale++;
    else { a.fresh.n++; a.fresh.sumNet += e.netPct; a.fresh.sumPnl += e.pnlSol; if (e.netPct > 0) a.fresh.wins++; }
    if (e.reason === 'tp') a.tp++; else if (e.reason === 'sl') a.sl++; else a.time++;
    a.curvePnl += e.pnlSol;
    a.curvePoints.push({ at: e.at, pnl: +a.curvePnl.toFixed(6), netPct: e.netPct });
    if (a.curvePoints.length > this.cfg.curveMaxPoints) {
      // downsample: simpan tiap titik ke-2, titik terakhir selalu ada
      a.curvePoints = a.curvePoints.filter((_, i, xs) => i % 2 === 0 || i === xs.length - 1);
    }
  }
  _archiveOldest() {
    while (this.done.length > this.cfg.maxDone) {
      const pos = this.done.shift();
      this.archivedPositions++;
      for (const sec of this.cfg.exitsSec) {
        const e = pos.exits[sec]; if (!e || e.pnlSol == null) continue;
        (this.archive.exits[sec] ||= this._aggNew());
        this._aggAdd(this.archive.exits[sec], e);
      }
      for (const v of this.cfg.tpslVariants) {
        const e = pos.variants[v.name]; if (!e || e.pnlSol == null) continue;
        (this.archive.variants[v.name] ||= this._aggNew());
        this._aggAdd(this.archive.variants[v.name], e);
      }
    }
  }
  // Kurva PnL kumulatif ringkas (arsip + done), maks curveMaxPoints.
  curve(sec) {
    const a = this.archive.exits[sec];
    let cum = a ? a.curvePnl : 0;
    const pts = a ? [...a.curvePoints] : [];
    const rest = this.done.map(p => p.exits[sec]).filter(e => e && e.pnlSol != null)
      .sort((x, y) => x.at - y.at)
      .map(e => ({ at: e.at, pnl: +(cum += e.pnlSol).toFixed(6), netPct: e.netPct }));
    const all = pts.concat(rest);
    if (all.length <= this.cfg.curveMaxPoints) return all;
    const step = Math.ceil(all.length / this.cfg.curveMaxPoints);
    return all.filter((_, i) => i % step === 0 || i === all.length - 1);
  }
  _triggerGroups(signal) {
    const cfg = this.cfg.triggerShadow || {};
    const w = signal.featuresConfirm?.[`w${signal.windowSec || 5}`] || signal.features?.[`w${signal.windowSec || 5}`] || {};
    const momentumPct = signal.triggerMetrics?.momentumPct ?? w.priceChangePct ?? null;
    const uniqueBuyers = signal.triggerMetrics?.uniqueBuyers ?? w.uniqueBuyers ?? null;
    const groups = ['utama'];
    const momOk = momentumPct != null && momentumPct <= (cfg.maxMomentumPct ?? 15);
    const buyOk = uniqueBuyers != null && uniqueBuyers >= (cfg.minUniqueBuyers ?? 3);
    if (momentumPct != null) groups.push(momOk ? 'momentum_belum_ekstrem' : 'spike_ditolak');
    if (uniqueBuyers != null) groups.push(buyOk ? 'buyer_unik_cukup' : 'buyer_unik_kurang');
    if (momOk && buyOk) groups.push('keduanya');
    return groups;
  }
  _bundleGroups(signal) {
    const cfg = this.cfg.bundleGate || this.cfg.bundleShadow || {};
    const minPct = cfg.minBundlePct ?? cfg.maxBundlePct ?? 10;
    const b = signal.bundle;
    if (!b?.measured || b.bundlePct == null) return ['bundle_tidak_terukur'];
    const groups = [b.bundlePct <= minPct ? 'bundle_le10' : 'bundle_gt10'];
    if (b.bundlePct > 20) groups.push('bundle_ekstrem');
    return groups;
  }
  openSignal(signal) {
    const pos = {
      ...signal, exits: {}, variants: {}, openedAt: signal.at,
      lastPriceSol: signal.entryPriceSol, lastTradeAt: signal.at,
      triggerGroups: this._triggerGroups(signal),
      bundleGroups: this._bundleGroups(signal),
    };
    for (const g of pos.triggerGroups) this.triggerCompare[g].signals++;
    for (const g of pos.bundleGroups) {
      this.bundleCompare[g].signals++;
      if (signal.bundle?.measured) this.bundleCompare[g].sumBundlePct += signal.bundle.bundlePct;
    }
    this.open.push(pos);
    return pos;
  }
  _recordTriggerCompare(pos, e) {
    if (e.kind !== 'time') return;
    if (e.sec === (this.cfg.triggerShadow?.exitSec ?? 18)) for (const g of pos.triggerGroups || ['utama']) {
      const a = this.triggerCompare[g]; if (!a) continue;
      a.n++; a.sumNet += e.netPct; a.sumSq += e.netPct * e.netPct; a.sumPnl += e.pnlSol;
      if (e.netPct > 0) a.wins++;
      if (e.stale) a.stale++;
    }
    // Kelompok bundle dinilai pada exit utama yang sama (18dtk).
    if (e.sec !== ((this.cfg.bundleGate || this.cfg.bundleShadow)?.exitSec ?? 18)) return;
    for (const g of pos.bundleGroups || ['bundle_tidak_terukur']) {
      const a = this.bundleCompare[g]; if (!a) continue;
      a.n++; a.sumNet += e.netPct; a.sumSq += e.netPct * e.netPct; a.sumPnl += e.pnlSol;
      if (e.netPct > 0) a.wins++;
      if (e.stale) a.stale++;
    }
  }
  triggerCompareStats() {
    const cfg = this.cfg.triggerShadow || {};
    const labels = {
      utama: `Utama (momentum ≤${cfg.maxMomentumPct ?? 15}% + buyer unik ≥${cfg.minUniqueBuyers ?? 3})`,
      momentum_belum_ekstrem: `Momentum ≤${cfg.maxMomentumPct ?? 15}% (utama)`,
      spike_ditolak: `Spike >${cfg.maxMomentumPct ?? 15}% (tertolak utama)`,
      buyer_unik_cukup: `Buyer unik ≥${cfg.minUniqueBuyers ?? 3} (utama)`,
      buyer_unik_kurang: `Buyer unik <${cfg.minUniqueBuyers ?? 3} (tertolak utama)`,
      keduanya: 'Utama (momentum + buyer unik)',
    };
    return {
      exitSec: cfg.exitSec ?? 18,
      maxMomentumPct: cfg.maxMomentumPct ?? 15,
      minUniqueBuyers: cfg.minUniqueBuyers ?? 3,
      buckets: Object.entries(this.triggerCompare).map(([key, a]) => {
        const mean = a.n ? a.sumNet / a.n : null;
        const variance = a.n > 1 ? Math.max(0, (a.sumSq - a.n * mean * mean) / (a.n - 1)) : null;
        return { key, label: labels[key], signals: a.signals, n: a.n,
          wr: a.n ? +(a.wins / a.n).toFixed(3) : null,
          expectancyNetPct: mean == null ? null : +mean.toFixed(3),
          seNetPct: variance == null ? null : +Math.sqrt(variance / a.n).toFixed(3),
          totalPnlSol: +a.sumPnl.toFixed(6), stale: a.stale };
      }),
    };
  }
  bundleCompareStats() {
    const cfg = this.cfg.bundleGate || this.cfg.bundleShadow || {};
    const minPct = cfg.minBundlePct ?? cfg.maxBundlePct ?? 10;
    const labels = {
      bundle_le10: `Bundle ≤${minPct}% supply/1dtk (ditolak syarat utama)`,
      bundle_gt10: `Bundle >${minPct}% supply/1dtk (lolos syarat utama)`,
      bundle_ekstrem: 'Bundle ekstrem >20% (subset lolos)',
      bundle_tidak_terukur: 'Bundle tidak terukur (ditolak syarat utama)',
    };
    const measuredSignals = this.bundleCompare.bundle_le10.signals + this.bundleCompare.bundle_gt10.signals;
    const totalSignals = measuredSignals + this.bundleCompare.bundle_tidak_terukur.signals;
    return {
      exitSec: cfg.exitSec ?? 18,
      minBundlePct: minPct,
      maxBundlePct: minPct, // alias lama untuk snapshot Mini App
      windowSec: cfg.windowSec ?? 1,
      measuredSignals, totalSignals,
      coverage: totalSignals ? +(measuredSignals / totalSignals).toFixed(3) : null,
      buckets: Object.entries(this.bundleCompare).map(([key, a]) => {
        const mean = a.n ? a.sumNet / a.n : null;
        const variance = a.n > 1 ? Math.max(0, (a.sumSq - a.n * mean * mean) / (a.n - 1)) : null;
        return { key, label: labels[key], signals: a.signals, n: a.n,
          wr: a.n ? +(a.wins / a.n).toFixed(3) : null,
          expectancyNetPct: mean == null ? null : +mean.toFixed(3),
          seNetPct: variance == null ? null : +Math.sqrt(variance / a.n).toFixed(3),
          totalPnlSol: +a.sumPnl.toFixed(6), stale: a.stale,
          avgBundlePct: a.signals && key !== 'bundle_tidak_terukur' ? +(a.sumBundlePct / a.signals).toFixed(3) : null };
      }),
    };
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
      if (full) {
        // Buang payload besar (features/trigger) — yang dibutuhkan
        // statistik hanya exits/variants.
        this.done.push({ mint: p.mint, openedAt: p.openedAt, entryPriceSol: p.entryPriceSol, exits: p.exits, variants: p.variants });
      }
      return !full;
    });
    this._archiveOldest();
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
          this._recordTriggerCompare(pos, pos.exits[sec]);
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
          this._recordTriggerCompare(pos, pos.exits[sec]);
          closed.push({ mint: pos.mint, ...pos.exits[sec] });
        }
      }
    }
    this._prune();
    return closed;
  }
  _summarize(xs, arch = null) {
    const fresh = xs.filter(e => !e.stale);
    const merge = (list, a) => {
      const n = list.length + (a ? a.n : 0);
      const nets = (a ? a.nets : []).concat(list.map(e => e.netPct)).sort((x, y) => x - y);
      return {
        n,
        wr: n ? +(((a ? a.wins : 0) + list.filter(e => e.netPct > 0).length) / n).toFixed(3) : null,
        expectancyNetPct: n ? +(((a ? a.sumNet : 0) + list.reduce((s, e) => s + e.netPct, 0)) / n).toFixed(3) : null,
        medianNetPct: nets.length ? +nets[Math.floor(nets.length / 2)].toFixed(3) : null,
        totalPnlSol: +(((a ? a.sumPnl : 0) + list.reduce((s, e) => s + e.pnlSol, 0))).toFixed(6),
      };
    };
    const freshArch = arch ? { n: arch.fresh.n, wins: arch.fresh.wins, sumNet: arch.fresh.sumNet, sumPnl: arch.fresh.sumPnl, nets: [] } : null;
    const freshAgg = merge(fresh, freshArch);
    // median fresh dari arsip tidak disimpan terpisah; bila ada arsip
    // fresh, median fresh didekati dari done saja (label jujur di README).
    return { ...merge(xs, arch), stale: (arch ? arch.stale : 0) + (xs.length - fresh.length),
      fresh: { n: freshAgg.n, wr: freshAgg.wr, expectancyNetPct: freshAgg.expectancyNetPct,
        medianNetPct: fresh.length ? +[...fresh].sort((a, b) => a.netPct - b.netPct)[Math.floor(fresh.length / 2)].netPct.toFixed(3) : null,
        totalPnlSol: freshAgg.totalPnlSol } };
  }
  stats() {
    const out = {};
    for (const sec of this.cfg.exitsSec) {
      const xs = this.done.concat(this.open).map(p => p.exits[sec]).filter(e => e && e.pnlSol != null);
      out[`exit${sec}s`] = this._summarize(xs, this.archive.exits[sec] || null);
    }
    return out;
  }
  variantStats() {
    const out = {};
    for (const v of this.cfg.tpslVariants) {
      const xs = this.done.concat(this.open).map(p => p.variants[v.name]).filter(e => e && e.pnlSol != null);
      const a = this.archive.variants[v.name] || null;
      out[v.name] = {
        ...this._summarize(xs, a),
        tp: (a ? a.tp : 0) + xs.filter(e => e.reason === 'tp').length,
        sl: (a ? a.sl : 0) + xs.filter(e => e.reason === 'sl').length,
        time: (a ? a.time : 0) + xs.filter(e => e.reason.startsWith('time')).length,
      };
    }
    return out;
  }
}

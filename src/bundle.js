// Cek bundle block-0 ala trench.bot sebagai SHADOW filter saja:
// persen supply yang dibeli dalam jendela detik pertama sesudah
// CreateEvent pump.fun teramati di stream. Hasilnya hanya dilabeli
// ke sinyal awal5 dan dibandingkan expectancy-nya (lolos vs ditolak
// shadow) di PaperBook — order utama/filter/risk TIDAK berubah.
//
// Kejujuran pengukuran:
// - Jendela dihitung dari waktu notifikasi CreateEvent diterima,
//   bukan slot on-chain persis; buy yang tiba sebelum notifikasi
//   create tidak terhitung (angka = batas bawah).
// - Token yang create-nya tidak teramati (dibuat sebelum sesi,
//   stream putus, PumpSwap token lama) = tidak terukur, masuk
//   kelompok sendiri, tidak dianggap lolos maupun ditolak.
// - Notifikasi logsSubscribe commitment processed terbukti bisa
//   duplikat (sampel live 2026-12-12: ~2x), jadi trade di jendela
//   bundle didedupe per signature supaya persen tidak dobel.
export class BundleTracker {
  constructor(cfg = {}) {
    this.cfg = {
      windowSec: 1,
      // Simpan hasil ukur cukup lama untuk sinyal yang datang
      // belakangan; dibatasi umur + jumlah (hemat RAM).
      keepSec: 7200,
      maxTracked: 10000,
      ...cfg,
    };
    this.byMint = new Map(); // mint -> entri ukur (urutan = create terlama)
    this.stats = { createsSeen: 0, duplicateCreates: 0, duplicateTradesIgnored: 0, windowBuys: 0 };
  }
  onCreate(created, now = Date.now()) {
    if (!created?.mint) return null;
    if (this.byMint.has(created.mint)) { this.stats.duplicateCreates++; return this.byMint.get(created.mint); }
    const entry = {
      mint: created.mint,
      creator: created.creator || null,
      supplyTokens: created.supplyTokens > 0 ? created.supplyTokens : 1e9,
      createdAt: now,
      buyTokens: 0, buySol: 0, buyTrades: 0,
      buyers: new Set(), signatures: new Set(),
    };
    this.byMint.set(created.mint, entry);
    this.stats.createsSeen++;
    while (this.byMint.size > this.cfg.maxTracked)
      this.byMint.delete(this.byMint.keys().next().value);
    return entry;
  }
  onTrade(trade, now = Date.now()) {
    const entry = this.byMint.get(trade?.mint);
    if (!entry || trade.side !== 'buy') return;
    if (now - entry.createdAt > this.cfg.windowSec * 1000) return;
    if (trade.signature) {
      if (entry.signatures.has(trade.signature)) { this.stats.duplicateTradesIgnored++; return; }
      entry.signatures.add(trade.signature);
    }
    entry.buyTokens += trade.tokens || 0;
    entry.buySol += trade.sol || 0;
    entry.buyTrades++;
    if (trade.owner) entry.buyers.add(trade.owner);
    this.stats.windowBuys++;
  }
  // Hasil ukur untuk dilabeli ke sinyal. Belum final (jendela belum
  // lewat) atau create tidak teramati = measured:false.
  lookup(mint, now = Date.now()) {
    const entry = this.byMint.get(mint);
    if (!entry) return { measured: false, reason: 'create_tidak_teramati' };
    if (now - entry.createdAt < this.cfg.windowSec * 1000)
      return { measured: false, reason: 'jendela_belum_selesai' };
    return {
      measured: true,
      windowSec: this.cfg.windowSec,
      bundlePct: +(entry.buyTokens / entry.supplyTokens * 100).toFixed(3),
      buyTokens: Math.round(entry.buyTokens),
      supplyTokens: entry.supplyTokens,
      buySol: +entry.buySol.toFixed(4),
      buyTrades: entry.buyTrades,
      uniqueBuyers: entry.buyers.size,
      creator: entry.creator,
      createdAt: entry.createdAt,
    };
  }
  cleanup(now = Date.now()) {
    let removed = 0;
    for (const [mint, entry] of this.byMint) {
      if (now - entry.createdAt > this.cfg.keepSec * 1000) { this.byMint.delete(mint); removed++; }
    }
    while (this.byMint.size > this.cfg.maxTracked) {
      this.byMint.delete(this.byMint.keys().next().value); removed++;
    }
    return { removed, tracked: this.byMint.size };
  }
  state() {
    return { windowSec: this.cfg.windowSec, tracked: this.byMint.size, ...this.stats };
  }
}

// Cek bundle block-0 ala trench.bot sebagai SYARAT UTAMA sinyal
// awal5 (keputusan user 2026-12-13): persen supply yang dibeli
// dalam jendela detik pertama sesudah CreateEvent pump.fun
// teramati di stream harus >10%; bundle <=10% DAN tidak terukur
// ditolak sebelum sinyal diterbitkan (paper & live sama).
// Dasar data: sesi 6,51 jam exit 18 n=1.244 expectancy -0,25%,
// kelompok bundle >10% +0,42% n=715 vs <=10% -2,34% n=139 dan
// tidak terukur -0,73% n=390; arah sama dengan sesi eliminasi
// 2026-12-12 (>10% +1,21% vs <=10% -2,56%). Belum bukti edge:
// populasi sinyal berubah, sesi sesudah gate tidak sebanding
// langsung dengan sesi sebelumnya.
//
// Kejujuran pengukuran:
// - Jendela dihitung dari waktu notifikasi CreateEvent diterima,
//   bukan slot on-chain persis; buy yang tiba sebelum notifikasi
//   create tidak terhitung (angka = batas bawah).
// - Token yang create-nya tidak teramati (dibuat sebelum sesi,
//   stream putus, PumpSwap token lama) = tidak terukur dan
//   DITOLAK gate (bukan dianggap lolos). Konsekuensi: token lama
//   yang create-nya sebelum sesi tidak akan pernah jadi sinyal.
// - Notifikasi logsSubscribe commitment processed terbukti bisa
//   duplikat (sampel live 2026-12-12: ~2x), jadi trade di jendela
//   bundle didedupe per signature supaya persen tidak dobel.
// Gate bundle syarat utama: hanya terukur DAN > minBundlePct
// yang lolos. Tepat = ambang (10,000%) ditolak; tidak terukur
// (create tak teramati / tiba sesudah trade / jendela belum
// selesai) ditolak dengan alasannya sendiri.
export function evaluateBundleGate(bundle, minBundlePct = 10) {
  if (!bundle?.measured || bundle.bundlePct == null || !Number.isFinite(bundle.bundlePct))
    return { pass: false, reason: `bundle_tidak_terukur_${bundle?.reason || 'tanpa_data'}` };
  if (!(bundle.bundlePct > minBundlePct))
    return { pass: false, reason: `bundle_${bundle.bundlePct}%<=${minBundlePct}%` };
  return { pass: true, reason: null };
}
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
    this.tradeSeenBeforeCreate = new Set();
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
      // Trade tiba sebelum notifikasi create: buy awal hilang dari
      // ukur -> tidak terukur, bukan bundle 0% bersih.
      createLate: this.tradeSeenBeforeCreate.has(created.mint),
    };
    this.byMint.set(created.mint, entry);
    this.stats.createsSeen++;
    while (this.byMint.size > this.cfg.maxTracked)
      this.byMint.delete(this.byMint.keys().next().value);
    return entry;
  }
  onTrade(trade, now = Date.now()) {
    const entry = this.byMint.get(trade?.mint);
    if (!entry) {
      if (trade?.mint) {
        this.tradeSeenBeforeCreate.add(trade.mint);
        while (this.tradeSeenBeforeCreate.size > 10000)
          this.tradeSeenBeforeCreate.delete(this.tradeSeenBeforeCreate.keys().next().value);
      }
      return;
    }
    if (trade.side !== 'buy') return;
    if (now - entry.createdAt > this.cfg.windowSec * 1000) return;
    if (trade.signature) {
      // Per event, bukan per tx: bundle satu tx berisi banyak buy
      // sah; duplikat notifikasi mengulang event yang sama persis.
      const key = `${trade.signature}|${trade.eventIndex ?? ''}|${trade.owner}|${trade.tokens}|${trade.sol}`;
      if (entry.signatures.has(key)) { this.stats.duplicateTradesIgnored++; return; }
      entry.signatures.add(key);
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
    if (entry.createLate) return { measured: false, reason: 'create_tiba_sesudah_trade' };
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
      uniqueBuyers: entry.uniqueBuyersFinal ?? entry.buyers.size,
      creator: entry.creator,
      createdAt: entry.createdAt,
    };
  }
  cleanup(now = Date.now()) {
    let removed = 0;
    for (const [mint, entry] of this.byMint) {
      if (now - entry.createdAt > this.cfg.keepSec * 1000) { this.byMint.delete(mint); removed++; continue; }
      // Jendela ukur lewat: Set besar tidak perlu disimpan 2 jam.
      if (now - entry.createdAt > this.cfg.windowSec * 1000 && entry.signatures.size) {
        entry.uniqueBuyersFinal = entry.buyers.size;
        entry.signatures.clear(); entry.buyers.clear();
      }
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

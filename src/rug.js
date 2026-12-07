// Cek rug 30 detik: lima red flag, >=2 terkonfirmasi = SKIP.
// Logika murni. Flag hanya "terkonfirmasi" bila data pendukung ada;
// data tidak ada -> status "belum" (belum terverifikasi), bukan bersih.
//
// 1. Top holder pegang di bawah 2 SOL (volume palsu): proxy nilai posisi
//    wallet non-LP terbesar = top1Pct x MC / harga SOL. Harga SOL diturunkan
//    dari DexScreener priceUsd/priceNative token itu sendiri. Tanpa salah
//    satu data -> belum.
// 2. Satu wallet pegang di atas 5% supply: top1Pct non-LP.
// 3. Banyak wallet baru diisi barengan (bundle): cluster fresh wallet satu
//    sumber (cluster.js) atau jaringan insider RugCheck >10% supply.
// 4. Chart naik kayak tangga (setup): candle 15m GeckoTerminal — kenaikan
//    sangat rapi tanpa koreksi berarti. Candle kurang -> belum.
// 5. Bubble map penuh wallet nyambung: cluster sumber-dana terbesar >=10%.

export const RUG_FLAG = { FLAG: 'flag', OK: 'ok', UNKNOWN: 'belum' };

export function solPriceUsd(t) {
  if (t?.priceUsd > 0 && t?.priceNative > 0) return t.priceUsd / t.priceNative;
  return t?.solUsd > 0 ? t.solUsd : null;
}

// candles: [{o,h,l,c,v}] lama -> baru. Tangga setup = naik bertahap sangat
// rapi: >=12 candle, >=80% hijau, tidak ada koreksi close >2%, total naik
// >=25%. Di bawah 12 candle datanya tidak cukup -> null (belum).
export function staircaseCheck(candles) {
  if (!Array.isArray(candles) || candles.length < 12) return null;
  const cs = candles.slice(-48).filter((x) => x && x.c > 0 && x.o > 0);
  if (cs.length < 12) return null;
  const green = cs.filter((x) => x.c > x.o).length / cs.length;
  let maxDrop = 0;
  for (let i = 1; i < cs.length; i++) {
    const drop = (cs[i - 1].c - cs[i].c) / cs[i - 1].c;
    if (drop > maxDrop) maxDrop = drop;
  }
  const totalRise = cs[cs.length - 1].c / cs[0].o - 1;
  const flag = green >= 0.8 && maxDrop <= 0.02 && totalRise >= 0.25;
  return { flag, candles: cs.length, greenPct: Math.round(green * 100), maxDropPct: +(maxDrop * 100).toFixed(1), risePct: Math.round(totalRise * 100) };
}

// v = { onchain, rug, cluster, candles } — semua boleh null.
export function evaluateRugFlags(t, v, cfg) {
  const oc = v?.onchain || {};
  const rug = v?.rug || null;
  const cl = v?.cluster || null;
  const minSol = cfg.rug_top_holder_min_sol ?? 2;
  const maxWalletPct = cfg.rug_wallet_max_pct ?? 5;
  const maxFlags = cfg.rug_max_flags ?? 1;
  const flags = [];
  const add = (key, label, status, detail) => flags.push({ key, label, status, detail });

  // 1. Top holder di bawah 2 SOL
  const solUsd = solPriceUsd(t);
  const topValueSol = oc.top1Pct != null && t.mcUsd > 0 && solUsd
    ? (oc.top1Pct / 100) * t.mcUsd / solUsd : null;
  add('top_holder_kecil', `Top holder pegang di bawah ${minSol} SOL (volume palsu)`,
    topValueSol == null ? RUG_FLAG.UNKNOWN : topValueSol < minSol ? RUG_FLAG.FLAG : RUG_FLAG.OK,
    topValueSol == null
      ? 'belum terverifikasi — data top holder/harga SOL tidak ada'
      : `wallet terbesar ${oc.top1Pct.toFixed(1)}% x MC = ±${topValueSol.toFixed(2)} SOL (proxy, SOL $${Math.round(solUsd)})`);

  // 2. Satu wallet di atas 5% supply
  add('wallet_besar', `Satu wallet pegang di atas ${maxWalletPct}% supply`,
    oc.top1Pct == null ? RUG_FLAG.UNKNOWN : oc.top1Pct > maxWalletPct ? RUG_FLAG.FLAG : RUG_FLAG.OK,
    oc.top1Pct == null ? 'belum terverifikasi — cek manual' : `wallet non-LP terbesar ${oc.top1Pct.toFixed(1)}% supply`);

  // 3. Wallet baru diisi barengan (bundle)
  const insiderMax = rug?.insiderNetworks?.length
    ? Math.max(...rug.insiderNetworks.map((n) => n.holdingPct ?? 0)) : null;
  const bundleKnown = cl?.freshCluster != null && cl.knownSources > 0 || insiderMax != null;
  const bundleFlag = cl?.freshCluster === true || (insiderMax != null && insiderMax > 10);
  add('bundle', 'Banyak wallet baru diisi barengan (bundle)',
    bundleFlag ? RUG_FLAG.FLAG : bundleKnown ? RUG_FLAG.OK : RUG_FLAG.UNKNOWN,
    bundleFlag
      ? cl?.freshCluster ? 'ADA cluster fresh wallet dari sumber sama' : `jaringan insider RugCheck ${insiderMax.toFixed(1)}% supply`
      : bundleKnown ? 'tidak ditemukan cluster fresh/insider besar' : 'belum terverifikasi — cek manual');

  // 4. Chart naik kayak tangga
  const stair = staircaseCheck(v?.candles);
  add('tangga', 'Chart naik kayak tangga (setup)',
    stair == null ? RUG_FLAG.UNKNOWN : stair.flag ? RUG_FLAG.FLAG : RUG_FLAG.OK,
    stair == null ? 'belum terverifikasi — candle tidak cukup/gagal diambil'
      : `${stair.candles} candle 15m: ${stair.greenPct}% hijau, koreksi maks ${stair.maxDropPct}%, total ${stair.risePct >= 0 ? '+' : ''}${stair.risePct}%`);

  // 5. Bubble map penuh wallet nyambung
  const clusterKnown = cl != null && cl.knownSources > 0;
  add('bubblemap', 'Bubble map penuh wallet nyambung',
    !clusterKnown ? RUG_FLAG.UNKNOWN : cl.largestClusterPct >= 10 ? RUG_FLAG.FLAG : RUG_FLAG.OK,
    !clusterKnown ? 'belum terverifikasi — cek bubblemap manual'
      : `cluster sumber-dana terbesar ${cl.largestClusterPct.toFixed(1)}% supply (${cl.largestClusterWallets} wallet)`);

  const count = flags.filter((f) => f.status === RUG_FLAG.FLAG).length;
  return { flags, count, skip: count > maxFlags, penalty: count * 1.5 };
}

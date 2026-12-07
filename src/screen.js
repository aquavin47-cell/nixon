// Logika murni screening nixon: filter, checklist ebook, skor, format laporan.
// Fokus HANYA filter ebook Nixon (dip token migrasi + verifikasi manual).
// Sumber verifikasi: DexScreener, RPC Solana, RugCheck, cluster sumber dana,
// proxy keberadaan akun X/website. Item yang tidak bisa diverifikasi otomatis
// berstatus "belum" (belum terverifikasi — cek manual), tidak dikarang lolos.

import { evaluateRugFlags, RUG_FLAG } from './rug.js';

export const STATUS = { PASS: 'lolos', FAIL: 'gagal', UNKNOWN: 'belum' };
const ICON = { lolos: '✅', gagal: '❌', belum: '⚠️' };

export function fmtUsd(n) {
  if (n == null || !isFinite(n)) return '?';
  if (n >= 1000) return '$' + (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return '$' + Math.round(n);
}

export function socialsOf(t) {
  const links = t.links || [];
  return {
    x: links.find((l) => l.type === 'twitter' || /(^|\.)x\.com|twitter\.com/.test(l.url || ''))?.url || null,
    telegram: links.find((l) => l.type === 'telegram' || /t\.me/.test(l.url || ''))?.url || null,
    website: links.find((l) => l.label || (l.type && !['twitter', 'telegram'].includes(l.type)))?.url || null,
  };
}

// Filter keras discovery (semua dari ebook):
// venue PumpSwap (sudah migrasi), MC $6K-$15K, umur pair 1-4 hari,
// volume h24 masih ada, minimal satu sosial.
export function passesFilter(t, cfg) {
  if (t.venue !== 'pumpswap') return false;
  if (!(t.mcUsd >= cfg.mc_min_usd && t.mcUsd <= cfg.mc_max_usd)) return false;
  if (t.ageDays == null || t.ageDays < cfg.age_min_days || t.ageDays > cfg.age_max_days) return false;
  if (!(t.volumeH24Usd >= cfg.min_volume_h24_usd)) return false;
  const s = socialsOf(t);
  if (!s.x && !s.telegram && !s.website) return false;
  return true;
}

// v = { onchain, rug, cluster, narrative } — semua boleh null.
// onchain: { mintRevoked, freezeRevoked, top10Pct, top1Pct, lpSeparated }
export function buildChecklist(t, v, cfg) {
  const s = socialsOf(t);
  const oc = v?.onchain || {};
  const rug = v?.rug || null;
  const cl = v?.cluster || null;
  const nar = v?.narrative || {};
  const buys = t.txnsH24?.buys ?? null;
  const sells = t.txnsH24?.sells ?? null;
  const item = (label, status, detail, weight = 0, earned = 0) => ({ label, status, detail, weight, earned });
  const unknown = (label, detail) => item(label, STATUS.UNKNOWN, detail || 'belum terverifikasi — cek manual');

  const mcOk = t.mcUsd >= cfg.mc_min_usd && t.mcUsd <= cfg.mc_max_usd;
  const ageOk = t.ageDays != null && t.ageDays >= cfg.age_min_days && t.ageDays <= cfg.age_max_days;
  const volOk = t.volumeH24Usd >= cfg.min_volume_h24_usd;
  const socialOk = !!(s.x || s.telegram || s.website);
  const top10Known = oc.top10Pct != null;
  const top10Pass = top10Known && oc.top10Pct < 25;
  const top1Known = oc.top1Pct != null;
  const rugScore = rug?.scoreNormalised ?? null;
  const lpLocked = rug?.lpLockedPct ?? null;
  const devPct = rug?.creatorBalancePct ?? null;
  const devTokens = rug?.creatorTokens ?? null;
  const devRugged = Array.isArray(devTokens) ? devTokens.filter((x) => x?.rugged || x?.isRugged).length : null;
  const insiderMax = rug?.insiderNetworks?.length
    ? Math.max(...rug.insiderNetworks.map((n) => n.holdingPct ?? 0)) : null;
  const clusterKnown = cl != null && cl.knownSources > 0; // 0 sumber diketahui = belum terverifikasi

  return [
    // --- Dip token migrasi ---
    item('Sudah migrasi (venue PumpSwap)', t.venue === 'pumpswap' ? STATUS.PASS : STATUS.FAIL, `venue ${t.venue || '?'}`),
    item('Asal pump.fun (mint berakhiran pump)', /pump$/.test(t.mint || '') ? STATUS.PASS : STATUS.UNKNOWN,
      /pump$/.test(t.mint || '') ? 'mint pump.fun' : 'mint tidak berakhiran pump — cek asal token manual'),
    item(`MC $${cfg.mc_min_usd / 1000}K-$${cfg.mc_max_usd / 1000}K`, mcOk ? STATUS.PASS : STATUS.FAIL,
      `MC ${fmtUsd(t.mcUsd)}`, 0.75, mcOk ? 0.75 : 0),
    item(`Umur ${cfg.age_min_days}-${cfg.age_max_days} hari`, ageOk ? STATUS.PASS : STATUS.FAIL,
      t.ageDays != null ? `umur pair ${t.ageDays.toFixed(1)} hari (pair PumpSwap = sejak migrasi)` : 'umur pair tidak diketahui',
      0.75, ageOk ? 0.75 : 0),
    item('Volume masih ada', volOk ? STATUS.PASS : STATUS.FAIL,
      `volume 24j ${fmtUsd(t.volumeH24Usd)} (ambang ${fmtUsd(cfg.min_volume_h24_usd)})`, 0.75, volOk ? 0.75 : 0),
    unknown('Meme/tema jelas & mudah ditangkap', `nama "${t.name} (${t.symbol})" — nilai manual`),
    item('Ada sosial/komunitas', socialOk ? STATUS.PASS : STATUS.FAIL,
      [s.x && 'X', s.telegram && 'Telegram', s.website && 'website'].filter(Boolean).join(', ') || 'tidak ada link sosial',
      0.5, socialOk ? 0.5 : 0),
    item('Aktivitas beli (proxy tx DexScreener)', buys != null && buys > 0 ? STATUS.PASS : STATUS.FAIL,
      buys != null ? `24j: ${buys} beli / ${sells ?? '?'} jual — proxy, bukan bukti wallet asli` : 'data tx tidak ada',
      0.75, buys != null && buys > 0 ? 0.75 : 0),
    item('Distribusi wallet sehat (dari Top10)',
      top10Known ? (top10Pass ? STATUS.PASS : STATUS.FAIL) : STATUS.UNKNOWN,
      top10Known
        ? `Top10 ${oc.top10Pct.toFixed(1)}%${oc.lpSeparated ? ' (LP terpisah)' : ' (LP belum terpisah — angka konservatif)'}${rug?.totalHolders ? `, ${rug.totalHolders} holder (RugCheck)` : ''}`
        : 'belum terverifikasi — cek manual'),

    // --- Verifikasi narasi (proxy keberadaan akun; isi tetap manual) ---
    item('Proof post / sumber X',
      !s.x ? STATUS.FAIL : nar.xStatus === 'tidak-ada' ? STATUS.FAIL : STATUS.UNKNOWN,
      !s.x ? 'tidak ada link X'
        : nar.xStatus === 'ada' ? `akun X ada (${s.x}) — proof post & keaslian cek manual, sekali klik`
        : nar.xStatus === 'tidak-ada' ? `link X tidak ditemukan (${s.x})`
        : `link X ada (${s.x}) — status akun tidak diketahui, cek manual`,
      0.5, s.x && nar.xStatus !== 'tidak-ada' ? 0.5 : 0),
    unknown('Engagement organik, bukan bot', s.x ? `cek manual di ${s.x}` : undefined),
    unknown('Narasi fase awal-tengah, bukan akhir', s.x ? `cek manual di ${s.x}` : undefined),
    unknown('Koin paling orisinal/kuat di narasinya'),
    unknown('Komunitas bikin konten sendiri, bukan hanya shill CA',
      s.telegram ? `cek manual di ${s.telegram}` : s.x ? `cek manual di ${s.x}` : undefined),

    // --- Verifikasi holder & keamanan ---
    item('LP dipisah dari top holder', oc.lpSeparated ? STATUS.PASS : STATUS.UNKNOWN,
      oc.lpSeparated ? 'akun pool teridentifikasi & dikeluarkan dari Top10' : 'LP belum terpisah — Top10 konservatif, cek manual'),
    item('Top10 tanpa LP <20-25%', top10Known ? (top10Pass ? STATUS.PASS : STATUS.FAIL) : STATUS.UNKNOWN,
      top10Known ? `Top10 ${oc.top10Pct.toFixed(1)}%` : 'belum terverifikasi — cek manual',
      1.5, top10Known ? (oc.top10Pct < 20 ? 1.5 : oc.top10Pct < 25 ? 0.75 : 0) * (oc.lpSeparated ? 1 : 0.5) : 0),
    item('Tidak ada wallet non-LP >5-10%', top1Known ? (oc.top1Pct <= 10 ? STATUS.PASS : STATUS.FAIL) : STATUS.UNKNOWN,
      top1Known ? `wallet terbesar ${oc.top1Pct.toFixed(1)}%` : 'belum terverifikasi — cek manual',
      0.5, top1Known ? (oc.top1Pct <= 5 ? 0.5 : oc.top1Pct <= 10 ? 0.25 : 0) : 0),
    item('Dev kecil & riwayat bersih (RugCheck)',
      devPct == null ? STATUS.UNKNOWN : devPct <= 2 && !devRugged ? STATUS.PASS : devPct > 5 || devRugged ? STATUS.FAIL : STATUS.UNKNOWN,
      devPct == null ? 'belum terverifikasi — cek manual'
        : `saldo dev ${devPct.toFixed(2)}% supply${Array.isArray(devTokens) ? `, ${devTokens.length} token dev sebelumnya${devRugged ? `, ${devRugged} rugged` : ''}` : ', riwayat token dev tidak tersedia'}`,
      0.5, devPct == null ? 0 : devPct <= 2 && !devRugged ? 0.5 : devPct <= 5 && !devRugged ? 0.25 : 0),
    item('Mint authority revoked',
      oc.mintRevoked == null ? STATUS.UNKNOWN : oc.mintRevoked ? STATUS.PASS : STATUS.FAIL,
      oc.mintRevoked == null ? 'belum terverifikasi — cek manual' : oc.mintRevoked ? 'mint revoked' : 'mint MASIH AKTIF',
      0.75, oc.mintRevoked ? 0.75 : 0),
    item('Freeze authority revoked',
      oc.freezeRevoked == null ? STATUS.UNKNOWN : oc.freezeRevoked ? STATUS.PASS : STATUS.FAIL,
      oc.freezeRevoked == null ? 'belum terverifikasi — cek manual' : oc.freezeRevoked ? 'freeze revoked' : 'freeze MASIH AKTIF',
      0.75, oc.freezeRevoked ? 0.75 : 0),
    item('LP burned/locked (RugCheck)',
      lpLocked == null ? STATUS.UNKNOWN : lpLocked >= 90 ? STATUS.PASS : lpLocked >= 50 ? STATUS.UNKNOWN : STATUS.FAIL,
      lpLocked == null ? 'belum terverifikasi — cek manual' : `LP locked ${lpLocked.toFixed(0)}%`,
      0.5, lpLocked == null ? 0 : lpLocked >= 90 ? 0.5 : lpLocked >= 50 ? 0.25 : 0),
    item('Bundle/sniper rendah (proxy insider RugCheck)',
      !rug ? STATUS.UNKNOWN : insiderMax != null && insiderMax > 10 ? STATUS.FAIL
        : rug.graphInsidersDetected > 0 || insiderMax > 0 ? STATUS.UNKNOWN : STATUS.PASS,
      !rug ? 'belum terverifikasi — cek manual'
        : `insider terdeteksi ${rug.graphInsidersDetected ?? '?'}, jaringan insider terbesar ${insiderMax != null ? insiderMax.toFixed(1) + '% supply' : 'tidak ada'} — proxy, cek manual`),
    item('Skor risiko RugCheck',
      rug?.rugged ? STATUS.FAIL : rugScore == null ? STATUS.UNKNOWN : rugScore <= 10 ? STATUS.PASS : rugScore <= 30 ? STATUS.UNKNOWN : STATUS.FAIL,
      rug?.rugged ? 'RugCheck menandai RUGGED'
        : rugScore == null ? 'belum terverifikasi — cek manual'
        : `skor ${rugScore}/100 (kecil = aman)${rug.risks?.length ? ', risiko: ' + rug.risks.map((r) => r.name).join(', ') : ', tanpa risiko terdaftar'}`,
      1, rug?.rugged || rugScore == null ? 0 : rugScore <= 10 ? 1 : rugScore <= 30 ? 0.5 : 0),

    // --- Bubblemap / cluster sumber dana ---
    item('Bubblemap: gelembung mayoritas tersebar (cluster RPC)',
      !clusterKnown ? STATUS.UNKNOWN : cl.largestClusterPct >= 10 ? STATUS.FAIL : cl.largestClusterPct > 0 ? STATUS.UNKNOWN : STATUS.PASS,
      !clusterKnown ? 'belum terverifikasi — cek manual'
        : `${cl.checkedWallets} wallet top ditelusuri, ${cl.knownSources} sumber dana diketahui, cluster sama-sumber terbesar ${cl.largestClusterPct.toFixed(1)}% supply`),
    item('Cluster terbesar memegang porsi kecil supply',
      !clusterKnown ? STATUS.UNKNOWN : cl.largestClusterPct < 5 ? STATUS.PASS : cl.largestClusterPct < 10 ? STATUS.UNKNOWN : STATUS.FAIL,
      !clusterKnown ? 'belum terverifikasi — cek manual'
        : `cluster terbesar ${cl.largestClusterPct.toFixed(1)}% (${cl.largestClusterWallets} wallet)`,
      0.5, !clusterKnown ? 0 : cl.largestClusterPct < 5 ? 0.5 : cl.largestClusterPct < 10 ? 0.25 : 0),
    item('Tidak ada cluster fresh wallet dari satu sumber',
      !clusterKnown ? STATUS.UNKNOWN : cl.freshCluster ? STATUS.FAIL : STATUS.PASS,
      !clusterKnown ? 'belum terverifikasi — cek manual'
        : cl.freshCluster ? 'ADA cluster wallet baru dari sumber sama'
        : `tidak ditemukan (${cl.freshWallets} wallet fresh dari ${cl.checkedWallets} dicek)`),
    item('Dev tidak terhubung ke banyak holder besar',
      rug?.creator && rug.topHolders?.some((h) => h.owner === rug.creator) ? STATUS.FAIL : STATUS.UNKNOWN,
      rug?.creator && rug.topHolders?.some((h) => h.owner === rug.creator)
        ? 'wallet dev termasuk top holder'
        : 'belum terverifikasi penuh — cek bubblemap manual'),

    // --- Cek rug 30 detik (red flag; >=2 = SKIP) ---
    ...rugSection(t, v, cfg),
  ];
}

// Item checklist dari cek rug 30 detik; status flag -> gagal, ok -> lolos,
// belum -> belum. Bobot 0: pengaruhnya lewat penalti skor/skip, bukan bobot.
function rugSection(t, v, cfg) {
  const r = v?.rug30 || evaluateRugFlags(t, v, cfg);
  return r.flags.map((f) => ({
    label: `🚩 ${f.label}`,
    status: f.status === RUG_FLAG.FLAG ? STATUS.FAIL : f.status === RUG_FLAG.OK ? STATUS.PASS : STATUS.UNKNOWN,
    detail: f.detail, weight: 0, earned: 0,
  }));
}

// Skor kesesuaian pantau 1-10, bobot total 10 (item otomatis/proxy saja):
// MC 0.75, umur 0.75, volume 0.75, sosial 0.5, akun X 0.5, aktivitas beli 0.75,
// Top10 1.5 (setengah bila LP belum terpisah), wallet terbesar 0.5, dev 0.5,
// mint 0.75, freeze 0.75, LP locked 0.5, skor RugCheck 1, cluster 0.5.
// Item manual murni tidak menambah/mengurangi skor — tampil sebagai ⚠️.
// Penalti cek rug 30 detik: -1,5 poin per red flag terkonfirmasi.
// >=2 flag (di atas rug_max_flags) = SKIP: tidak buka paper trade.
export function scoreChecklist(checklist, rug30 = null) {
  const earned = checklist.reduce((a, i) => a + (i.earned || 0), 0);
  const max = checklist.reduce((a, i) => a + (i.weight || 0), 0);
  const raw = (max > 0 ? (earned / max) * 10 : 1) - (rug30?.penalty || 0);
  return Math.max(1, Math.min(10, Math.round(raw * 10) / 10));
}

export function scoreBar(score) {
  const filled = Math.round(score);
  return '█'.repeat(filled) + '░'.repeat(10 - filled);
}

export function wibTime(d = new Date()) {
  return d.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' WIB';
}

// candidate: { token, onchain, rug, cluster, checklist, score }
export function formatReport(c) {
  const t = c.token;
  const s = socialsOf(t);
  const oc = c.onchain || {};
  const lines = [];
  lines.push(`[nixon-screen] Kandidat dip token migrasi${c.rug30?.skip ? ' — ⛔ SKIP (cek rug)' : ''}`);
  lines.push(`${t.name} (${t.symbol})`);
  lines.push(`Skor pantau: ${c.score}/10 ${scoreBar(c.score)}`);
  lines.push(`MC ${fmtUsd(t.mcUsd)} | umur pair ${t.ageDays != null ? t.ageDays.toFixed(1) + ' hari' : '?'} | volume 24j ${fmtUsd(t.volumeH24Usd)}`);
  lines.push(`Top10 ${oc.top10Pct != null ? oc.top10Pct.toFixed(1) + '%' + (oc.lpSeparated ? ' (LP terpisah)' : ' (LP belum terpisah)') : 'belum terverifikasi'} | mint ${oc.mintRevoked == null ? '?' : oc.mintRevoked ? 'revoked' : 'AKTIF'} | freeze ${oc.freezeRevoked == null ? '?' : oc.freezeRevoked ? 'revoked' : 'AKTIF'}`);
  if (c.rug) lines.push(`RugCheck: skor ${c.rug.scoreNormalised ?? '?'}/100 | LP locked ${c.rug.lpLockedPct != null ? c.rug.lpLockedPct.toFixed(0) + '%' : '?'} | holder ${c.rug.totalHolders ?? '?'}${c.rug.risks?.length ? ' | risiko: ' + c.rug.risks.map((r) => r.name).join(', ') : ''}`);
  if (c.cluster) lines.push(`Cluster RPC: terbesar ${c.cluster.largestClusterPct.toFixed(1)}% supply (${c.cluster.largestClusterWallets} wallet) dari ${c.cluster.checkedWallets} wallet top dicek`);
  const sosial = [s.x && `X: ${s.x}`, s.telegram && `TG: ${s.telegram}`, s.website && `Web: ${s.website}`].filter(Boolean);
  if (sosial.length) lines.push(sosial.join('\n'));
  lines.push(`Level pantau ebook: $20K / $10K / $6K (MC sekarang ${fmtUsd(t.mcUsd)})`);
  if (c.rug30) {
    lines.push('');
    lines.push(`Cek rug 30 detik: ${c.rug30.count} red flag${c.rug30.skip ? ' — SKIP, tidak dibuka paper trade' : c.rug30.count === 1 ? ' — skor dipotong 1,5' : ''}`);
    for (const f of c.rug30.flags) lines.push(`${f.status === 'flag' ? '🚩' : f.status === 'ok' ? '✅' : '⚠️'} ${f.label} — ${f.detail}`);
  }
  lines.push('');
  lines.push('Checklist ebook:');
  for (const i of c.checklist) lines.push(`${ICON[i.status]} ${i.label} — ${i.detail}`);
  lines.push('');
  lines.push(`DexScreener: https://dexscreener.com/solana/${t.pairAddress || t.mint}`);
  lines.push(`RugCheck: https://rugcheck.xyz/tokens/${t.mint}`);
  lines.push(`CA: ${t.mint}`);
  lines.push(wibTime());
  lines.push('Skor dari item otomatis/proxy saja; item ⚠️ wajib cek manual sebelum entry. Bukan sinyal beli.');
  return lines.join('\n');
}

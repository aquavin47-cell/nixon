// nixon/src/morning.js — laporan pagi Telegram play support: evaluasi
// 24 jam terakhir + saran perbaikan. Data murni dari file
// (trades.jsonl + events.jsonl) + watchlist saat ini. Tanpa network.
// Semua angka memakai format id-ID. Saran bersifat heuristik dan selalu
// menyebut ukuran sampel — bukan perintah, hanya bahan evaluasi.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const DAY_MS = 24 * 3600 * 1000;

const wibDtf = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: false, hourCycle: 'h23',
});
const wibDateDtf = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', weekday: 'long', day: 'numeric', month: 'short', year: 'numeric',
});

// Jam + kunci hari dalam WIB (Asia/Jakarta).
export function wibParts(d = new Date()) {
  const p = {};
  for (const x of wibDtf.formatToParts(d)) p[x.type] = x.value;
  return { hour: Number(p.hour), dayKey: `${p.year}-${p.month}-${p.day}` };
}

export function wibDateStr(d = new Date()) {
  return wibDateDtf.format(d);
}

// Baca N baris terakhir events.jsonl (baris rusak dilewati).
export function readEvents(dataDir, maxLines = 3000) {
  const p = join(dataDir, 'events.jsonl');
  if (!existsSync(p)) return [];
  const lines = readFileSync(p, 'utf8').split('\n').filter(Boolean).slice(-maxLines);
  const out = [];
  for (const l of lines) {
    try { out.push(JSON.parse(l)); } catch { /* lewati baris rusak */ }
  }
  return out;
}

function fmtNum(n, dec = 2) {
  if (n == null || !Number.isFinite(n)) return '-';
  return Number(n).toLocaleString('id-ID', { maximumFractionDigits: dec, minimumFractionDigits: dec });
}

function fmtSigned(n, dec = 4, unit = ' SOL') {
  if (n == null || !Number.isFinite(n)) return '-';
  return (n >= 0 ? '+' : '') + fmtNum(n, dec) + unit;
}

function fmtPct(n, dec = 1) {
  if (n == null || !Number.isFinite(n)) return '-';
  return fmtNum(n, dec) + '%';
}

function bucketStats(closes) {
  const b = { n: 0, wins: 0, pnlSol: 0, pnlPctSum: 0 };
  for (const t of closes) {
    b.n += 1;
    if ((t.pnlSol || 0) >= 0) b.wins += 1;
    b.pnlSol += t.pnlSol || 0;
    b.pnlPctSum += t.pnlPct || 0;
  }
  b.winRate = b.n ? (100 * b.wins) / b.n : null;
  b.expectancyPct = b.n ? b.pnlPctSum / b.n : null;
  return b;
}

function groupBy(closes, keyFn) {
  const m = new Map();
  for (const t of closes) {
    const k = keyFn(t);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(t);
  }
  return [...m.entries()].map(([k, arr]) => ({ key: k, ...bucketStats(arr) }));
}

// Laporan pagi. trades = semua baris trades.jsonl, events = semua baris
// events.jsonl, watchlist = token di registry saat ini [{symbol}].
export function generateMorningReport({ cfg, nowMs, trades, events, watchlist }) {
  const now = nowMs || Date.now();
  const win24 = now - DAY_MS;
  const win48 = now - 2 * DAY_MS;
  const closes = (trades || []).filter((t) => t.event === 'close');
  const c24 = closes.filter((t) => new Date(t.ts).getTime() >= win24);
  const cPrev = closes.filter((t) => {
    const ts = new Date(t.ts).getTime();
    return ts >= win48 && ts < win24;
  });
  // Posisi = tutup penuh (parsial TP1 bukan posisi terpisah). PnL total
  // menjumlah semua close termasuk parsial; WR/expectancy per posisi memakai
  // positionPnlSol pada tutup penuh bila ada.
  const pos24 = c24.filter((t) => !t.partial);
  const posPrev = cPrev.filter((t) => !t.partial);
  const ev24 = (events || []).filter((e) => new Date(e.ts).getTime() >= win24);
  const entries24 = ev24.filter((e) => e.type === 'entry').length;
  const feedErrors24 = ev24.filter((e) => e.type === 'feed_error').length;
  const skips = {};
  for (const e of ev24.filter((e) => e.type === 'entry_skip')) {
    const r = String(e.reason || 'lainnya').split(' ')[0];
    skips[r] = (skips[r] || 0) + 1;
  }
  const screens = ev24.filter((e) => e.type === 'screen');
  const lastScreen = screens.length ? screens[screens.length - 1] : null;
  const s24 = bucketStats(pos24.map((t) => ({ ...t, pnlSol: t.positionPnlSol ?? t.pnlSol })));
  const sPrev = bucketStats(posPrev.map((t) => ({ ...t, pnlSol: t.positionPnlSol ?? t.pnlSol })));
  const pnl24All = c24.reduce((sum, t) => sum + (t.pnlSol || 0), 0);
  const exits = {};
  for (const t of c24) exits[t.reason || '-'] = (exits[t.reason || '-'] || 0) + 1;
  const tp1s = c24.filter((t) => t.reason === 'take_profit_1').length;
  const avgHoldMin = pos24.length
    ? Math.round(pos24.reduce((s, t) => s + (t.holdMs || 0), 0) / pos24.length / 60000)
    : null;

  const lines = [];
  lines.push(`📊 Laporan Pagi nixon — ${wibDateStr(new Date(now))} (WIB)`);
  lines.push(`Periode: 24 jam terakhir (vs 24 jam sebelumnya)`);
  lines.push('');
  if (pos24.length || c24.length) {
    const prevBit = posPrev.length
      ? ` (sebelumnya ${posPrev.length} posisi, WR ${fmtPct(sPrev.winRate, 0)}, PnL ${fmtSigned(sPrev.pnlSol)})`
      : ' (belum ada data pembanding)';
    lines.push(`Posisi tertutup: ${pos24.length}x${prevBit} · Win ${s24.wins}x / Lose ${pos24.length - s24.wins}x · WR ${fmtPct(s24.winRate, 0)}`);
    lines.push(`PnL: ${fmtSigned(pnl24All)} · Expectancy: ${fmtSigned(s24.expectancyPct, 2, '% / posisi')} · Hold rata-rata ${avgHoldMin ?? '-'} mnt`);
    const exitBit = Object.entries(exits).map(([k, v]) => `${k} ${v}x`).join(', ');
    lines.push(`Exit: ${exitBit || '-'}`);
    if (tp1s) lines.push(`TP1 (jual separuh) tercapai: ${tp1s}x`);
    for (const g of groupBy(pos24, (t) => t.venue || '-')) {
      lines.push(`- Kolam ${g.key}: ${g.n} posisi (WR ${fmtPct(g.winRate, 0)}, ${fmtSigned(g.pnlSol)})`);
    }
    const byNo = groupBy(pos24, (t) => `#${t.entryNo || 1}`);
    if (byNo.length > 1) {
      lines.push(`- Entry#: ${byNo.map((g) => `${g.key} ${g.n}x (WR ${fmtPct(g.winRate, 0)})`).join(' · ')}`);
    }
  } else {
    lines.push('Posisi tertutup 24 jam terakhir: 0x.');
  }
  lines.push(`Entry terpicu: ${entries24}x` + (Object.keys(skips).length
    ? ` · Ditolak: ${Object.entries(skips).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${v}x`).join(', ')}`
    : ''));
  lines.push(`Feed error 24j: ${feedErrors24}x · Watchlist: ${(watchlist || []).length} token${(watchlist || []).length ? ` (${(watchlist || []).map((w) => w.symbol).join(', ')})` : ''}`);
  if (lastScreen) {
    lines.push(`Screening terakhir: ${lastScreen.screened ?? '-'} token dicek, ${(lastScreen.candidates || []).length} lolos (${(lastScreen.candidates || []).join(', ') || '-'})`);
  }
  lines.push('');
  lines.push('Evaluasi & saran:');
  const tips = [];
  if (!pos24.length) {
    tips.push('- Belum ada posisi tertutup 24 jam terakhir — support di band MC $20-50K jarang terbentuk, market sepi, atau syarat sentuhan/pantulan terlalu ketat. Pantau 1-2 hari lagi sebelum mengubah apa pun.');
  } else {
    if (pos24.length < 5) tips.push(`- Sampel masih kecil (n=${pos24.length} posisi) — saran di bawah belum signifikan, jangan ubah parameter hanya dari data ini.`);
    const breaks = pos24.filter((t) => t.reason === 'support_break' || t.reason === 'stop_loss').length;
    if (pos24.length >= 10 && breaks / pos24.length >= 0.5) {
      tips.push(`- ${Math.round((100 * breaks) / pos24.length)}% posisi berakhir support jebol/cut loss (n=${pos24.length}) — lantai yang dipilih lemah. Pertimbangkan sentuhan min 3x atau pantulan min lebih besar supaya support lebih teruji.`);
    }
    const timeStops = pos24.filter((t) => t.reason === 'time_stop').length;
    if (pos24.length >= 10 && timeStops / pos24.length >= 0.5) {
      tips.push(`- ${Math.round((100 * timeStops) / pos24.length)}% posisi berakhir time-stop (n=${pos24.length}) — harga tidak bergerak cukup setelah bounce. Pertimbangkan TP1 lebih dekat atau time-stop lebih pendek supaya modal tidak terkunci.`);
    }
    if (s24.winRate != null && s24.winRate >= 55 && pos24.length >= 10) {
      tips.push(`- Win rate ${fmtPct(s24.winRate, 0)} bagus (n=${pos24.length}) — tidak ada perubahan mendesak, pertahankan parameter.`);
    }
    if (tp1s >= 3) {
      const afterTp1 = pos24.filter((t) => ['take_profit_2', 'trailing_stop'].includes(t.reason));
      tips.push(`- TP1 tercapai ${tp1s}x; ${afterTp1.length} posisi lanjut ke TP2/trailing. Bila sisa posisi sering balik turun, pertimbangkan trailing lebih ketat.`);
    }
  }
  if (feedErrors24 > 0) {
    tips.push(`- Feed error ${feedErrors24}x dalam 24 jam — bila berlanjut, periksa CoinGecko Demo key / limit (cek baris '[nixon] data feed' di log).`);
  }
  if (skips['modal-terbuka-penuh'] >= 3) {
    tips.push(`- Sering ditolak karena modal terbuka penuh (${skips['modal-terbuka-penuh']}x) — batas max posisi/modal mengikat; entry terlewat saat 3 posisi sedang terbuka.`);
  }
  if (skips['re-entry-maks-3x'] >= 3 || skips['re-entry-maks'] >= 3) {
    tips.push(`- Sering mentok batas re-entry (${skips['re-entry-maks-3x'] || skips['re-entry-maks']}x) — token yang sama berulang kali membentuk support; periksa apakah re-entry-nya memang menguntungkan sebelum menaikkan batas.`);
  }
  if ((watchlist || []).length < 3) {
    tips.push(`- Watchlist kecil (${(watchlist || []).length} token) — peluang entry sedikit; screening mungkin terlalu ketat atau market sedang sepi.`);
  }
  if (!tips.length) tips.push('- Tidak ada sinyal perbaikan yang jelas hari ini — pertahankan parameter.');
  lines.push(...tips);
  lines.push('');
  lines.push('Ubah parameter: Mini App → submenu Ubah Strategi.');
  return lines.join('\n');
}

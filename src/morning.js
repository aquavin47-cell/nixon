// nixon/src/morning.js — laporan pagi Telegram: evaluasi 24 jam terakhir +
// saran perbaikan terhadap perubahan market. Data murni dari file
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
  const s24 = bucketStats(c24);
  const sPrev = bucketStats(cPrev);
  const exits = {};
  for (const t of c24) exits[t.reason || '-'] = (exits[t.reason || '-'] || 0) + 1;
  const runners = c24.filter((t) => t.extended);
  const runnerAvg = runners.length
    ? runners.reduce((s, t) => s + (t.pnlPct || 0), 0) / runners.length
    : null;
  const avgHoldSec = c24.length
    ? Math.round(c24.reduce((s, t) => s + (t.holdMs || 0), 0) / c24.length / 1000)
    : null;
  const trig = cfg?.trigger?.rise_pct_5m ?? 20;
  const runnerMin = cfg?.exit?.runner_min_pnl_pct ?? 15;

  const lines = [];
  lines.push(`📊 Laporan Pagi nixon — ${wibDateStr(new Date(now))} (WIB)`);
  lines.push(`Periode: 24 jam terakhir (vs 24 jam sebelumnya)`);
  lines.push('');
  if (c24.length) {
    const prevBit = cPrev.length
      ? ` (sebelumnya ${cPrev.length}x, WR ${fmtPct(sPrev.winRate, 0)}, PnL ${fmtSigned(sPrev.pnlSol)})`
      : ' (belum ada data pembanding)';
    lines.push(`Trade: ${c24.length}x${prevBit} · Win ${s24.wins}x / Lose ${c24.length - s24.wins}x · WR ${fmtPct(s24.winRate, 0)}`);
    lines.push(`PnL: ${fmtSigned(s24.pnlSol)} · Expectancy: ${fmtSigned(s24.expectancyPct, 2, '% / trade')} · Hold rata-rata ${avgHoldSec ?? '-'} dtk`);
    const exitBit = Object.entries(exits).map(([k, v]) => `${k} ${v}x`).join(', ');
    lines.push(`Exit: ${exitBit || '-'}`);
    if (runners.length) lines.push(`Runner: ${runners.length}x, rata-rata ${fmtSigned(runnerAvg, 2, '%')}`);
    for (const g of groupBy(c24, (t) => t.venue || '-')) {
      lines.push(`- ${g.key}: ${g.n}x (WR ${fmtPct(g.winRate, 0)}, ${fmtSigned(g.pnlSol)})`);
    }
    const tiers = groupBy(c24, (t) => t.tier || '-');
    if (tiers.length > 1) {
      lines.push(`- Tier: ${tiers.map((g) => `${g.key} ${g.n}x (WR ${fmtPct(g.winRate, 0)}, ${fmtSigned(g.pnlSol)})`).join(' · ')}`);
    }
    const byNo = groupBy(c24, (t) => `#${t.entryNo || 1}`);
    if (byNo.length > 1) {
      lines.push(`- Entry#: ${byNo.map((g) => `${g.key} ${g.n}x (WR ${fmtPct(g.winRate, 0)})`).join(' · ')}`);
    }
  } else {
    lines.push('Trade 24 jam terakhir: 0x — tidak ada trade tertutup.');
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
  if (!c24.length) {
    tips.push('- Belum ada trade 24 jam terakhir — market sepi, trigger 5 mnt ≥' + trig + '% terlalu ketat, atau watchlist kecil. Pantau 1–2 hari lagi sebelum mengubah apa pun.');
  } else {
    if (c24.length < 5) tips.push(`- Sampel masih kecil (n=${c24.length}) — saran di bawah belum signifikan, jangan ubah parameter hanya dari data ini.`);
    if (s24.winRate != null && s24.winRate < 45 && c24.length >= 10) {
      tips.push(`- Win rate ${fmtPct(s24.winRate, 0)} di bawah 50% (n=${c24.length}). Pertimbangkan menaikkan ambang trigger 5 mnt dari ${trig}% ke ${trig + 5}% supaya hanya momentum terkuat yang masuk — uji dulu, jangan langsung live.`);
    }
    if (s24.winRate != null && s24.winRate >= 55 && c24.length >= 10) {
      tips.push(`- Win rate ${fmtPct(s24.winRate, 0)} bagus (n=${c24.length}) — tidak ada perubahan mendesak, pertahankan parameter.`);
    }
    const losses = c24.length - s24.wins;
    const tsLosses = c24.filter((t) => (t.pnlSol || 0) < 0 && t.reason === 'time_stop').length;
    if (losses >= 5 && tsLosses / losses >= 0.6) {
      tips.push(`- ${Math.round((100 * tsLosses) / losses)}% kekalahan lewat time-stop 60 dtk — posisi sering belum sempat bergerak sebelum ditutup. Bila market sedang lambat, pertimbangkan menguji time-stop lebih panjang atau ambang runner lebih longgar.`);
    }
    if (runners.length) {
      if (runnerAvg != null && runnerAvg >= 0) tips.push(`- Runner extension menguntungkan (rata-rata ${fmtSigned(runnerAvg, 2, '%')} dari ${runners.length}x) — pertahankan.`);
      else tips.push(`- Runner extension merugikan (rata-rata ${fmtSigned(runnerAvg, 2, '%')} dari ${runners.length}x) — pertimbangkan menaikkan ambang runner dari +${runnerMin}% atau mempersingkat 600 dtk.`);
    }
    const tiers = groupBy(c24, (t) => t.tier || '-');
    const large = tiers.find((g) => g.key === 'large');
    const std = tiers.find((g) => g.key === 'standard');
    if (large && std && large.n >= 3 && std.n >= 3 && large.expectancyPct != null && std.expectancyPct != null) {
      if (large.expectancyPct < std.expectancyPct - 2) {
        tips.push(`- Tier besar (0,2 SOL) kalah dari tier standar (expectancy ${fmtSigned(large.expectancyPct, 2, '%')} vs ${fmtSigned(std.expectancyPct, 2, '%')}) — ukuran besar masuk di momentum yang sudah terlalu panas; pertimbangkan menaikkan ambang 1 jam untuk tier besar.`);
      } else if (large.expectancyPct > std.expectancyPct + 2) {
        tips.push(`- Tier besar unggul dari tier standar — sizing 2x di momentum kuat bekerja sesuai observasi wallet.`);
      }
    }
    const byNo = groupBy(c24, (t) => `#${t.entryNo || 1}`);
    const first = byNo.find((g) => g.key === '#1');
    const later = byNo.filter((g) => g.key !== '#1');
    if (first && later.length && first.n >= 3 && later.reduce((s, g) => s + g.n, 0) >= 3) {
      const laterWr = (later.reduce((s, g) => s + g.wins, 0) / later.reduce((s, g) => s + g.n, 0)) * 100;
      if (laterWr > (first.winRate || 0) + 15) {
        tips.push(`- Re-entry (#2/#3) lebih bagus dari entry pertama (WR ${fmtPct(laterWr, 0)} vs ${fmtPct(first.winRate, 0)}) — sesuai observasi wallet; biarkan re-entry tetap aktif.`);
      }
    }
  }
  if (feedErrors24 > 0) {
    tips.push(`- Feed error ${feedErrors24}x dalam 24 jam — bila berlanjut, periksa CoinGecko Demo key / limit (cek baris '[nixon] data feed' di log).`);
  }
  if (skips['modal-terbuka-penuh'] >= 3) {
    tips.push(`- Sering ditolak karena modal terbuka penuh (${skips['modal-terbuka-penuh']}x) — batas max posisi/modal mengikat; entry terlewat saat 3 posisi sedang terbuka.`);
  }
  if (skips['re-entry-maks-9x'] >= 3 || skips['re-entry-maks'] >= 3) {
    tips.push(`- Sering mentok batas re-entry (${skips['re-entry-maks-9x'] || skips['re-entry-maks']}x) — pertimbangkan menaikkan batas re-entry per mint bila re-entry terbukti bagus.`);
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

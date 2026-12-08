// Menu interaktif Telegram nixon: /start, /menu, cek CA, status, posisi paper.
// Keamanan: hanya chat ID terdaftar (.env TELEGRAM_CHAT_ID) yang dilayani;
// chat lain diabaikan total. Polling getUpdates satu proses, offset persisten
// agar restart tidak memproses ulang update lama.
import fs from 'node:fs';
import path from 'node:path';
import { fmtUsd, scoreBar, socialsOf, wibTime, passesFilter } from './screen.js';

const CA_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Deteksi CA: teks persis CA, perintah /cek <CA>, atau CA di dalam kalimat.
export function extractCA(text) {
  if (!text) return null;
  const t = String(text).trim();
  const cmd = t.match(/^\/cek(?:@\w+)?\s+(\S+)$/i);
  if (cmd) return CA_RE.test(cmd[1]) ? cmd[1] : null;
  if (CA_RE.test(t)) return t;
  const found = t.split(/\s+/).find((w) => CA_RE.test(w));
  return found || null;
}

export function isAuthorized(chatId, allowedChatId) {
  return allowedChatId != null && String(chatId) === String(allowedChatId);
}

// Routing murni satu update Telegram -> aksi. Chat tak terdaftar = ignore.
export function routeUpdate(update, allowedChatId) {
  const cb = update?.callback_query;
  if (cb) {
    if (!isAuthorized(cb.message?.chat?.id, allowedChatId)) return { type: 'ignore' };
    const map = { 'menu:cek': 'ask_ca', 'menu:status': 'status', 'menu:posisi': 'positions', 'menu:bantuan': 'help', 'menu:utama': 'menu' };
    return { type: map[cb.data] || 'unknown', callbackId: cb.id };
  }
  const msg = update?.message;
  if (!msg || !isAuthorized(msg.chat?.id, allowedChatId)) return { type: 'ignore' };
  const text = (msg.text || '').trim();
  if (/^\/(start|menu)(@\w+)?$/i.test(text)) return { type: 'menu' };
  if (/^\/(status)(@\w+)?$/i.test(text)) return { type: 'status' };
  if (/^\/(posisi|paper)(@\w+)?$/i.test(text)) return { type: 'positions' };
  if (/^\/(bantuan|help)(@\w+)?$/i.test(text)) return { type: 'help' };
  if (/^\/cek(@\w+)?$/i.test(text)) return { type: 'ask_ca' };
  const ca = extractCA(text);
  if (ca) return { type: 'check_ca', ca };
  if (/^\/cek/i.test(text)) return { type: 'bad_ca' };
  return { type: 'unknown' };
}

export const MAIN_KEYBOARD = {
  inline_keyboard: [
    [{ text: '🔎 Cek CA', callback_data: 'menu:cek' }, { text: '📊 Status bot', callback_data: 'menu:status' }],
    [{ text: '📈 Posisi paper', callback_data: 'menu:posisi' }, { text: '❓ Bantuan', callback_data: 'menu:bantuan' }],
  ],
};
const BACK_KEYBOARD = { inline_keyboard: [[{ text: '⬅️ Menu utama', callback_data: 'menu:utama' }]] };

export function menuText() {
  return [
    '🤖 <b>nixon-screen</b>',
    '<i>Screening dip token migrasi · skor 1–10 · paper trading</i>',
    '',
    'Selamat datang. Bot ini menyaring kandidat token migrasi tiap 10 menit dan bisa menganalisis contract address (CA) apa pun dengan pipeline yang sama: filter ebook, checklist, RugCheck, cluster holder, dan cek rug 30 detik.',
    '',
    'Pilih menu di bawah, atau langsung kirim CA token yang mau dicek.',
  ].join('\n');
}

export function helpText() {
  return [
    '❓ <b>Bantuan nixon-screen</b>',
    '',
    '🔎 <b>Cek CA</b> — kirim contract address token Solana, atau perintah <code>/cek &lt;CA&gt;</code>. Bot membalas skor pantau 1–10, verdict, checklist ringkas, dan red flag cek rug 30 detik.',
    '📊 <b>Status bot</b> — screening terakhir, jumlah token dicek, kandidat, dan ekuitas paper.',
    '📈 <b>Posisi paper</b> — posisi paper terbuka beserta PnL berjalannya.',
    '',
    '<b>Verdict:</b> ✅ layak pantau · ⛔ SKIP (≥2 red flag) · ⚠️ di luar filter ebook.',
    'Skor dari item otomatis/proxy saja; item ⚠️ wajib cek manual. Bukan sinyal beli.',
  ].join('\n');
}

export function statusText(s) {
  const lines = [
    '📊 <b>Status bot nixon</b>',
    '',
    `Status: <b>${escHtml(s.status || 'online')}</b>`,
    `Screening terakhir: ${s.lastRunAt ? escHtml(wibTime(new Date(s.lastRunAt))) : 'belum jalan'}`,
    `Token dicek siklus terakhir: <b>${s.lastChecked ?? 0}</b>`,
    `Kandidat baru terkirim: <b>${s.lastNew ?? 0}</b>`,
    `Kandidat tersimpan: <b>${s.candidates?.length ?? 0}</b>`,
  ];
  if (s.paper?.enabled) {
    lines.push('', '📈 <b>Paper trading</b>',
      `Ekuitas: <b>${s.paper.equitySol != null ? s.paper.equitySol.toFixed(4) : '?'} SOL</b> · kas ${s.paper.cashSol != null ? s.paper.cashSol.toFixed(4) : '?'} SOL`,
      `Posisi terbuka: <b>${s.paper.positions?.length ?? 0}</b> · tutup ${s.paper.stats?.closed ?? 0}` +
      (s.paper.stats?.winRatePct != null ? ` · win rate ${s.paper.stats.winRatePct.toFixed(0)}%` : '') +
      (s.paper.stats?.expectancyPct != null ? ` · expectancy ${s.paper.stats.expectancyPct >= 0 ? '+' : ''}${s.paper.stats.expectancyPct.toFixed(2)}%/trade` : ''));
  }
  if (s.akashi?.enabled) {
    lines.push('', '⚔️ <b>Akashi Zone (play terpisah)</b>',
      `Ekuitas: <b>${s.akashi.equitySol != null ? s.akashi.equitySol.toFixed(4) : '?'} SOL</b> · kas ${s.akashi.cashSol != null ? s.akashi.cashSol.toFixed(4) : '?'} SOL`,
      `Posisi terbuka: <b>${s.akashi.positions?.length ?? 0}</b> · tutup ${s.akashi.stats?.closed ?? 0}` +
      (s.akashi.stats?.winRatePct != null ? ` · win rate ${s.akashi.stats.winRatePct.toFixed(0)}%` : '') +
      (s.akashi.stats?.expectancyPct != null ? ` · expectancy ${s.akashi.stats.expectancyPct >= 0 ? '+' : ''}${s.akashi.stats.expectancyPct.toFixed(2)}%/trade` : ''),
      `Setup siklus terakhir: <b>${s.akashi.lastSetups ?? 0}</b> dari ${s.akashi.lastChecked ?? 0} token dicek candle`);
  }
  return lines.join('\n');
}

export function positionsText(paper) {
  if (!paper?.enabled) return '📈 <b>Posisi paper</b>\n\nPaper trading nonaktif.';
  const lines = ['📈 <b>Posisi paper terbuka</b>', '',
    `Ekuitas <b>${paper.equitySol != null ? paper.equitySol.toFixed(4) : '?'} SOL</b> · kas ${paper.cashSol != null ? paper.cashSol.toFixed(4) : '?'} SOL`, ''];
  if (!paper.positions?.length) { lines.push('Tidak ada posisi terbuka. Kandidat skor cukup berikutnya akan dibuka otomatis.'); return lines.join('\n'); }
  for (const p of paper.positions) {
    const pnl = p.lastPrice && p.entryPrice ? (p.lastPrice / p.entryPrice - 1) * 100 : null;
    lines.push(`${pnl != null && pnl < 0 ? '🔴' : '🟢'} <b>${escHtml(p.name)} (${escHtml(p.symbol)})</b>${p.tp1Done ? ' · RUNNER' : ''}`,
      `Entry MC ${fmtUsd(p.entryMcUsd)} → kini ${fmtUsd(p.lastMcUsd)} · skor ${p.score}/10`,
      `Size ${p.sizeSol} SOL · sisa ${Math.round((p.remainingFraction ?? 1) * 100)}% · PnL berjalan <b>${pnl == null ? '?' : (pnl >= 0 ? '+' : '') + pnl.toFixed(1) + '%'}</b>`,
      `<code>${escHtml(p.mint)}</code>`, '');
  }
  return lines.join('\n').trim();
}

// Bagian filter ebook yang gagal (untuk verdict di luar filter).
export function filterFails(t, cfg) {
  const fails = [];
  if (t.venue !== 'pumpswap') fails.push(`venue ${t.venue || '?'} (bukan PumpSwap/migrasi)`);
  if (!(t.mcUsd >= cfg.mc_min_usd && t.mcUsd <= cfg.mc_max_usd)) fails.push(`MC ${fmtUsd(t.mcUsd)} di luar $${cfg.mc_min_usd / 1000}K–$${cfg.mc_max_usd / 1000}K`);
  if (t.ageDays == null || t.ageDays < cfg.age_min_days || t.ageDays > cfg.age_max_days) fails.push(`umur ${t.ageDays != null ? t.ageDays.toFixed(1) + ' hari' : '?'} di luar ${cfg.age_min_days}–${cfg.age_max_days} hari`);
  if (!(t.volumeH24Usd >= cfg.min_volume_h24_usd)) fails.push(`volume 24j ${fmtUsd(t.volumeH24Usd)} di bawah ${fmtUsd(cfg.min_volume_h24_usd)}`);
  const s = socialsOf(t);
  if (!s.x && !s.telegram && !s.website) fails.push('tidak ada sosial');
  return fails;
}

export function verdictOf(c, cfg) {
  if (c.rug30?.skip) return { icon: '⛔', label: 'SKIP — cek rug', note: `${c.rug30.count} red flag terkonfirmasi. Aturan: 2 flag = skip, tanpa debat.` };
  const fails = filterFails(c.token, cfg);
  if (fails.length) return { icon: '⚠️', label: 'Di luar filter ebook', note: fails.join(' · ') };
  if (c.score >= cfg.min_score) return { icon: '✅', label: 'Layak pantau', note: 'Lolos filter ebook dan skor memenuhi ambang. Tetap cek item ⚠️ manual sebelum entry.' };
  return { icon: '🟡', label: 'Belum layak pantau', note: `Lolos filter, tapi skor di bawah ambang ${cfg.min_score}/10.` };
}

const scoreBadge = (score) => (score >= 7 ? '🟢' : score >= 5 ? '🟡' : '🔴');

// Laporan cek CA rapi (HTML Telegram). candidate sama bentuknya dengan
// kandidat screening: { token, onchain, rug, cluster, rug30, checklist, score }.
export function formatCaReport(c, cfg) {
  const t = c.token;
  const s = socialsOf(t);
  const oc = c.onchain || {};
  const v = verdictOf(c, cfg);
  const pass = c.checklist.filter((i) => i.status === 'lolos');
  const fail = c.checklist.filter((i) => i.status === 'gagal' && !i.label.startsWith('🚩'));
  const unknown = c.checklist.filter((i) => i.status === 'belum' && !i.label.startsWith('🚩'));
  const lines = [
    '🔎 <b>Hasil cek CA — nixon-screen</b>',
    '',
    `<b>${escHtml(t.name)} (${escHtml(t.symbol)})</b>`,
    `${scoreBadge(c.score)} Skor pantau: <b>${c.score}/10</b>  <code>${scoreBar(c.score)}</code>`,
    `${v.icon} Verdict: <b>${escHtml(v.label)}</b>`,
    `<i>${escHtml(v.note)}</i>`,
    '',
    `💰 MC <b>${fmtUsd(t.mcUsd)}</b> · umur pair ${t.ageDays != null ? t.ageDays.toFixed(1) + ' hari' : '?'} · venue ${escHtml(t.venue || '?')}`,
    `📊 Volume 24j ${fmtUsd(t.volumeH24Usd)} · tx 24j ${t.txnsH24?.buys ?? '?'} beli / ${t.txnsH24?.sells ?? '?'} jual`,
    `👥 Holder ${c.rug?.totalHolders ?? '?'} · Top10 ${oc.top10Pct != null ? oc.top10Pct.toFixed(1) + '%' + (oc.lpSeparated ? ' (LP terpisah)' : ' (LP belum terpisah)') : 'belum terverifikasi'}`,
    `🔐 Mint ${oc.mintRevoked == null ? '?' : oc.mintRevoked ? 'revoked' : 'AKTIF'} · freeze ${oc.freezeRevoked == null ? '?' : oc.freezeRevoked ? 'revoked' : 'AKTIF'}` +
      (c.rug ? ` · RugCheck ${c.rug.scoreNormalised ?? '?'}/100 · LP locked ${c.rug.lpLockedPct != null ? c.rug.lpLockedPct.toFixed(0) + '%' : '?'}` : ''),
    `🎯 Level pantau ebook: $20K / $10K / $6K (MC sekarang ${fmtUsd(t.mcUsd)})`,
  ];
  if (c.rug30) {
    lines.push('', `🚩 <b>Cek rug 30 detik: ${c.rug30.count} red flag</b>`);
    for (const f of c.rug30.flags) lines.push(`${f.status === 'flag' ? '🚩' : f.status === 'ok' ? '✅' : '⚠️'} ${escHtml(f.label)} — ${escHtml(f.detail)}`);
  }
  lines.push('', `📋 <b>Checklist ebook</b> — ✅ ${pass.length} lolos · ❌ ${fail.length} gagal · ⚠️ ${unknown.length} cek manual`);
  for (const i of fail) lines.push(`❌ ${escHtml(i.label)} — ${escHtml(i.detail)}`);
  for (const i of unknown.slice(0, 6)) lines.push(`⚠️ ${escHtml(i.label)}`);
  if (unknown.length > 6) lines.push(`⚠️ …dan ${unknown.length - 6} item manual lainnya`);
  const links = [
    `<a href="https://dexscreener.com/solana/${escHtml(t.pairAddress || t.mint)}">DexScreener</a>`,
    `<a href="https://rugcheck.xyz/tokens/${escHtml(t.mint)}">RugCheck</a>`,
    s.x && `<a href="${escHtml(s.x)}">X</a>`,
    s.telegram && `<a href="${escHtml(s.telegram)}">Telegram</a>`,
    s.website && `<a href="${escHtml(s.website)}">Website</a>`,
  ].filter(Boolean);
  lines.push('', `🔗 ${links.join(' · ')}`, `<code>${escHtml(t.mint)}</code>`, escHtml(wibTime()),
    '<i>Skor dari item otomatis/proxy saja; item ⚠️ wajib cek manual sebelum entry. Bukan sinyal beli.</i>');
  return lines.join('\n');
}

// Bot polling. handlers: { checkCA(ca)->candidate, getStatus()->state, getPaper()->paper, cfg }
export function startTelegramBot({ token, chatId, offsetFile, handlers, log = console.log }) {
  if (!token || !chatId) { log('[nixon] telegram menu nonaktif: TELEGRAM_BOT_TOKEN/CHAT_ID belum diisi'); return null; }
  let offset = 0;
  try { offset = JSON.parse(fs.readFileSync(offsetFile, 'utf8')).offset || 0; } catch { /* mulai 0 */ }
  const saveOffset = () => {
    try { fs.mkdirSync(path.dirname(offsetFile), { recursive: true }); fs.writeFileSync(offsetFile, JSON.stringify({ offset })); } catch { /* abaikan */ }
  };
  async function api(method, body) {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(40000),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok === false) throw new Error(`telegram ${method} ${r.status}${d.description ? ': ' + d.description : ''}`);
    return d.result;
  }
  const send = (text, keyboard = BACK_KEYBOARD) => api('sendMessage', {
    chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: keyboard,
  }).catch((e) => log(`[nixon] telegram kirim gagal: ${e.message}`));

  async function handle(update) {
    const action = routeUpdate(update, chatId);
    if (action.callbackId) await api('answerCallbackQuery', { callback_query_id: action.callbackId }).catch(() => {});
    switch (action.type) {
      case 'ignore': return;
      case 'menu': return send(menuText(), MAIN_KEYBOARD);
      case 'help': return send(helpText());
      case 'status': return send(statusText(handlers.getStatus()));
      case 'positions': return send(positionsText(handlers.getPaper()));
      case 'ask_ca': return send('🔎 <b>Cek CA</b>\n\nKirim contract address token Solana yang mau dianalisis.\nContoh: <code>/cek 7xKz...pump</code>\n\nAnalisis memakai pipeline screening yang sama dan butuh beberapa detik.');
      case 'bad_ca': return send('⚠️ Format CA tidak valid. CA Solana adalah 32–44 karakter base58.\nContoh: <code>/cek 7xKz...pump</code>');
      case 'check_ca': {
        await api('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
        await send(`⏳ Menganalisis <code>${escHtml(action.ca)}</code> …`, { inline_keyboard: [] });
        try {
          const candidate = await handlers.checkCA(action.ca);
          if (!candidate) return send('❌ Token tidak ditemukan di DexScreener. Periksa lagi CA-nya — pastikan alamat mint token Solana, bukan alamat pair/wallet.');
          return send(formatCaReport(candidate, handlers.cfg));
        } catch (e) {
          log(`[nixon] cek CA gagal: ${e.message}`);
          return send('⚠️ Analisis gagal karena sumber data (DexScreener/RugCheck/RPC) sedang bermasalah. Coba lagi beberapa menit lagi.');
        }
      }
      default: return send('Saya belum paham perintah itu. Kirim CA token untuk dianalisis, atau pilih menu di bawah.', MAIN_KEYBOARD);
    }
  }

  let stopped = false;
  (async () => {
    log('[nixon] telegram menu aktif (polling getUpdates)');
    while (!stopped) {
      try {
        const updates = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] });
        for (const u of updates || []) {
          offset = u.update_id + 1;
          saveOffset(); // simpan dulu: restart tidak memproses ulang
          await handle(u).catch((e) => log(`[nixon] telegram handle gagal: ${e.message}`));
        }
      } catch (e) {
        // 409 = polling ganda (proses lain memakai token sama): tunggu lebih lama.
        const wait = /409/.test(e.message) ? 30000 : 5000;
        log(`[nixon] telegram polling gagal: ${e.message} (coba lagi ${wait / 1000} dtk)`);
        await sleep(wait);
      }
    }
  })();
  return { stop: () => { stopped = true; } };
}

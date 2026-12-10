// Menu Telegram nixon-pullback: cek CA (keadaan episode pullback), status,
// posisi paper. Hanya chat ID terdaftar (.env) yang dilayani.
import fs from 'node:fs';
import path from 'node:path';
const CA_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const escHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const fmtUsd = (n) => (n == null || !isFinite(n) ? '?' : n >= 1000 ? '$' + (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K' : '$' + Math.round(n));
export function wibTime(d = new Date()) {
  return new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(d) + ' WIB';
}
export function extractCA(text) {
  if (!text) return null;
  const t = String(text).trim();
  const cmd = t.match(/^\/cek(?:@\w+)?\s+(\S+)$/i);
  if (cmd) return CA_RE.test(cmd[1]) ? cmd[1] : null;
  if (CA_RE.test(t)) return t;
  return t.split(/\s+/).find((w) => CA_RE.test(w)) || null;
}
export function isAuthorized(chatId, allowed) { return allowed != null && String(chatId) === String(allowed); }
// Sebab jaringan di balik "fetch failed" generik undici (ECONNRESET dll).
export function describeError(e) {
  const cause = e?.cause;
  const detail = cause?.code || cause?.message;
  return detail && !String(e.message).includes(detail) ? `${e.message} (${detail})` : e.message;
}
// Backoff polling: 409 (instance lain) 30 dtk, 429 ikut retry_after,
// sisanya eksponensial 5->10->20->40->60 dtk menurut kegagalan beruntun.
export function pollingBackoffMs(failures, e) {
  if (e?.status === 409 || /409/.test(e?.message || '')) return 30000;
  if (e?.retryAfterSec) return Math.min(120, e.retryAfterSec) * 1000;
  return Math.min(60000, 5000 * 2 ** Math.max(0, failures - 1));
}
export function routeUpdate(update, allowed) {
  const cb = update?.callback_query;
  if (cb) {
    if (!isAuthorized(cb.message?.chat?.id, allowed)) return { type: 'ignore' };
    const map = { 'menu:cek': 'ask_ca', 'menu:status': 'status', 'menu:posisi': 'positions', 'menu:bantuan': 'help', 'menu:utama': 'menu' };
    return { type: map[cb.data] || 'unknown', callbackId: cb.id };
  }
  const msg = update?.message;
  if (!msg || !isAuthorized(msg.chat?.id, allowed)) return { type: 'ignore' };
  const text = (msg.text || '').trim();
  if (/^\/(start|menu)(@\w+)?$/i.test(text)) return { type: 'menu' };
  if (/^\/status(@\w+)?$/i.test(text)) return { type: 'status' };
  if (/^\/(posisi|paper)(@\w+)?$/i.test(text)) return { type: 'positions' };
  if (/^\/(bantuan|help)(@\w+)?$/i.test(text)) return { type: 'help' };
  if (/^\/cek(@\w+)?$/i.test(text)) return { type: 'ask_ca' };
  const ca = extractCA(text);
  if (ca) return { type: 'check_ca', ca };
  if (/^\/cek/i.test(text)) return { type: 'bad_ca' };
  return { type: 'unknown' };
}
export const MAIN_KEYBOARD = { inline_keyboard: [
  [{ text: '🔎 Cek CA', callback_data: 'menu:cek' }, { text: '📊 Status bot', callback_data: 'menu:status' }],
  [{ text: '📈 Posisi paper', callback_data: 'menu:posisi' }, { text: '❓ Bantuan', callback_data: 'menu:bantuan' }],
] };
const BACK = { inline_keyboard: [[{ text: '⬅️ Menu utama', callback_data: 'menu:utama' }]] };
export function menuText() {
  return ['🤖 <b>nixon-pullback</b>', '<i>Pullback pasca-migrasi · paper-forward</i>', '',
    'Bot memantau token migrasi PumpSwap segar. Sinyal: close candle 5m di zona pullback −40 s.d. −60% dari ATH episode pertama (dibekukan saat pullback ≥25%) dengan rasio volume hijau/merah sejak pullback &gt;0,8. Paper TP +40%, SL −25%, time-stop 12 jam.',
    '', 'Pilih menu, atau kirim CA untuk cek keadaan episode token.'].join('\n');
}
export function helpText() {
  return ['❓ <b>Bantuan nixon-pullback</b>', '',
    '🔎 <b>Cek CA</b> — keadaan episode: ATH beku, kedalaman pullback, rasio up/down-volume, fase sinyal.',
    '📊 <b>Status bot</b> — siklus terakhir, token dipantau, ekuitas paper.',
    '📈 <b>Posisi paper</b> — posisi terbuka + PnL berjalan.', '',
    '<i>Paper trading saja, bukan sinyal beli.</i>'].join('\n');
}
export function cooldownStatusLines(cd) {
  if (!cd) return [];
  const cs = cd.stats || {};
  return ['', '🧊 <b>Paper cooldown (play ke-2, terpisah)</b>',
    `Ekuitas: <b>${cd.equitySol != null ? cd.equitySol.toFixed(4) : '?'} SOL</b> · kas ${cd.cashSol != null ? cd.cashSol.toFixed(4) : '?'} SOL`,
    `Posisi terbuka: <b>${cd.positions?.length ?? 0}</b> · tutup ${cs.closed ?? 0}` +
      (cs.winRatePct != null ? ` · WR ${cs.winRatePct.toFixed(0)}%` : '') +
      (cs.expectancyPct != null ? ` · expectancy ${cs.expectancyPct >= 0 ? '+' : ''}${cs.expectancyPct.toFixed(2)}%/trade` : ''),
    `Dipantau: <b>${cd.watched ?? 0}</b> token cooldown` +
      (cd.lastScan ? ` · scan terakhir dicek ${cd.lastScan.checked ?? 0}, sinyal ${cd.lastScan.signals ?? 0}` : ' · belum scan')];
}
export function statusText(s) {
  const p = s.paper || {};
  return ['📊 <b>Status nixon-pullback</b>', '',
    `Status: <b>${escHtml(s.status || 'online')}</b>`,
    `Siklus terakhir: ${s.lastRunAt ? escHtml(wibTime(new Date(s.lastRunAt))) : 'belum jalan'}`,
    `Token dipantau: <b>${s.watched ?? 0}</b> · dicek candle siklus ini: <b>${s.lastChecked ?? 0}</b> · waiting: <b>${s.lastWaiting ?? 0}</b> · sinyal: <b>${s.lastSignals ?? 0}</b>`,
    '', '📈 <b>Paper pullback</b>',
    `Ekuitas: <b>${p.equitySol != null ? p.equitySol.toFixed(4) : '?'} SOL</b> · kas ${p.cashSol != null ? p.cashSol.toFixed(4) : '?'} SOL`,
    `Posisi terbuka: <b>${p.positions?.length ?? 0}</b> · tutup ${p.stats?.closed ?? 0}` +
      (p.stats?.winRatePct != null ? ` · WR ${p.stats.winRatePct.toFixed(0)}%` : '') +
      (p.stats?.expectancyPct != null ? ` · expectancy ${p.stats.expectancyPct >= 0 ? '+' : ''}${p.stats.expectancyPct.toFixed(2)}%/trade` : ''),
    ...cooldownStatusLines(s.cooldown),
  ].join('\n');
}
export function cooldownPositionsLines(cd) {
  if (!cd) return [];
  const lines = ['', '🧊 <b>Posisi paper cooldown</b>',
    `Ekuitas <b>${cd.equitySol != null ? cd.equitySol.toFixed(4) : '?'} SOL</b> · kas ${cd.cashSol != null ? cd.cashSol.toFixed(4) : '?'} SOL`, ''];
  if (!cd.positions?.length) { lines.push('Tidak ada posisi cooldown terbuka.'); return lines; }
  for (const p of cd.positions) {
    const pnl = p.lastPrice && p.entryPrice ? (p.lastPrice / p.entryPrice - 1) * 100 : null;
    lines.push(`${pnl != null && pnl < 0 ? '🔴' : '🟢'} <b>${escHtml(p.name)} (${escHtml(p.symbol)})</b>`,
      `Entry MC ${fmtUsd(p.entryMcUsd)} → kini ${fmtUsd(p.lastMcUsd)} · size ${p.sizeSol} SOL · PnL <b>${pnl == null ? '?' : (pnl >= 0 ? '+' : '') + pnl.toFixed(1) + '%'}</b>`,
      `Cooldown -${p.signal?.depthPct?.toFixed(0) ?? '?'}% ATH · range ${p.signal?.rangePct?.toFixed(0) ?? '?'}% · TP ${fmtUsd(p.triggers?.tpMcUsd)} · SL ${fmtUsd(p.triggers?.slMcUsd)}`,
      `<code>${escHtml(p.mint)}</code>`, '');
  }
  return lines;
}
export function positionsText(paper, cooldown = null) {
  const lines = ['📈 <b>Posisi paper pullback</b>', '',
    `Ekuitas <b>${paper?.equitySol != null ? paper.equitySol.toFixed(4) : '?'} SOL</b> · kas ${paper?.cashSol != null ? paper.cashSol.toFixed(4) : '?'} SOL`, ''];
  if (!paper?.positions?.length) { lines.push('Tidak ada posisi terbuka. Sinyal berikutnya dibuka otomatis.'); lines.push(...cooldownPositionsLines(cooldown)); return lines.join('\n').trim(); }
  for (const p of paper.positions) {
    const pnl = p.lastPrice && p.entryPrice ? (p.lastPrice / p.entryPrice - 1) * 100 : null;
    lines.push(`${pnl != null && pnl < 0 ? '🔴' : '🟢'} <b>${escHtml(p.name)} (${escHtml(p.symbol)})</b>`,
      `Entry MC ${fmtUsd(p.entryMcUsd)} → kini ${fmtUsd(p.lastMcUsd)} · size ${p.sizeSol} SOL · PnL <b>${pnl == null ? '?' : (pnl >= 0 ? '+' : '') + pnl.toFixed(1) + '%'}</b>`,
      `Zona -${p.signal?.depthPct?.toFixed(0) ?? '?'}% ATH · rasio ${p.signal?.ratioInfinite ? '∞' : p.signal?.ratio?.toFixed(2) ?? '?'}${p.signal?.ratioGtRecord ? ' (>1,2)' : ''} · TP ${fmtUsd(p.triggers?.tpMcUsd)} · SL ${fmtUsd(p.triggers?.slMcUsd)}`,
      `<code>${escHtml(p.mint)}</code>`, '');
  }
  lines.push(...cooldownPositionsLines(cooldown));
  return lines.join('\n').trim();
}
const PHASE_LABEL = {
  tracking: '⏳ ATH belum dibekukan (pullback <25%)',
  waiting: '👀 ATH beku, menunggu close di zona −40/60% + rasio >0,8',
  signal: '🟢 SINYAL pada candle 5m terakhir',
  passed: '⚪ Sinyal pernah muncul di candle lampau (tidak dikejar)',
  invalid: '⛔ Episode batal (lewat ATH / tembus −80%)',
};
export function formatCaReport(r) {
  const t = r.token, e = r.episode || {};
  const lines = ['🔎 <b>Cek CA — nixon-pullback</b>', '',
    `<b>${escHtml(t.name)} (${escHtml(t.symbol)})</b>`,
    PHASE_LABEL[e.phase] || escHtml(e.phase || '?'), '',
    `💰 MC <b>${fmtUsd(t.mcUsd)}</b> · umur pair ${t.ageDays != null ? (t.ageDays * 24).toFixed(1) + ' jam' : '?'} · venue ${escHtml(t.venue || '?')}`,
    `📊 Volume 24j ${fmtUsd(t.volumeH24Usd)}`];
  if (e.depthPct != null) lines.push(`📉 Kedalaman dari ATH beku: <b>-${e.depthPct.toFixed(1)}%</b> (zona sinyal −40 s.d. −60%)`);
  if (e.ratio != null || e.ratioInfinite) lines.push(`⚖️ Rasio up/down-volume sejak pullback: <b>${e.ratioInfinite ? '∞' : e.ratio.toFixed(2)}</b> (syarat >0,8${e.ratioGtRecord ? ', juga >1,2' : ''})`);
  lines.push('', `🔗 <a href="https://dexscreener.com/solana/${escHtml(t.pairAddress || t.mint)}">DexScreener</a>`,
    `<code>${escHtml(t.mint)}</code>`, escHtml(wibTime()),
    '<i>Keadaan episode saja, bukan sinyal beli.</i>');
  return lines.join('\n');
}
export function startTelegramBot({ token, chatId, offsetFile, handlers, log = console.log }) {
  if (!token || !chatId) { log('[nixon-pullback] telegram menu nonaktif: token/chat belum diisi'); return null; }
  let offset = 0;
  try { offset = JSON.parse(fs.readFileSync(offsetFile, 'utf8')).offset || 0; } catch {}
  const saveOffset = () => { try { fs.mkdirSync(path.dirname(offsetFile), { recursive: true }); fs.writeFileSync(offsetFile, JSON.stringify({ offset })); } catch {} };
  async function api(method, body) {
    let r;
    try {
      r = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(40000) });
    } catch (e) { e.message = `telegram ${method}: ${describeError(e)}`; throw e; }
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok === false) {
      const err = new Error(`telegram ${method} ${r.status}${d.description ? ': ' + d.description : ''}`);
      err.status = r.status;
      err.retryAfterSec = d.parameters?.retry_after || null;
      throw err;
    }
    return d.result;
  }
  const send = (text, keyboard = BACK) => api('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: keyboard })
    .catch((e) => log(`[nixon-pullback] telegram kirim gagal: ${e.message}`));
  async function handle(update) {
    const action = routeUpdate(update, chatId);
    if (action.callbackId) await api('answerCallbackQuery', { callback_query_id: action.callbackId }).catch(() => {});
    switch (action.type) {
      case 'ignore': return;
      case 'menu': return send(menuText(), MAIN_KEYBOARD);
      case 'help': return send(helpText());
      case 'status': return send(statusText(handlers.getStatus()));
      case 'positions': return send(positionsText(handlers.getPaper(), handlers.getStatus()?.cooldown));
      case 'ask_ca': return send('🔎 <b>Cek CA</b>\n\nKirim contract address token Solana.\nContoh: <code>/cek 7xKz...pump</code>');
      case 'bad_ca': return send('⚠️ Format CA tidak valid (32–44 karakter base58).');
      case 'check_ca': {
        await api('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
        try {
          const r = await handlers.checkCA(action.ca);
          if (!r) return send('❌ Token tidak ditemukan di DexScreener.');
          return send(formatCaReport(r));
        } catch (e) { log(`[nixon-pullback] cek CA gagal: ${e.message}`); return send('⚠️ Cek gagal, sumber data bermasalah. Coba lagi nanti.'); }
      }
      default: return send('Kirim CA token untuk dicek, atau pilih menu.', MAIN_KEYBOARD);
    }
  }
  let stopped = false;
  (async () => {
    log('[nixon-pullback] telegram menu aktif');
    let failures = 0;
    while (!stopped) {
      try {
        const updates = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] });
        if (failures) log(`[nixon-pullback] polling pulih sesudah ${failures} kegagalan`);
        failures = 0;
        for (const u of updates || []) { offset = u.update_id + 1; saveOffset(); await handle(u).catch((e) => log(`[nixon-pullback] handle gagal: ${describeError(e)}`)); }
      } catch (e) {
        failures++;
        const wait = pollingBackoffMs(failures, e);
        log(`[nixon-pullback] polling gagal #${failures}: ${describeError(e)} (coba lagi ${wait / 1000} dtk)`);
        await sleep(wait);
      }
    }
  })();
  return { stop: () => { stopped = true; } };
}

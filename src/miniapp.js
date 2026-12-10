// Mini App nixon (8788): pullback + cooldown terpisah — status, posisi,
// riwayat, statistik paper tiap play.
// Angka LIVE: halaman mem-polling /fragment tiap 15 detik dan mengganti
// isi #app dengan render server terbaru (sumber render satu, di sini).
// Dulu halaman dirender sekali tanpa polling -> angka beku sejak dibuka.
import http from 'node:http';
import { fmtUsd, wibTime } from './telegram.js';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (n, d = 2) => (n == null || !isFinite(n) ? '—' : Number(n).toFixed(d));
const signed = (n, d = 2, sfx = '') => (n == null || !isFinite(n) ? '—' : `${n >= 0 ? '+' : ''}${Number(n).toFixed(d)}${sfx}`);
const cls = (n) => (n == null || !isFinite(n) ? '' : n >= 0 ? 'pos' : 'neg');
// WebView Telegram bisa meng-cache HTML lama; paksa selalu ambil baru.
const NO_STORE = { 'cache-control': 'no-store, no-cache, must-revalidate', pragma: 'no-cache', expires: '0' };
const CSS = `*{box-sizing:border-box;margin:0;padding:0}:root{--bg:#0b0e13;--panel:#141922;--panel2:#1a2130;--line:#232c3d;--text:#e8edf5;--muted:#8b96ab;--accent:#4da3ff;--green:#2ecc71;--red:#ff5c5c}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--text);padding:16px 14px 32px;max-width:720px;margin:0 auto;line-height:1.45}
header{display:flex;align-items:center;gap:10px;padding-bottom:14px;border-bottom:1px solid var(--line);margin-bottom:16px}
.logo{width:38px;height:38px;border-radius:10px;background:linear-gradient(135deg,#4da3ff,#7b5cff);display:flex;align-items:center;justify-content:center;font-weight:800;color:#fff}
h1{font-size:19px}.sub{color:var(--muted);font-size:12px}.live{margin-left:auto;color:var(--green);font-size:12px;border:1px solid rgba(46,204,113,.35);padding:4px 10px;border-radius:999px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:18px}@media(max-width:480px){.grid{grid-template-columns:repeat(2,1fr)}}
.stat{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px}.stat .k{color:var(--muted);font-size:11px;text-transform:uppercase}.stat .v{font-size:18px;font-weight:700;margin-top:3px}.stat .s{color:var(--muted);font-size:11px}
h2.sec{font-size:15px;margin:20px 2px 10px}.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:14px;margin-bottom:12px}
.row{display:flex;gap:10px}.name{font-size:16px;font-weight:700}.sym{color:var(--muted);font-size:13px}
.pnl{margin-left:auto;text-align:right}.pnl .big{font-size:17px;font-weight:800}.pos{color:var(--green)}.neg{color:var(--red)}
.meta{display:flex;flex-wrap:wrap;gap:6px 14px;color:var(--muted);font-size:12.5px;margin-top:8px}.meta b{color:var(--text)}
.ca{word-break:break-all;font-size:11px;color:var(--muted);font-family:monospace;margin-top:9px}
table{width:100%;border-collapse:collapse;font-size:12.5px}td{padding:8px 4px;border-bottom:1px solid var(--line);vertical-align:top}
.ev{font-weight:800;font-size:11px}.ev.entry{color:var(--accent)}.ev.exit{color:#f5c542}.time{color:var(--muted);font-size:11.5px}
.empty{background:var(--panel);border:1px dashed var(--line);border-radius:16px;padding:26px;text-align:center;color:var(--muted)}
.note{color:var(--muted);font-size:11.5px;text-align:center;margin-top:22px}`;
// Isi halaman (tanpa <html>) — dipakai render awal dan polling /fragment.
export function renderBody(state = {}) {
  const paper = state.paper || {}, stats = paper.stats || {}, positions = paper.positions || [];
  const funnel = state.funnel || {};
  const cyc = state.lastCycle || {};
  const waiting = funnel.waiting ?? state.lastWaiting ?? 0;
  const stat = (k, v, s = '', c = '') => `<div class="stat"><div class="k">${k}</div><div class="v ${c}">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  const grid = `<div class="grid">
      ${stat('Ekuitas paper', paper.equitySol != null ? `${num(paper.equitySol, 4)} SOL` : '—')}
      ${stat('Kas paper', paper.cashSol != null ? `${num(paper.cashSol, 4)} SOL` : '—')}
      ${stat('PnL total', stats.totalPnlSol != null ? `${signed(stats.totalPnlSol, 4)} SOL` : '—', `${stats.closed ?? 0} posisi tutup`, cls(stats.totalPnlSol))}
      ${stat('Win rate', stats.winRatePct != null ? `${num(stats.winRatePct, 0)}%` : '—')}
      ${stat('Expectancy', stats.expectancyPct != null ? `${signed(stats.expectancyPct, 2)}%` : '—', 'per trade', cls(stats.expectancyPct))}
      ${stat('Posisi terbuka', positions.length)}
      ${stat('Token dipantau', state.watched ?? 0, `${esc(state.universeLabel || 'universe terfilter MC≥$20K@10m (provisional <10m), cap 60')} · admitted ${state.admitted ?? '—'} · provisional ${state.provisional ?? '—'}${state.youngestWatchedMin != null ? ` · termuda ${num(state.youngestWatchedMin, 1)} menit` : ''}`)}
      ${stat('Waiting', waiting, `${state.lastChecked ?? 0} dicek candle · ${state.lastSignals ?? 0} sinyal siklus ini`)}
      ${stat('Belum dicek', funnel.belum_dicek ?? '—', `tracking ${funnel.tracking ?? '—'} · invalid ${funnel.invalid ?? '—'} · passed ${funnel.passed ?? '—'}`)}
      ${stat('Candle gagal', cyc.candleFailed != null ? `${cyc.candleFailed}/${cyc.checked ?? state.lastChecked ?? 0}` : '—', cyc.candleFailed != null ? `kosong ${cyc.candleEmpty ?? 0} · dilewati ${cyc.candleSkipped ?? 0} · siklus ${cyc.durationSec ?? '—'} dtk` : '')}
      ${stat('ATH MC ≤$200K', stats.athMcLe200k?.expectancyPct != null ? `${signed(stats.athMcLe200k.expectancyPct, 2)}%` : '—', `${stats.athMcLe200k?.closed ?? 0} tutup · WR ${stats.athMcLe200k?.winRatePct != null ? num(stats.athMcLe200k.winRatePct, 0) + '%' : '—'}`, cls(stats.athMcLe200k?.expectancyPct))}
      ${stat('ATH MC >$200K', stats.athMcGt200k?.expectancyPct != null ? `${signed(stats.athMcGt200k.expectancyPct, 2)}%` : '—', `${stats.athMcGt200k?.closed ?? 0} tutup · WR ${stats.athMcGt200k?.winRatePct != null ? num(stats.athMcGt200k.winRatePct, 0) + '%' : '—'}`, cls(stats.athMcGt200k?.expectancyPct))}
    </div>`;
  const posCards = positions.map((p) => {
    const pnl = p.lastPrice && p.entryPrice ? (p.lastPrice / p.entryPrice - 1) * 100 : null;
    return `<section class="card"><div class="row"><div><div class="name">${esc(p.name)} <span class="sym">${esc(p.symbol)}</span></div>
      <div class="sub">Entry ${esc(wibTime(new Date(p.entryAt)))} · zona -${num(p.signal?.depthPct, 0)}% ATH · rasio ${p.signal?.ratioInfinite ? '∞' : num(p.signal?.ratio)}${p.signal?.ratioGtRecord ? ' (>1,2)' : ''}</div></div>
      <div class="pnl"><div class="big ${cls(pnl)}">${pnl == null ? '—' : signed(pnl, 1, '%')}</div><div class="sub">vs entry</div></div></div>
      <div class="meta"><span>Entry MC <b>${fmtUsd(p.entryMcUsd)}</b></span><span>ATH MC ±<b>${fmtUsd(p.athMcUsd ?? p.signal?.athMcUsd)}</b></span><span>MC kini <b>${fmtUsd(p.lastMcUsd)}</b></span><span>Size <b>${p.sizeSol} SOL</b></span>
      <span>TP +40% <b>${fmtUsd(p.triggers?.tpMcUsd)}</b></span><span>SL -25% <b>${fmtUsd(p.triggers?.slMcUsd)}</b></span></div>
      <p class="ca">${esc(p.mint)}</p></section>`;
  }).join('');
  const hist = (paper.history || []).filter((t) => t?.name).map((t) => t.event === 'correction'
    ? `<tr><td><span class="ev exit">KOREKSI</span></td><td><b>${esc(t.name)}</b> <span class="sym">${esc(t.symbol)}</span><br><span class="sub">trade #${esc(t.invalidatesPositionId)} diinvalidasi: ${esc(t.reason)} · dikeluarkan dari statistik</span></td><td style="text-align:right"><span class="${cls(t.cashAdjustmentSol)}"><b>${signed(t.cashAdjustmentSol, 4)} SOL</b></span><br><span class="time">${esc(wibTime(new Date(t.at)))}</span></td></tr>`
    : t.event === 'entry'
    ? `<tr><td><span class="ev entry">ENTRY</span></td><td><b>${esc(t.name)}</b> <span class="sym">${esc(t.symbol)}</span><br><span class="sub">${t.sizeSol} SOL · MC ${fmtUsd(t.mcUsd)} · ATH MC ±${fmtUsd(t.athMcUsd)} · zona -${num(t.depthPct, 0)}% · rasio ${t.ratioInfinite ? '∞' : num(t.ratio)}${t.ratioGtRecord ? ' (>1,2)' : ''}</span></td><td class="time">${esc(wibTime(new Date(t.at)))}</td></tr>`
    : `<tr><td><span class="ev exit">EXIT</span></td><td><b>${esc(t.name)}</b> <span class="sym">${esc(t.symbol)}</span><br><span class="sub">${esc(t.reason)} · ATH MC ±${fmtUsd(t.athMcUsd)}</span></td><td style="text-align:right"><span class="${cls(t.pnlSol)}"><b>${signed(t.pnlSol, 4)} SOL</b></span><br><span class="sub ${cls(t.pnlPct)}">${signed(t.pnlPct, 1, '%')}</span><br><span class="time">${esc(wibTime(new Date(t.at)))}</span></td></tr>`).join('');
  const empty = (t) => `<div class="empty">${t}</div>`;
  // Play ke-2 cooldown: kas/statistik/posisi/journal sendiri.
  const cd = state.cooldown || null;
  const cdSection = !cd ? '' : (() => {
    const cs = cd.stats || {}, cpos = cd.positions || [];
    const cgrid = `<div class="grid">
      ${stat('Ekuitas cooldown', cd.equitySol != null ? `${num(cd.equitySol, 4)} SOL` : '—')}
      ${stat('Kas cooldown', cd.cashSol != null ? `${num(cd.cashSol, 4)} SOL` : '—')}
      ${stat('PnL cooldown', cs.totalPnlSol != null ? `${signed(cs.totalPnlSol, 4)} SOL` : '—', `${cs.closed ?? 0} posisi tutup`, cls(cs.totalPnlSol))}
      ${stat('Win rate cooldown', cs.winRatePct != null ? `${num(cs.winRatePct, 0)}%` : '—')}
      ${stat('Expectancy cooldown', cs.expectancyPct != null ? `${signed(cs.expectancyPct, 2)}%` : '—', 'per trade', cls(cs.expectancyPct))}
      ${stat('Dipantau cooldown', cd.watched ?? 0, cd.lastScan ? `scan terakhir dicek ${cd.lastScan.checked ?? 0} · sinyal ${cd.lastScan.signals ?? 0}` : 'belum scan')}
    </div>`;
    const ccards = cpos.map((p) => {
      const pnl = p.lastPrice && p.entryPrice ? (p.lastPrice / p.entryPrice - 1) * 100 : null;
      return `<section class="card"><div class="row"><div><div class="name">${esc(p.name)} <span class="sym">${esc(p.symbol)}</span></div>
        <div class="sub">Entry ${esc(wibTime(new Date(p.entryAt)))} · cooldown -${num(p.signal?.depthPct, 0)}% ATH · sideways range ${num(p.signal?.rangePct, 0)}% · vol24 ${fmtUsd(p.signal?.vol24Usd)}</div></div>
        <div class="pnl"><div class="big ${cls(pnl)}">${pnl == null ? '—' : signed(pnl, 1, '%')}</div><div class="sub">vs entry</div></div></div>
        <div class="meta"><span>Entry MC <b>${fmtUsd(p.entryMcUsd)}</b></span><span>ATH MC ±<b>${fmtUsd(p.athMcUsd)}</b></span><span>MC kini <b>${fmtUsd(p.lastMcUsd)}</b></span><span>Size <b>${p.sizeSol} SOL</b></span>
        <span>TP +100% <b>${fmtUsd(p.triggers?.tpMcUsd)}</b></span><span>SL -40% <b>${fmtUsd(p.triggers?.slMcUsd)}</b></span></div>
        <p class="ca">${esc(p.mint)}</p></section>`;
    }).join('');
    const chist = (cd.history || []).filter((t) => t?.name).map((t) => t.event === 'entry'
      ? `<tr><td><span class="ev entry">ENTRY</span></td><td><b>${esc(t.name)}</b> <span class="sym">${esc(t.symbol)}</span><br><span class="sub">${t.sizeSol} SOL · MC ${fmtUsd(t.mcUsd)} · cooldown -${num(t.depthPct, 0)}% · range ${num(t.rangePct, 0)}% · vol24 ${fmtUsd(t.vol24Usd)}</span></td><td class="time">${esc(wibTime(new Date(t.at)))}</td></tr>`
      : `<tr><td><span class="ev exit">EXIT</span></td><td><b>${esc(t.name)}</b> <span class="sym">${esc(t.symbol)}</span><br><span class="sub">${esc(t.reason)} · hold ${num(t.holdHours, 1)} jam</span></td><td style="text-align:right"><span class="${cls(t.pnlSol)}"><b>${signed(t.pnlSol, 4)} SOL</b></span><br><span class="sub ${cls(t.pnlPct)}">${signed(t.pnlPct, 1, '%')}</span><br><span class="time">${esc(wibTime(new Date(t.at)))}</span></td></tr>`).join('');
    const cjournal = (cd.journal || []).slice(0, 6).map((j) => j.event === 'thesis'
      ? `<tr><td><span class="ev entry">TESIS</span></td><td><b>${esc(j.name)}</b> <span class="sym">${esc(j.symbol)}</span><br><span class="sub">${esc(j.apa)}</span><br><span class="sub">Pembatal: ${esc(j.pembatal)}</span></td><td class="time">${esc(wibTime(new Date(j.at)))}</td></tr>`
      : `<tr><td><span class="ev exit">HASIL</span></td><td><b>${esc(j.name)}</b> <span class="sym">${esc(j.symbol)}</span><br><span class="sub">${esc(j.penilaian || j.reason || '')}</span></td><td style="text-align:right"><span class="${cls(j.pnlSol)}"><b>${signed(j.pnlSol, 4)} SOL</b></span><br><span class="time">${esc(wibTime(new Date(j.at)))}</span></td></tr>`).join('');
    return `<h2 class="sec">Play ke-2 cooldown swing (terpisah)</h2>
${cgrid}
<h2 class="sec">Posisi cooldown (${cpos.length} terbuka)</h2>
${ccards || empty('Tidak ada posisi cooldown terbuka.<br>Sinyal close 1h -50/70% ATH + sideways 24j + vol24 ≥$20K dibuka otomatis.')}
<h2 class="sec">Riwayat cooldown</h2>
${chist ? `<section class="card" style="padding:4px 14px"><table>${chist}</table></section>` : empty('Belum ada trade cooldown.')}
<h2 class="sec">Journal tesis cooldown</h2>
${cjournal ? `<section class="card" style="padding:4px 14px"><table>${cjournal}</table></section>` : empty('Belum ada tesis cooldown. Tesis ditulis otomatis sebelum entry.')}`;
  })();
  return `<header><div class="logo">N</div><div><h1>nixon-pullback</h1><div class="sub">Pullback pasca-migrasi · siklus ${state.lastRunAt ? esc(wibTime(new Date(state.lastRunAt))) : 'belum jalan'}${state.updatedAt ? ` · data ${esc(wibTime(new Date(state.updatedAt)))}` : ''}</div></div>
<span class="live">${esc(state.status || 'live')}</span></header>
${grid}
<h2 class="sec">Posisi paper (${positions.length} terbuka)</h2>
${posCards || empty('Tidak ada posisi terbuka.<br>Sinyal close 5m di zona −40/60% + rasio &gt;0,5 dibuka otomatis.')}
<h2 class="sec">Riwayat paper</h2>
${hist ? `<section class="card" style="padding:4px 14px"><table>${hist}</table></section>` : empty('Belum ada trade paper.')}
${cdSection}
<p class="note">Paper-forward saja, tanpa uang asli. Bukan sinyal beli.<br>Validasi rasio &gt;1,2: ${stats.ratioGtRecordClosed ?? 0} trade tutup${stats.ratioGtRecordExpectancyPct != null ? ` · expectancy ${signed(stats.ratioGtRecordExpectancyPct, 2)}%` : ''}.</p>`;
}
// Polling frontend: ambil render terbaru tiap 15 detik (relatif, agar
// tetap benar di belakang tunnel/prefix), langsung saat tab aktif lagi.
const POLL_SCRIPT = `<script>
(function(){
  var app=document.getElementById('app'), conn=document.getElementById('conn');
  function stamp(ok){
    if(!conn) return;
    var t=new Date().toLocaleTimeString('id-ID',{hour12:false});
    conn.textContent=ok?('Diperbarui otomatis tiap 15 detik · terakhir '+t):('Koneksi putus, mencoba lagi… · '+t);
  }
  function poll(){
    fetch('fragment',{cache:'no-store'}).then(function(r){
      if(!r.ok) throw new Error(r.status);
      return r.text();
    }).then(function(html){ app.innerHTML=html; stamp(true); })
      .catch(function(){ stamp(false); });
  }
  setInterval(poll,15000);
  document.addEventListener('visibilitychange',function(){ if(!document.hidden) poll(); });
  stamp(true);
})();
</script>`;
export function startMiniApp({ port, getState }) {
  const server = http.createServer((req, res) => { try {
    const state = getState();
    const url = (req.url || '/').split('?')[0];
    // Render DULU sebelum header: render yang throw sesudah writeHead
    // membuat catch ikut writeHead (ERR_HTTP_HEADERS_SENT) dan response
    // tidak pernah diakhiri -> curl/Mini App kosong menggantung.
    if (url === '/api/state') { const body = JSON.stringify(state); res.writeHead(200, { 'content-type': 'application/json', ...NO_STORE }); res.end(body); return; }
    if (url === '/fragment') { const body = renderBody(state); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...NO_STORE }); res.end(body); return; }
    const body = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>nixon-pullback</title><style>${CSS}</style></head><body>
<div id="app">${renderBody(state)}</div>
<p class="note" id="conn">Diperbarui otomatis tiap 15 detik</p>
${POLL_SCRIPT}
</body></html>`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...NO_STORE });
    res.end(body);
  } catch (e) { console.log(`[nixon-pullback] miniapp error: ${e.stack || e.message}`); if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain', ...NO_STORE }); if (!res.writableEnded) res.end('miniapp error'); } });
  server.on('error', (e) => console.log(`[nixon-pullback] miniapp gagal: ${e.message}`));
  server.listen(port, () => console.log(`[nixon-pullback] miniapp listening on :${port}`));
  return server;
}

// Mini App nixon (port 8788): kandidat terakhir + skor + checklist,
// posisi/riwayat/statistik paper trading, status bot. Tanpa kontrol trading.
// Tampilan tema gelap profesional, HTML/CSS inline, tanpa dependency.
import http from 'node:http';
import { fmtUsd, wibTime } from './screen.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = { lolos: '✓', gagal: '✕', belum: '!' };
const num = (n, d = 2) => (n == null || !isFinite(n) ? null : Number(n).toFixed(d));
const signed = (n, d = 2, suffix = '') => (n == null || !isFinite(n) ? '—' : `${n >= 0 ? '+' : ''}${Number(n).toFixed(d)}${suffix}`);
const cls = (n) => (n == null || !isFinite(n) ? '' : n >= 0 ? 'pos' : 'neg');
const scoreCls = (s) => (s >= 7 ? 'good' : s >= 5 ? 'mid' : 'bad');

const CSS = `
*{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#0b0e13;--panel:#141922;--panel2:#1a2130;--line:#232c3d;--text:#e8edf5;--muted:#8b96ab;--accent:#4da3ff;--green:#2ecc71;--yellow:#f5c542;--red:#ff5c5c}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,system-ui,sans-serif;background:var(--bg);color:var(--text);padding:16px 14px 32px;max-width:720px;margin:0 auto;line-height:1.45}
header{display:flex;align-items:center;gap:10px;padding:6px 2px 14px;border-bottom:1px solid var(--line);margin-bottom:16px}
.logo{width:38px;height:38px;border-radius:10px;background:linear-gradient(135deg,#4da3ff,#7b5cff);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:19px;color:#fff;flex:none}
h1{font-size:19px;letter-spacing:.2px}
.sub{color:var(--muted);font-size:12px}
.live{margin-left:auto;display:flex;align-items:center;gap:6px;font-size:12px;color:var(--green);background:rgba(46,204,113,.1);border:1px solid rgba(46,204,113,.35);padding:4px 10px;border-radius:999px;flex:none}
.dot{width:8px;height:8px;border-radius:50%;background:var(--green);animation:pulse 1.8s infinite}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(46,204,113,.5)}70%{box-shadow:0 0 0 7px rgba(46,204,113,0)}100%{box-shadow:0 0 0 0 rgba(46,204,113,0)}}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:18px}
.stat{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px}
.stat .k{color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.6px}
.stat .v{font-size:18px;font-weight:700;margin-top:3px}
.stat .s{color:var(--muted);font-size:11px;margin-top:1px}
h2.sec{font-size:15px;margin:20px 2px 10px;display:flex;align-items:center;gap:8px}
h2.sec .n{color:var(--muted);font-size:12px;font-weight:500}
.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:14px;margin-bottom:12px}
.row{display:flex;align-items:flex-start;gap:10px}
.name{font-size:16px;font-weight:700;word-break:break-word}
.sym{color:var(--muted);font-weight:500;font-size:13px}
.badge{margin-left:auto;flex:none;font-weight:800;font-size:14px;padding:5px 11px;border-radius:999px}
.badge.good{background:rgba(46,204,113,.14);color:var(--green);border:1px solid rgba(46,204,113,.4)}
.badge.mid{background:rgba(245,197,66,.13);color:var(--yellow);border:1px solid rgba(245,197,66,.4)}
.badge.bad{background:rgba(255,92,92,.12);color:var(--red);border:1px solid rgba(255,92,92,.4)}
.bar{height:7px;background:var(--panel2);border-radius:99px;overflow:hidden;margin:11px 0 4px}
.bar i{display:block;height:100%;border-radius:99px}
.bar .good{background:linear-gradient(90deg,#27ae60,#2ecc71)}
.bar .mid{background:linear-gradient(90deg,#d4a017,#f5c542)}
.bar .bad{background:linear-gradient(90deg,#c0392b,#ff5c5c)}
.meta{display:flex;flex-wrap:wrap;gap:6px 14px;color:var(--muted);font-size:12.5px;margin-top:8px}
.meta b{color:var(--text);font-weight:600}
.levels{display:flex;gap:6px;margin-top:10px}
.levels span{flex:1;text-align:center;background:var(--panel2);border:1px solid var(--line);border-radius:9px;padding:5px 0;font-size:12px;color:var(--muted)}
.levels b{display:block;color:var(--text);font-size:13px}
details{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}
summary{cursor:pointer;color:var(--accent);font-size:13px;font-weight:600;list-style:none}
summary::-webkit-details-marker{display:none}
summary::after{content:" ▾"}
details[open] summary::after{content:" ▴"}
ul.check{list-style:none;margin-top:9px}
ul.check li{display:flex;gap:9px;padding:6px 0;border-bottom:1px solid rgba(35,44,61,.55);font-size:13px}
ul.check li:last-child{border-bottom:none}
.ic{flex:none;width:19px;height:19px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;margin-top:1px}
.ic.lolos{background:rgba(46,204,113,.15);color:var(--green)}
.ic.gagal{background:rgba(255,92,92,.14);color:var(--red)}
.ic.belum{background:rgba(245,197,66,.14);color:var(--yellow)}
.check .d{color:var(--muted)}
.foot{display:flex;align-items:center;gap:10px;margin-top:12px}
a.btn{color:#fff;background:var(--accent);text-decoration:none;font-size:12.5px;font-weight:600;padding:6px 13px;border-radius:9px}
.ca{word-break:break-all;font-size:11px;color:var(--muted);font-family:ui-monospace,Menlo,monospace;margin-top:9px}
.time{color:var(--muted);font-size:11.5px;margin-left:auto;flex:none}
.pos{color:var(--green)} .neg{color:var(--red)}
.pnl{margin-left:auto;flex:none;text-align:right}
.pnl .big{font-size:17px;font-weight:800}
.pnl .small{font-size:11.5px;color:var(--muted)}
.tag{display:inline-block;font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:99px;background:var(--panel2);border:1px solid var(--line);color:var(--muted);vertical-align:2px}
.tag.skip{background:rgba(255,92,92,.16);color:var(--red);border-color:rgba(255,92,92,.5)}
.tag.runner{background:rgba(123,92,255,.16);color:#b39dff;border-color:rgba(123,92,255,.45)}
table{width:100%;border-collapse:collapse;font-size:12.5px}
td{padding:8px 4px;border-bottom:1px solid rgba(35,44,61,.55);vertical-align:top}
tr:last-child td{border-bottom:none}
.ev{font-weight:800;font-size:11px;letter-spacing:.4px}
.ev.entry{color:var(--accent)} .ev.exit{color:var(--yellow)}
.empty{background:var(--panel);border:1px dashed var(--line);border-radius:16px;padding:26px 16px;text-align:center;color:var(--muted);font-size:13.5px}
.empty .big{font-size:26px;margin-bottom:7px}
.note{color:var(--muted);font-size:11.5px;text-align:center;margin-top:22px;line-height:1.6}
@media(max-width:480px){.grid{grid-template-columns:repeat(2,1fr)}.stat .v{font-size:16px}}
`;

export function startMiniApp({ port, getState }) {
  const server = http.createServer((req, res) => { try {
    const state = getState();
    if (req.url === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(state));
      return;
    }
    const paper = state.paper || {};
    const stats = paper.stats || {};
    const positions = paper.positions || [];
    const candidates = state.candidates || [];

    const stat = (k, v, s = '', c = '') =>
      `<div class="stat"><div class="k">${k}</div><div class="v ${c}">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
    const grid = `<div class="grid">
      ${stat('Ekuitas paper', paper.equitySol != null ? `${num(paper.equitySol, 4)} SOL` : '—', paper.cashSol != null ? `kas ${num(paper.cashSol, 4)} SOL` : '')}
      ${stat('PnL total', stats.totalPnlSol != null ? `${signed(stats.totalPnlSol, 4)} SOL` : '—', `${stats.closed ?? 0} posisi tutup`, cls(stats.totalPnlSol))}
      ${stat('Win rate', stats.winRatePct != null ? `${num(stats.winRatePct, 0)}%` : '—')}
      ${stat('Expectancy', stats.expectancyPct != null ? `${signed(stats.expectancyPct, 2)}%` : '—', 'per trade', cls(stats.expectancyPct))}
      ${stat('Posisi terbuka', positions.length)}
      ${stat('Kandidat', candidates.length, `${state.lastChecked ?? 0} token dicek`)}
    </div>`;

    const cards = candidates.map((c) => {
      const t = c.token || {};
      const items = (c.checklist || []).map((i) =>
        `<li><span class="ic ${esc(i.status)}">${ICON[i.status] || '·'}</span><span><b>${esc(i.label)}</b> <span class="d">— ${esc(i.detail)}</span></span></li>`).join('');
      const sc = scoreCls(c.score);
      const rugItems = (c.rug30?.flags || []).map((f) =>
        `<li><span class="ic ${f.status === 'flag' ? 'gagal' : f.status === 'ok' ? 'lolos' : 'belum'}">${f.status === 'flag' ? '🚩' : ICON[f.status === 'ok' ? 'lolos' : 'belum']}</span><span><b>${esc(f.label)}</b> <span class="d">— ${esc(f.detail)}</span></span></li>`).join('');
      return `<section class="card">
        <div class="row"><div><div class="name">${esc(t.name)} <span class="sym">${esc(t.symbol)}</span></div>
        <div class="sub">Kandidat dip token migrasi ${c.rug30?.skip ? '<span class="tag skip">⛔ SKIP — cek rug</span>' : ''}</div></div>
        <span class="badge ${c.rug30?.skip ? 'bad' : sc}">${c.score}/10</span></div>
        <div class="bar"><i class="${sc}" style="width:${Math.max(0, Math.min(100, c.score * 10))}%"></i></div>
        <div class="meta"><span>MC <b>${fmtUsd(t.mcUsd)}</b></span><span>Umur pair <b>${t.ageDays != null ? num(t.ageDays, 1) + ' hari' : '?'}</b></span><span>Volume 24j <b>${fmtUsd(t.volumeH24Usd)}</b></span></div>
        <div class="levels"><span>Level pantau<b>$20K</b></span><span>Level pantau<b>$10K</b></span><span>Level pantau<b>$6K</b></span></div>
        ${c.rug30 ? `<details open><summary>Cek rug 30 detik — ${c.rug30.count} red flag${c.rug30.skip ? ' (SKIP, paper tidak dibuka)' : ''}</summary><ul class="check">${rugItems}</ul></details>` : ''}
        <details><summary>Checklist ebook</summary><ul class="check">${items}</ul></details>
        <div class="foot"><a class="btn" href="https://dexscreener.com/solana/${esc(t.pairAddress || t.mint)}" target="_blank" rel="noreferrer">DexScreener</a>
        <span class="time">${esc(wibTime(new Date(c.foundAt)))}</span></div>
        <p class="ca">${esc(t.mint)}</p>
      </section>`;
    }).join('');

    const posCards = positions.map((p) => {
      const trig = p.triggers || {};
      const avgMc = trig.avgMcUsd ?? p.entryMcUsd;
      const pnlPct = p.lastMcUsd && avgMc ? (p.lastMcUsd / avgMc - 1) * 100 : null;
      const stageChips = (p.stages || []).map((st, i) =>
        `<span>${st.filled ? '✓' : '○'} Tahap ${i + 1}<b>${fmtUsd(st.levelMc)} · ${st.sizeSol} SOL${st.filled ? ` @ ${fmtUsd(st.fillMcUsd)}` : ''}</b></span>`).join('');
      return `<section class="card">
        <div class="row"><div><div class="name">${esc(p.name)} <span class="sym">${esc(p.symbol)}</span> ${p.tp1Done ? '<span class="tag runner">RUNNER</span>' : ''} <span class="tag">DCA ${trig.filledCount ?? 0}/${trig.stageCount ?? 0}</span></div>
        <div class="sub">Skor ${p.score}/10 · rencana ${esc(wibTime(new Date(p.plannedAt || p.entryAt)))}</div></div>
        <div class="pnl"><div class="big ${cls(pnlPct)}">${pnlPct == null ? '—' : signed(pnlPct, 1, '%')}</div><div class="small">vs rata-rata DCA</div></div></div>
        ${stageChips ? `<div class="levels">${stageChips}</div>` : ''}
        <div class="meta"><span>Rata-rata entry <b>${fmtUsd(avgMc)}</b></span><span>MC kini <b>${fmtUsd(p.lastMcUsd)}</b></span><span>Terisi <b>${num(p.filledSizeSol ?? p.sizeSol, 2)}/${num(p.plannedSizeSol ?? p.sizeSol, 2)} SOL</b></span><span>Sisa <b>${Math.round((p.remainingFraction ?? 1) * 100)}%</b></span></div>
        <div class="meta"><span>TP1 <b>${fmtUsd(trig.tp1McUsd)}</b></span><span>TP2 <b>${fmtUsd(trig.tp2McUsd)}</b></span><span>Runner <b>${fmtUsd(trig.runnerMcUsd)}</b></span>${p.tp1Done ? `<span>Peak <b>${fmtUsd(trig.peakMcUsd)}</b></span><span>Trailing <b>${fmtUsd(trig.trailingMcUsd)}</b></span>` : ''}<span>SL <b>${fmtUsd(trig.slMcUsd)}</b></span>${trig.nextStage ? `<span>Tahap berikut <b>${fmtUsd(trig.nextStage.levelMc)} (${trig.nextStage.sizeSol} SOL)</b></span>` : '<span>Semua tahap terisi</span>'}</div>
        <p class="ca">${esc(p.mint)}</p>
      </section>`;
    }).join('');

    const histRows = (paper.history || []).filter((t) => t && (t.event === 'entry' || t.event === 'exit') && t.name).map((t) => t.event === 'entry'
      ? `<tr><td><span class="ev entry">ENTRY</span></td><td><b>${esc(t.name)}</b> <span class="sym">${esc(t.symbol)}</span><br><span class="sub">${t.sizeSol} SOL · MC ${fmtUsd(t.mcUsd)} · skor ${t.score}/10</span></td><td class="time">${esc(wibTime(new Date(t.at)))}</td></tr>`
      : `<tr><td><span class="ev exit">EXIT</span></td><td><b>${esc(t.name)}</b> <span class="sym">${esc(t.symbol)}</span><br><span class="sub">${esc(t.reason)}</span></td><td style="text-align:right"><span class="${cls(t.pnlSol ?? 0)}"><b>${signed(t.pnlSol ?? 0, 4)} SOL</b></span><br><span class="sub ${cls(t.pnlPct ?? 0)}">${signed(t.pnlPct ?? 0, 1, '%')}</span><br><span class="time">${esc(wibTime(new Date(t.at)))}</span></td></tr>`).join('');

    const empty = (big, text) => `<div class="empty"><div class="big">${big}</div>${text}</div>`;
    const paperHtml = paper.enabled ? `
      <h2 class="sec">Posisi paper <span class="n">${positions.length} terbuka</span></h2>
      ${posCards || empty('◌', 'Tidak ada posisi terbuka.<br>Kandidat skor ≥5 otomatis dibuka rencana DCA paper.')}
      <h2 class="sec">Riwayat paper</h2>
      ${histRows ? `<section class="card" style="padding:4px 14px"><table>${histRows}</table></section>` : empty('◌', 'Belum ada trade paper.')}` : '';

    // --- Seksi Akashi Zone: play terpisah, statistik sendiri ---
    const ak = state.akashi || {};
    const akStats = ak.stats || {};
    const akPositions = ak.positions || [];
    const akPosCards = akPositions.map((p) => {
      const trig = p.triggers || {};
      const avgMc = trig.avgMcUsd;
      const pnlPct = p.lastMcUsd && avgMc ? (p.lastMcUsd / avgMc - 1) * 100 : null;
      const stageChips = (p.stages || []).map((st, i) =>
        `<span>${st.filled ? '✓' : '○'} Tahap ${i + 1}<b>${st.sizeSol} SOL${st.dropPct ? ` @ -${st.dropPct}%` : ''}${st.filled ? ` · ${fmtUsd(st.fillMcUsd)}` : ''}</b></span>`).join('');
      return `<section class="card">
        <div class="row"><div><div class="name">${esc(p.name)} <span class="sym">${esc(p.symbol)}</span> <span class="tag">AKASHI DCA ${trig.filledCount ?? 0}/${trig.stageCount ?? 0}</span></div>
        <div class="sub">Retracement -${p.setup?.retracementPct != null ? num(p.setup.retracementPct, 0) : '?'}% · kapitulasi -${p.setup?.capitulationPct != null ? num(p.setup.capitulationPct, 0) : '?'}% ATH · entry ${esc(wibTime(new Date(p.entryAt)))}</div></div>
        <div class="pnl"><div class="big ${cls(pnlPct)}">${pnlPct == null ? '—' : signed(pnlPct, 1, '%')}</div><div class="small">vs rata-rata DCA</div></div></div>
        ${stageChips ? `<div class="levels">${stageChips}</div>` : ''}
        <div class="meta"><span>Rata-rata entry <b>${fmtUsd(avgMc)}</b></span><span>MC kini <b>${fmtUsd(p.lastMcUsd)}</b></span><span>Terisi <b>${num(p.filledSizeSol, 3)}/${num(p.plannedSizeSol, 3)} SOL</b></span></div>
        <div class="meta"><span>TP +35% <b>${fmtUsd(trig.tpMcUsd)}</b></span><span>CL -85% ATH <b>${fmtUsd(trig.clMcUsd)}</b></span>${trig.nextStage ? `<span>Tahap berikut <b>${trig.nextStage.sizeSol} SOL @ -${trig.nextStage.dropPct}%</b></span>` : '<span>Semua tahap terisi</span>'}</div>
        <p class="ca">${esc(p.mint)}</p>
      </section>`;
    }).join('');
    const akHistRows = (ak.history || []).filter((t) => t && (t.event === 'entry' || t.event === 'exit') && t.name).map((t) => t.event === 'entry'
      ? `<tr><td><span class="ev entry">ENTRY</span></td><td><b>${esc(t.name)}</b> <span class="sym">${esc(t.symbol)}</span><br><span class="sub">tahap ${t.stage} · ${t.sizeSol} SOL · MC ${fmtUsd(t.mcUsd)}</span></td><td class="time">${esc(wibTime(new Date(t.at)))}</td></tr>`
      : `<tr><td><span class="ev exit">EXIT</span></td><td><b>${esc(t.name)}</b> <span class="sym">${esc(t.symbol)}</span><br><span class="sub">${esc(t.reason)}</span></td><td style="text-align:right"><span class="${cls(t.pnlSol ?? 0)}"><b>${signed(t.pnlSol ?? 0, 4)} SOL</b></span><br><span class="sub ${cls(t.pnlPct ?? 0)}">${signed(t.pnlPct ?? 0, 1, '%')}</span><br><span class="time">${esc(wibTime(new Date(t.at)))}</span></td></tr>`).join('');
    const akashiHtml = ak.enabled ? `
      <h2 class="sec">Akashi Zone <span class="n">play terpisah · paper sendiri</span></h2>
      <div class="grid">
        ${stat('Ekuitas Akashi', ak.equitySol != null ? `${num(ak.equitySol, 4)} SOL` : '—', ak.cashSol != null ? `kas ${num(ak.cashSol, 4)} SOL` : '')}
        ${stat('PnL Akashi', akStats.totalPnlSol != null ? `${signed(akStats.totalPnlSol, 4)} SOL` : '—', `${akStats.closed ?? 0} posisi tutup`, cls(akStats.totalPnlSol))}
        ${stat('Win rate Akashi', akStats.winRatePct != null ? `${num(akStats.winRatePct, 0)}%` : '—')}
        ${stat('Expectancy Akashi', akStats.expectancyPct != null ? `${signed(akStats.expectancyPct, 2)}%` : '—', 'per trade', cls(akStats.expectancyPct))}
        ${stat('Posisi Akashi', akPositions.length)}
        ${stat('Setup siklus ini', ak.lastSetups ?? 0, `${ak.lastChecked ?? 0} token dicek candle`)}
      </div>
      ${akPosCards || empty('◌', 'Tidak ada posisi Akashi terbuka.<br>Setup zona dari universe registry dibuka otomatis sebagai paper terpisah.')}
      <h2 class="sec">Riwayat Akashi</h2>
      ${akHistRows ? `<section class="card" style="padding:4px 14px"><table>${akHistRows}</table></section>` : empty('◌', 'Belum ada trade Akashi.')}` : '';

    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>nixon-screen</title><style>${CSS}</style></head><body>
<header><div class="logo">N</div><div><h1>nixon-screen</h1>
<div class="sub">Dip token migrasi · screening ${state.lastRunAt ? esc(wibTime(new Date(state.lastRunAt))) : 'belum jalan'} · ${state.lastNew ?? 0} kandidat baru</div></div>
<span class="live"><span class="dot"></span>${esc(state.status || 'live')}</span></header>
${grid}
${paperHtml}
${akashiHtml}
<h2 class="sec">Kandidat screening <span class="n">${candidates.length} token</span></h2>
${cards || empty('◎', 'Belum ada kandidat.<br>Token terpantau dicek ulang tiap siklus sampai masuk band umur 1–4 hari.')}
<p class="note">Skor dari item otomatis saja; item bertanda ! wajib cek manual sebelum entry.<br>Bukan sinyal beli. Paper trading saja, tanpa uang asli.</p>
</body></html>`);
  } catch (e) { console.log(`[nixon] miniapp error: ${e.stack || e.message}`); res.writeHead(500, {'content-type':'text/plain'}); res.end('miniapp error: '+e.message); } });
  server.on('error', (e) => console.log(`[nixon] miniapp gagal: ${e.message}`));
  server.listen(port, () => console.log(`[nixon] miniapp listening on :${port}`));
  return server;
}

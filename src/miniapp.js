// Mini App nixon (port 8788): kandidat terakhir + skor + checklist,
// posisi/riwayat/statistik paper trading, status bot. Tanpa kontrol trading.
import http from 'node:http';
import { scoreBar, fmtUsd, wibTime } from './screen.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = { lolos: '✅', gagal: '❌', belum: '⚠️' };

export function startMiniApp({ port, getState }) {
  const server = http.createServer((req, res) => { try {
    const state = getState();
    if (req.url === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(state));
      return;
    }
    const cards = (state.candidates || []).map((c) => {
      const t = c.token;
      const items = c.checklist.map((i) =>
        `<li>${ICON[i.status] || ''} <b>${esc(i.label)}</b> — ${esc(i.detail)}</li>`).join('');
      return `<section class="card">
        <h2>${esc(t.name)} (${esc(t.symbol)})</h2>
        <p class="score">Skor pantau: <b>${c.score}/10</b> ${scoreBar(c.score)}</p>
        <p>MC ${fmtUsd(t.mcUsd)} | umur pair ${t.ageDays != null ? t.ageDays.toFixed(1) + ' hari' : '?'} | volume 24j ${fmtUsd(t.volumeH24Usd)}</p>
        <p>Level pantau ebook: $20K / $10K / $6K</p>
        <details><summary>Checklist ebook</summary><ul>${items}</ul></details>
        <p><a href="https://dexscreener.com/solana/${esc(t.pairAddress || t.mint)}" target="_blank" rel="noreferrer">DexScreener</a></p>
        <p class="ca">${esc(t.mint)}</p>
        <p class="muted">${esc(wibTime(new Date(c.foundAt)))}</p>
      </section>`;
    }).join('');
    const paper = state.paper || {};
    const stats = paper.stats || {};
    const posCards = (paper.positions || []).map((p) => {
      const pnlPct = p.lastPrice && p.entryPrice ? (p.lastPrice / p.entryPrice - 1) * 100 : null;
      return `<section class="card"><h2>${esc(p.name)} (${esc(p.symbol)})</h2>
        <p>Entry MC ${fmtUsd(p.entryMcUsd)} | MC kini ${fmtUsd(p.lastMcUsd)} | skor ${p.score}/10</p>
        <p>Size ${p.sizeSol} SOL, sisa ${Math.round(p.remainingFraction * 100)}%${p.tp1Done ? ' (TP1 kena, runner)' : ''} | PnL berjalan ${pnlPct == null ? '?' : (pnlPct >= 0 ? '+' : '') + pnlPct.toFixed(1) + '%'}</p>
        <p class="ca">${esc(p.mint)}</p><p class="muted">entry ${esc(wibTime(new Date(p.entryAt)))}</p></section>`;
    }).join('');
    const histRows = (paper.history || []).filter((t) => t && (t.event === 'entry' || t.event === 'exit') && t.name).map((t) => t.event === 'entry'
      ? `<li>ENTRY ${esc(t.name)} (${esc(t.symbol)}) ${t.sizeSol} SOL, MC ${fmtUsd(t.mcUsd)}, skor ${t.score}/10 — ${esc(wibTime(new Date(t.at)))}</li>`
      : `<li>EXIT ${esc(t.name)} (${esc(t.symbol)}) ${esc(t.reason)} PnL ${(t.pnlSol ?? 0) >= 0 ? '+' : ''}${(t.pnlSol ?? 0).toFixed(4)} SOL (${(t.pnlPct ?? 0) >= 0 ? '+' : ''}${(t.pnlPct ?? 0).toFixed(1)}%) — ${esc(wibTime(new Date(t.at)))}</li>`).join('');
    const paperHtml = paper.enabled ? `<h2>Paper trading</h2>
<p class="muted">Modal/ekuitas: ${paper.equitySol != null ? paper.equitySol.toFixed(4) : '?'} SOL | kas: ${paper.cashSol != null ? paper.cashSol.toFixed(4) : '?'} SOL | posisi terbuka: ${(paper.positions || []).length}</p>
<p class="muted">Tutup: ${stats.closed ?? 0} | win rate: ${stats.winRatePct == null ? '-' : stats.winRatePct.toFixed(0) + '%'} | expectancy: ${stats.expectancyPct == null ? '-' : (stats.expectancyPct >= 0 ? '+' : '') + stats.expectancyPct.toFixed(2) + '%/trade'} | PnL total: ${stats.totalPnlSol == null ? '-' : (stats.totalPnlSol >= 0 ? '+' : '') + stats.totalPnlSol.toFixed(4) + ' SOL'}</p>
${posCards || '<p class="muted">Tidak ada posisi terbuka.</p>'}
<details><summary>Riwayat paper</summary><ul>${histRows || '<li>Belum ada trade.</li>'}</ul></details>` : '';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>nixon-screen</title>
<style>
body{font-family:system-ui,sans-serif;margin:16px;background:#0f1115;color:#e8e8e8}
.card{background:#1a1d24;border-radius:12px;padding:14px;margin:12px 0}
.score{font-size:18px}.ca{word-break:break-all;font-size:12px;color:#9aa}
.muted{color:#9aa;font-size:12px}a{color:#6cb2f5}ul{padding-left:18px}
</style></head><body>
<h1>nixon-screen</h1>
<p class="muted">Status: ${esc(state.status)} | screening terakhir: ${state.lastRunAt ? esc(wibTime(new Date(state.lastRunAt))) : 'belum'} | dicek: ${state.lastChecked ?? 0} token | kandidat baru: ${state.lastNew ?? 0}</p>
<p class="muted">Skor dari item otomatis saja; item ⚠️ wajib cek manual. Bukan sinyal beli. Paper trading saja, tanpa uang asli.</p>
${paperHtml}
<h2>Kandidat screening</h2>
${cards || '<p>Belum ada kandidat.</p>'}
</body></html>`);
  } catch (e) { console.log(`[nixon] miniapp error: ${e.stack || e.message}`); res.writeHead(500, {'content-type':'text/plain'}); res.end('miniapp error: '+e.message); } });
  server.on('error', (e) => console.log(`[nixon] miniapp gagal: ${e.message}`));
  server.listen(port, () => console.log(`[nixon] miniapp listening on :${port}`));
  return server;
}

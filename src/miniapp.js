// Mini App kureen (port 8789): daftar kandidat terakhir + skor + checklist,
// status bot. Tanpa kontrol trading — bot ini hanya notifikasi kandidat.
import http from 'node:http';
import { scoreBar, fmtUsd, wibTime } from './screen.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = { lolos: '✅', gagal: '❌', belum: '⚠️' };

export function startMiniApp({ port, getState }) {
  const server = http.createServer((req, res) => {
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
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>kureen-screen</title>
<style>
body{font-family:system-ui,sans-serif;margin:16px;background:#0f1115;color:#e8e8e8}
.card{background:#1a1d24;border-radius:12px;padding:14px;margin:12px 0}
.score{font-size:18px}.ca{word-break:break-all;font-size:12px;color:#9aa}
.muted{color:#9aa;font-size:12px}a{color:#6cb2f5}ul{padding-left:18px}
</style></head><body>
<h1>kureen-screen</h1>
<p class="muted">Status: ${esc(state.status)} | screening terakhir: ${state.lastRunAt ? esc(wibTime(new Date(state.lastRunAt))) : 'belum'} | dicek: ${state.lastChecked ?? 0} token | kandidat baru: ${state.lastNew ?? 0}</p>
<p class="muted">Skor dari item otomatis saja; item ⚠️ wajib cek manual. Bukan sinyal beli, bukan bot trading.</p>
${cards || '<p>Belum ada kandidat.</p>'}
</body></html>`);
  });
  server.on('error', (e) => console.log(`[kureen] miniapp gagal: ${e.message}`));
  server.listen(port, () => console.log(`[kureen] miniapp listening on :${port}`));
  return server;
}

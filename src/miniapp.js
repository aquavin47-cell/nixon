// Mini App nixon-burst: dashboard investor, paper jujur.
export function renderMiniApp(state) {
  const init = JSON.stringify(state).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>NIXON Burst — Paper Dashboard</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;background:radial-gradient(1000px 500px at 80% -10%,#1d3a2a,transparent),#0a0f0d;color:#e8f0ea}
.wrap{max-width:980px;margin:auto;padding:20px 16px 40px}
@media(min-width:1024px){.wrap{max-width:1440px;padding:32px 40px 56px}.hero{padding:40px 44px}.sub{max-width:860px;font-size:17px}.grid{grid-template-columns:repeat(4,1fr)}.tiers{grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}h2{font-size:24px;margin:36px 0 14px}th,td{padding:13px 14px;font-size:15px}.sig{font-size:15px}}
@media(min-width:1600px){.wrap{max-width:1680px}.tiers{grid-template-columns:repeat(5,1fr)}}
.hero{padding:28px 22px;border:1px solid #234034;border-radius:24px;background:linear-gradient(135deg,rgba(20,40,30,.92),rgba(10,18,14,.92));box-shadow:0 20px 60px rgba(0,0,0,.35)}
.eyebrow{letter-spacing:.22em;font-size:11px;color:#7ee2a8;text-transform:uppercase}
h1{margin:8px 0 6px;font-size:clamp(32px,7vw,56px);line-height:1}h1 span{color:#7ee2a8}
.sub{color:#b7c8bc;max-width:680px;line-height:1.55}
.badge{display:inline-block;padding:6px 10px;border:1px solid #7ee2a8;border-radius:999px;color:#7ee2a8;font-size:12px;margin-top:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:16px 0}
.card{background:#101914;border:1px solid #22362b;border-radius:18px;padding:16px}
.k{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#8fa89a}.v{font-size:26px;font-weight:750;margin-top:6px}.s{color:#9db3a6;font-size:13px;margin-top:4px;line-height:1.45}
h2{margin:28px 0 12px;font-size:20px}.tiers{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
.tier h3{margin:0 0 4px;font-size:18px;text-transform:capitalize}.pos{color:#7ee2a8}.neg{color:#ff8f8f}.muted{color:#8fa89a}
table{width:100%;border-collapse:collapse;overflow:hidden;border-radius:16px;background:#101914}
th,td{padding:11px 10px;text-align:right;border-bottom:1px solid #22362b;font-size:14px}th:first-child,td:first-child{text-align:left}th{color:#8fa89a;font-size:11px;letter-spacing:.1em;text-transform:uppercase}
.scroll{overflow-x:auto;border:1px solid #22362b;border-radius:16px}
.sig{display:flex;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #22362b;font-size:14px}
.mint{font-family:ui-monospace,monospace;word-break:break-all}.pill{white-space:nowrap;color:#7ee2a8;border:1px solid #2c5c40;padding:3px 8px;border-radius:999px;height:fit-content}
.note{margin-top:22px;padding:16px;border:1px solid #5c4a2c;background:#1a160d;border-radius:16px;color:#e6d3a3;line-height:1.55;font-size:14px}
.live{color:#7ee2a8}.live:before{content:"● ";animation:pulse 1.6s infinite}@keyframes pulse{50%{opacity:.25}}
svg{width:100%;height:64px;display:block;margin-top:10px}
@media(max-width:560px){.wrap{padding:12px 10px 32px}.hero{padding:22px 16px}th,td{padding:9px 7px;font-size:13px}}
</style></head><body><main class="wrap">
<section class="hero"><div class="eyebrow">Solana · Pump.fun / PumpSwap · Streaming</div>
<h1>NIXON <span>BURST</span></h1>
<p class="sub">Deteksi ledakan beli sub-menit secara real-time, dikalibrasi pada empat ambang plus tier awal5 entry awal 5 detik (live-readiness) dan shadow ketat+umur/MC, dengan konfirmasi aktivitas berlanjut anti-stale dari stream yang sama. Setiap sinyal dinilai dengan exit paper 33 dan 60 detik sesudah biaya pulang-pergi.</p>
<span class="badge">PAPER TRADING — bukan live, bukan janji profit</span>
<p class="s"><span class="live">Live feed</span> · diperbarui tiap 15 detik · <span id="updated"></span></p></section>
<section class="grid" id="kpis"></section>
<h2>Kalibrasi ambang + shadow</h2><section class="tiers" id="tiers"></section>
<h2>Ringkasan performa paper</h2><div class="scroll"><table><thead><tr><th>Ambang</th><th>Sinyal</th><th>Trade/hari*</th><th>WR 33s</th><th>Exp 33s</th><th>PnL 33s</th><th>WR 60s</th><th>Exp 60s</th><th>PnL 60s</th></tr></thead><tbody id="rows"></tbody></table></div>
<p class="s">*Ekstrapolasi dari waktu jalan sesi ini; sesi pendek sangat tidak stabil. Expectancy dan PnL sesudah biaya model, memakai harga trade terakhir — bukan quote yang bisa dieksekusi, slippage size sendiri belum dimodelkan.</p>
<h2>Kesiapan live (dormant)</h2><section class="grid" id="live"></section>
<h2>Sinyal live terbaru</h2><section class="card" id="signals"></section>
<div class="note"><strong>Pengungkapan risiko:</strong> dashboard ini menampilkan simulasi paper untuk kalibrasi strategi. Hasil paper tidak menjamin hasil live. Memecoin sangat volatil; modal live dapat hilang seluruhnya. Angka kecil (n sedikit) belum bukti edge.</div>
</main>
<script>
let state=${init};
const fmt=(x,d=2)=>x==null||!isFinite(x)?'—':Number(x).toLocaleString('id-ID',{minimumFractionDigits:d,maximumFractionDigits:d});
const pct=x=>x==null?'—':fmt(x*100,1)+'%';
const signed=(x,suf='%')=>x==null?'—':(x>0?'+':'')+fmt(x,2)+suf;
const cls=x=>x==null?'muted':x>=0?'pos':'neg';
function curve(points){
 if(!points||points.length<2)return '<p class="s muted">Kurva PnL menunggu exit tertutup.</p>';
 const ys=points.map(p=>p.pnl),min=Math.min(0,...ys),max=Math.max(0,...ys),rg=(max-min)||1;
 const pts=points.map((p,i)=>((i/(points.length-1))*100)+','+(58-((p.pnl-min)/rg)*52)).join(' ');
 const zero=58-((0-min)/rg)*52,last=ys[ys.length-1];
 return '<svg viewBox="0 0 100 64" preserveAspectRatio="none" aria-label="Kurva PnL paper kumulatif"><line x1="0" x2="100" y1="'+zero+'" y2="'+zero+'" stroke="#33473b"/><polyline fill="none" stroke="'+(last>=0?'#7ee2a8':'#ff8f8f')+'" stroke-width="2" points="'+pts+'"/></svg>';
}
function render(){
 const s=state,total=s.tiers.reduce((a,t)=>a+t.signals,0);
 document.getElementById('updated').textContent='terakhir '+new Date(s.updatedAt).toLocaleTimeString('id-ID');
 const up=Math.max(0,(s.updatedAt-s.startedAt)/1000);
 document.getElementById('kpis').innerHTML=[
  ['Endpoint',s.endpoint||'—','logsSubscribe real-time'],
  ['Trade terparse',fmt(s.trades,0),fmt(s.notifications,0)+' notifikasi'],
  ['Total sinyal',fmt(total,0),'4 ambang + 2 shadow, sesi ini'],
  ['Waktu jalan',up<3600?fmt(up/60,1)+' mnt':fmt(up/3600,2)+' jam','fetch gagal '+fmt(s.fetchErrors,0)+' · antrean dibuang '+fmt(s.droppedQueue,0)]
 ].map(x=>'<article class="card"><div class="k">'+x[0]+'</div><div class="v">'+x[1]+'</div><div class="s">'+x[2]+'</div></article>').join('');
 document.getElementById('tiers').innerHTML=s.tiers.map(t=>{
  const a=t.paper.exit33s||{},b=t.paper.exit60s||{};
  const mt=t.cfg.minTrades??t.cfg.minTrades15,mn=t.cfg.minNetBuySol??t.cfg.minNetBuySol15,mb=t.cfg.minBuyShare??t.cfg.minBuyShare15,win=t.cfg.windowSec||15;
  const cont=t.filterStats?.rejectedNoContinuation?'<div class="s">tertolak tanpa aktivitas berlanjut '+fmt(t.filterStats.rejectedNoContinuation,0)+'</div>':''; const filt=t.shadow?'<div class="s">SHADOW · umur teramati ≥'+t.cfg.minObservedAgeSec+' dtk · MC '+t.cfg.minMcSol+'–'+t.cfg.maxMcSol+' SOL · kandidat '+fmt(t.filterStats?.candidates,0)+' · tertolak umur '+fmt(t.filterStats?.rejectedAge,0)+' / MC '+fmt((t.filterStats?.rejectedMcLow||0)+(t.filterStats?.rejectedMcHigh||0),0)+'</div>':'';
  return '<article class="card tier"><h3>'+t.name+(t.shadow?' <span class="pill">shadow</span>':'')+'</h3><div class="s">≥'+mt+' trade · net buy ≥'+mn+' SOL · buy share ≥'+mb+' / '+win+' dtk</div>'+filt
  +'<div class="v">'+fmt(t.signals,0)+' <span class="s">sinyal</span></div><div class="s">'+fmt(t.uniqueMints,0)+' mint unik · '+fmt(t.open,0)+' terbuka · '+(t.signalsPerDay==null?'—':fmt(t.signalsPerDay,0))+' sinyal/hari*</div>'
  +curve(t.curve33)
  +'<div class="s">Exit 33s: n='+fmt(a.n,0)+' · WR '+pct(a.wr)+' · exp <span class="'+cls(a.expectancyNetPct)+'">'+signed(a.expectancyNetPct)+'</span></div>'
  +'<div class="s">Exit 60s: n='+fmt(b.n,0)+' · WR '+pct(b.wr)+' · exp <span class="'+cls(b.expectancyNetPct)+'">'+signed(b.expectancyNetPct)+'</span></div></article>';
 }).join('');
 document.getElementById('rows').innerHTML=s.tiers.map(t=>{const a=t.paper.exit33s||{},b=t.paper.exit60s||{};
  return '<tr><td>'+t.name+'</td><td>'+fmt(t.signals,0)+'</td><td>'+(t.signalsPerDay==null?'—':fmt(t.signalsPerDay,0))+'</td><td>'+pct(a.wr)+'</td><td class="'+cls(a.expectancyNetPct)+'">'+signed(a.expectancyNetPct)+'</td><td class="'+cls(a.totalPnlSol)+'">'+signed(a.totalPnlSol,' SOL')+'</td><td>'+pct(b.wr)+'</td><td class="'+cls(b.expectancyNetPct)+'">'+signed(b.expectancyNetPct)+'</td><td class="'+cls(b.totalPnlSol)+'">'+signed(b.totalPnlSol,' SOL')+'</td></tr>'}).join('');
 const L=s.live||{},R=L.readiness||{},RK=L.risk||{},ST=L.stats||{};
 document.getElementById('live').innerHTML=[
  ['Mode',R.live?'LIVE':'PAPER','DRY_RUN '+(R.dryRun?'aktif':'mati')+' · route '+(R.route||'—')],
  ['Tier order',L.tier||'—','size '+fmt(L.sizeSol,2)+' SOL · exit '+fmt(L.exitSec,0)+' dtk'],
  ['Wallet',R.walletConfigured?'terkonfigurasi':'belum ada',R.walletConfigured?(R.walletPublicKey||'').slice(0,8)+'…':'isi SOLANA_PRIVATE_KEY di .env VPS'],
  ['Risk hari ini',signed(RK.dailyPnlSol,' SOL'),fmt(RK.tradesToday,0)+' trade · '+fmt(RK.openPositions,0)+' terbuka · kill '+(RK.killSwitch?'AKTIF':'off')],
  ['Filter',fmt(ST.filterPass,0)+' lolos',fmt(ST.filterReject,0)+' ditolak · '+fmt(ST.unverified,0)+' unverified · '+fmt(ST.candidates,0)+' kandidat'],
  ['Order',fmt(ST.orders,0),fmt(ST.exits,0)+' exit · '+fmt(ST.riskReject,0)+' risk-reject · '+fmt(ST.errors,0)+' error']
 ].map(x=>'<article class="card"><div class="k">'+x[0]+'</div><div class="v">'+x[1]+'</div><div class="s">'+x[2]+'</div></article>').join('');
 document.getElementById('signals').innerHTML=s.recentSignals.length?s.recentSignals.slice(0,12).map(r=>{
  const w=r.features&&(r.features['w'+(r.windowSec||15)]||r.features.w15)||{};
  return '<div class="sig"><div><div class="mint">'+r.mint+'</div><div class="s">'+new Date(r.at).toLocaleTimeString('id-ID')+' · '+fmt(w.trades,0)+' trade · net buy '+fmt(w.netBuySol,2)+' SOL · buy share '+fmt(w.buyShare,2)+' · buyer unik '+fmt(w.uniqueBuyers,0)+'</div></div><span class="pill">'+r.tier+'</span></div>';
 }).join(''):'<p class="s">Belum ada sinyal sesi ini.</p>';
}
render();
setInterval(async()=>{try{const r=await fetch('/api/state',{cache:'no-store'});if(r.ok){state=await r.json();render();}}catch(e){}},15000);
</script></body></html>`;
}

// Mini App nixon-burst: dashboard investor, paper jujur.
export function renderMiniApp(state) {
  const init = JSON.stringify(state).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>NIXON Burst — Dashboard</title>
<style>
:root{--ink:#17233b;--muted:#5b6b82;--teal:#0e9f8a;--violet:#6c5ce7;--coral:#f2604c;--amber:#f5a623;--sky:#2f80ed;--line:#e3e9f4}
*{box-sizing:border-box}body{margin:0;font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;color:var(--ink);background:radial-gradient(900px 480px at 90% -10%,#ffe9c9,transparent),radial-gradient(800px 460px at -10% 0%,#d9f4ec,transparent),linear-gradient(180deg,#f6f8fd,#eef3fb)}
.wrap{max-width:980px;margin:auto;padding:20px 16px 44px}
@media(min-width:1024px){.wrap{max-width:1440px;padding:32px 40px 56px}.hero{padding:42px 46px}.sub{max-width:860px;font-size:17px}.grid{grid-template-columns:repeat(4,1fr)}.tiers{grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}h2{font-size:24px;margin:36px 0 14px}th,td{padding:13px 14px;font-size:15px}.sig{font-size:15px}}
@media(min-width:1600px){.wrap{max-width:1680px}.tiers{grid-template-columns:repeat(5,1fr)}}
.hero{position:relative;overflow:hidden;padding:22px 24px;border-radius:28px;color:#fff;background:linear-gradient(120deg,#27356e 0%,#6c5ce7 48%,#0e9f8a 100%);box-shadow:0 24px 50px rgba(60,70,160,.28)}
.hero:after{content:"";position:absolute;right:-70px;top:-90px;width:300px;height:300px;border-radius:50%;background:radial-gradient(circle,rgba(255,209,102,.85),rgba(255,209,102,0) 68%)}
.hero>*{position:relative;z-index:1}
.eyebrow{letter-spacing:.22em;font-size:11px;font-weight:700;color:#ffe1a3;text-transform:uppercase}
h1{margin:8px 0 6px;font-size:clamp(34px,7vw,58px);line-height:1;letter-spacing:-.02em}h1 span{color:#ffd166}
.sub{color:#e6ebff;max-width:680px;line-height:1.6}
.badge{display:inline-block;padding:8px 14px;border-radius:999px;background:#ffd166;color:#5c3d00;font-size:13px;font-weight:800;margin-top:14px;box-shadow:0 6px 18px rgba(0,0,0,.18)}
.hero .s{color:#dbe4ff}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:16px 0}
.card{background:#fff;border:1px solid var(--line);border-top:4px solid var(--teal);border-radius:20px;padding:16px;box-shadow:0 10px 26px rgba(35,50,90,.08)}
.grid .card:nth-child(4n+2){border-top-color:var(--violet)}.grid .card:nth-child(4n+3){border-top-color:var(--amber)}.grid .card:nth-child(4n+4){border-top-color:var(--coral)}
.k{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);font-weight:700}.v{font-size:27px;font-weight:800;margin-top:6px;color:var(--ink)}.s{color:var(--muted);font-size:13px;margin-top:4px;line-height:1.5}
h2{margin:30px 0 12px;font-size:20px;color:var(--ink)}h2:before{content:"";display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:9px;background:linear-gradient(135deg,var(--violet),var(--teal))}
.tiers{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
.tier{border-top-color:var(--violet)}.tier h3{margin:0 0 4px;font-size:19px;text-transform:capitalize;color:#27356e}
.pos{color:#07856f;font-weight:700}.neg{color:#d64533;font-weight:700}.muted{color:var(--muted)}
table{width:100%;border-collapse:collapse;background:#fff}
th,td{padding:11px 10px;text-align:right;border-bottom:1px solid var(--line);font-size:14px}th:first-child,td:first-child{text-align:left}
th{background:linear-gradient(90deg,#27356e,#3d4f9e);color:#fff;font-size:11px;letter-spacing:.1em;text-transform:uppercase}
tbody tr:nth-child(even){background:#f4f7fd}tbody tr:hover{background:#eaf6f2}
.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:18px;box-shadow:0 10px 26px rgba(35,50,90,.08);background:#fff}
.sig{display:flex;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid var(--line);font-size:14px}
.mint{font-family:ui-monospace,monospace;word-break:break-all;color:#27356e}.pill{white-space:nowrap;color:#5a48c9;background:#ece9ff;border:1px solid #cfc6ff;padding:3px 10px;border-radius:999px;height:fit-content;font-weight:700}
.note{margin-top:24px;padding:16px;border:1px solid #f2cf8b;background:linear-gradient(120deg,#fff6df,#ffedd2);border-radius:18px;color:#6b4a00;line-height:1.6;font-size:14px}
.live{color:#8ff0d2;font-weight:700}.live:before{content:"● ";animation:pulse 1.6s infinite}@keyframes pulse{50%{opacity:.25}}
svg{width:100%;height:64px;display:block;margin-top:10px}
details{margin-top:14px;background:#fff;border:1px solid var(--line);border-radius:18px;padding:6px 16px 16px}
summary{cursor:pointer;font-weight:800;padding:12px 0;color:#27356e}
details h2{margin-top:10px}
@media(max-width:560px){.wrap{padding:12px 10px 32px}.hero{padding:24px 18px;border-radius:22px}th,td{padding:9px 7px;font-size:13px}.v{font-size:23px}}
</style></head><body><main class="wrap">
<section class="hero"><div class="eyebrow">Solana · Pump.fun / PumpSwap · Streaming</div>
<h1>NIXON <span>BURST</span></h1>
<p class="sub" id="subtitle">Tier awal5 · exit 18 detik</p>
<span class="badge" id="modebadge">PAPER TRADING — bukan live, bukan janji profit</span>
<p class="s"><span class="live">Live feed</span> · diperbarui tiap 15 detik · <span id="updated"></span></p>
<p class="s" id="feed"></p></section>
<div class="note" id="waiting" style="display:none"></div>
<section class="grid" id="kpis"></section>
<h2>Tier awal5</h2><section class="tiers" id="tiers"></section>
<h2 id="posheading">Posisi &amp; trade terakhir</h2><section class="card">
<div class="k">Posisi terbuka</div><div id="openpos"></div>
<div class="k" style="margin-top:14px">Trade close terakhir</div><div id="closedtrades"></div>
<p class="s" id="balance-note"></p></section>
<details><summary>Detail performa</summary><h2>Ringkasan performa sinyal paper (semua sinyal, bukan order)</h2><div class="scroll"><table><thead><tr><th>Ambang</th><th>Sinyal</th><th>Sinyal/hari*</th><th>WR 18s</th><th>Exp 18s</th><th>PnL 18s</th><th>WR 30s*</th><th>Exp 30s</th><th>PnL 30s</th><th>WR 60s</th><th>Exp 60s</th><th>PnL 60s</th></tr></thead><tbody id="rows"></tbody></table></div>
<h2>Perbandingan trigger</h2><div class="scroll"><table><thead><tr><th>Kelompok</th><th>Sinyal</th><th>n</th><th>WR</th><th>Exp 18s</th><th>±SE</th><th>PnL</th><th>Stale</th></tr></thead><tbody id="triggercmp"></tbody></table></div>
<p class="s" id="triggercmp-note"></p>
<h2>Bundle block-0 (syarat utama &gt;10%)</h2><div class="scroll"><table><thead><tr><th>Kelompok</th><th>Sinyal</th><th>n</th><th>WR</th><th>Exp 18s</th><th>±SE</th><th>PnL</th><th>Rata-rata bundle</th><th>Stale</th></tr></thead><tbody id="bundlecmp"></tbody></table></div>
<p class="s" id="bundlecmp-note"></p>
<p class="s">Exit 18s utama/order; 30s/60s pembanding shadow saja. Ekstrapolasi trade/hari dari waktu jalan sesi ini; sesi pendek sangat tidak stabil. Expectancy dan PnL sesudah biaya model, memakai harga trade terakhir — bukan quote yang bisa dieksekusi, slippage size sendiri belum dimodelkan.</p>
</details><details><summary>Kesiapan live &amp; filter</summary><h2>Kesiapan live</h2><section class="grid" id="live"></section>
<h2>Perbandingan filter (shadow paper)</h2><div class="scroll"><table><thead><tr><th>Kelompok</th><th>n</th><th>WR</th><th>Exp 18s</th><th>±SE</th><th>PnL</th><th>Stale</th></tr></thead><tbody id="filtercmp"></tbody></table></div>
<p class="s" id="filtercmp-note"></p>
</details><details><summary>Sinyal terbaru</summary><h2>Sinyal live terbaru</h2><section class="card" id="signals"></section>
</details><details id="prevwrap" style="display:none"><summary>Sesi sebelumnya (sebelum restart)</summary><div id="prev"></div>
<p class="s">Angka sesi sebelumnya hanya untuk konteks sesudah restart; tidak dicampur ke statistik sesi berjalan di atas.</p></details>
<div class="note" id="risknote"><strong>Pengungkapan risiko:</strong> hasil paper tidak menjamin hasil live. Memecoin sangat volatil; modal live dapat hilang seluruhnya. Angka kecil (n sedikit) belum bukti edge.</div>
</main>
<script>
let state=${init};
const fmt=(x,d=2)=>x==null||!isFinite(x)?'—':Number(x).toLocaleString('id-ID',{minimumFractionDigits:d,maximumFractionDigits:d});
const pct=x=>x==null?'—':fmt(x*100,1)+'%';
const signed=(x,suf='%')=>x==null||!Number.isFinite(x)?'—':(x>0?'+':'')+fmt(x,suf===' SOL'?4:2)+suf;
const cls=x=>x==null?'muted':x>=0?'pos':'neg';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function curve(points){
 if(!points||points.length<2)return '<p class="s muted">Kurva PnL menunggu exit tertutup.</p>';
 const ys=points.map(p=>p.pnl),min=Math.min(0,...ys),max=Math.max(0,...ys),rg=(max-min)||1;
 const pts=points.map((p,i)=>((i/(points.length-1))*100)+','+(58-((p.pnl-min)/rg)*52)).join(' ');
 const zero=58-((0-min)/rg)*52,last=ys[ys.length-1];
 const col=last>=0?'#0e9f8a':'#f2604c';
 return '<svg viewBox="0 0 100 64" preserveAspectRatio="none" aria-label="Kurva PnL paper kumulatif"><polygon fill="'+col+'" opacity="0.14" points="0,64 '+pts+' 100,64"/><line x1="0" x2="100" y1="'+zero+'" y2="'+zero+'" stroke="#c9d4e8"/><polyline fill="none" stroke="'+col+'" stroke-width="2.4" stroke-linejoin="round" points="'+pts+'"/></svg>';
}
function render(){
 const s=state,total=s.tiers.reduce((a,t)=>a+t.signals,0);
 document.getElementById('updated').textContent='terakhir '+new Date(s.updatedAt).toLocaleTimeString('id-ID');
 const lastAge=s.lastTradeAt?Math.max(0,Math.round((s.updatedAt-s.lastTradeAt)/1000)):null;
 document.getElementById('feed').textContent='Feed '+(s.endpoint||'—')+': '+fmt(s.notifications,0)+' notifikasi · '+fmt(s.trades,0)+' trade terparse'+(lastAge==null?' · belum ada trade masuk':' · trade terakhir '+lastAge+' dtk lalu');
 const wait=document.getElementById('waiting');
 if(total===0){wait.style.display='';wait.textContent=(s.notifications>0?'Screening berjalan ('+fmt(s.notifications,0)+' notifikasi masuk), menunggu sinyal pertama sesi ini. Token harus teramati ≥60 detik sesudah restart sebelum bisa jadi sinyal, jadi menit pertama memang kosong — ini bukan error dan tidak perlu restart lagi.':'Menunggu notifikasi pertama dari stream. Bila tetap nol lebih dari 1 menit, stream mungkin putus — cek log VPS.');}
 else wait.style.display='none';
 const PV=s.previousSession,pw=document.getElementById('prevwrap');
 if(PV&&PV.tiers&&PV.tiers.length){pw.style.display='';
  document.getElementById('prev').innerHTML='<p class="s">Sesi mulai '+new Date(PV.startedAt).toLocaleString('id-ID')+' · snapshot terakhir '+(PV.savedAt?new Date(PV.savedAt).toLocaleString('id-ID'):'—')+' · '+fmt(PV.notifications,0)+' notifikasi · '+fmt(PV.trades,0)+' trade</p>'
  +PV.tiers.map(t=>{const pp=t.paper||{},a=pp.exit30s||pp.exit33s||{},b=pp.exit60s||{},c=pp.exit18s||pp.exit20s||{};
   return '<div class="sig"><div><strong>'+t.name+'</strong><div class="s">'+fmt(t.signals,0)+' sinyal · exit utama n='+fmt(c.n,0)+' exp '+signed(c.expectancyNetPct)+' · exit pembanding n='+fmt(a.n,0)+' WR '+pct(a.wr)+' exp '+signed(a.expectancyNetPct)+' PnL '+signed(a.totalPnlSol,' SOL')+' · exit 60s n='+fmt(b.n,0)+' exp '+signed(b.expectancyNetPct)+'</div></div></div>';}).join('');
 } else pw.style.display='none';
 const up=Math.max(0,(s.updatedAt-s.startedAt)/1000);
 const t0=s.tiers[0]||{},rk=(s.live||{}).risk||{};
 const PB=(s.live||{}).paperBalance||{};
 const BAL=(s.live||{}).balance||{mode:'paper',sol:PB.balanceSol,startSol:PB.startSol,realizedPnlSol:PB.realizedPnlSol};
 const isLive=BAL.mode==='live'||((s.live||{}).readiness||{}).live===true;
 document.getElementById('subtitle').textContent='Tier awal5 · exit 18 detik · '+(isLive?'LIVE sesi ini':'paper sesi ini')+' (versi tes eliminasi)';
 const badge=document.getElementById('modebadge');
 badge.textContent=isLive?'LIVE — uang sungguhan, saldo wallet on-chain':'PAPER TRADING — bukan live, bukan janji profit';
 badge.style.background=isLive?'#f2604c':'#ffd166';badge.style.color=isLive?'#fff':'#5c3d00';
 document.getElementById('posheading').textContent='Posisi & trade terakhir (order '+(isLive?'live':'paper')+')';
 document.getElementById('risknote').innerHTML=isLive
  ?'<strong>Mode LIVE:</strong> saldo di atas adalah saldo SOL wallet on-chain (getBalance RPC, diperbarui berkala), bukan simulasi. PnL hari ini dari order bot sesi/hari ini; saldo wallet juga berubah oleh fee transaksi dan transfer di luar bot. Memecoin sangat volatil; modal dapat hilang seluruhnya.'
  :'<strong>Pengungkapan risiko:</strong> dashboard ini menampilkan simulasi paper untuk kalibrasi strategi. Hasil paper tidak menjamin hasil live. Memecoin sangat volatil; modal live dapat hilang seluruhnya. Angka kecil (n sedikit) belum bukti edge.';
 // Angka utama disederhanakan (permintaan user 2026-12-13): cukup
 // saldo, PnL hari ini, trade/posisi. PnL sinyal & expectancy ada di
 // Detail performa, tidak lagi di baris utama supaya tidak rancu
 // dengan PnL order.
 const balLabel=isLive?'Saldo wallet':'Saldo paper';
 const balValue=BAL.sol==null?(BAL.error?'gagal dibaca':(isLive&&!BAL.walletPublicKey?'wallet belum ada':'memuat…')):fmt(BAL.sol,4)+' SOL';
 const balSub=isLive
  ?('kas SOL on-chain (belum termasuk token terbuka) · '+(BAL.walletPublicKey?BAL.walletPublicKey.slice(0,8)+'…':'wallet')+(BAL.updatedAt?' · diperbarui '+fmt(BAL.ageSec,0)+' dtk lalu':'')+(BAL.error?' · error: '+BAL.error:''))
  :('modal acuan '+fmt(BAL.startSol,2)+' · PnL order sesi ini '+signed(BAL.realizedPnlSol,' SOL'));
 document.getElementById('kpis').innerHTML=[
  [balLabel,balValue,balSub],
  [isLive?'PnL hari ini':'PnL sejak restart','<span class="'+cls(rk.dailyPnlSol)+'">'+signed(rk.dailyPnlSol,' SOL')+'</span>','dari order '+(isLive?'live hari ini (WIB)':'paper sejak restart (reset tiap restart)')],
  [isLive?'Trade hari ini':'Trade sejak restart',fmt(rk.tradesToday,0),fmt(rk.openPositions,0)+' posisi terbuka · sesi '+(up<3600?fmt(up/60,1)+' mnt':fmt(up/3600,2)+' jam')+' · pid '+fmt(s.pid,0)]
 ].map(x=>'<article class="card"><div class="k">'+esc(x[0])+'</div><div class="v">'+x[1]+'</div><div class="s">'+esc(x[2])+'</div></article>').join('');
 document.getElementById('tiers').innerHTML=s.tiers.map(t=>{
  const a=t.paper.exit30s||{},b=t.paper.exit60s||{},c=t.paper.exit18s||{};
  const mt=t.cfg.minTrades??t.cfg.minTrades15,mn=t.cfg.minNetBuySol??t.cfg.minNetBuySol15,mb=t.cfg.minBuyShare??t.cfg.minBuyShare15,win=t.cfg.windowSec||15;
  const bg=t.bundleGate||{}; const bundleLine='<div class="s">bundle block-0 &gt;'+fmt(bg.minBundlePct??10,0)+'% syarat utama · kandidat '+fmt(bg.candidates,0)+' · lolos '+fmt(bg.accepted,0)+' · tertolak ≤'+fmt(bg.minBundlePct??10,0)+'% '+fmt(bg.rejectedLe10,0)+' / tidak terukur '+fmt(bg.rejectedUnmeasured,0)+'</div>';
  const cont=(t.filterStats?.rejectedNoContinuation?'<div class="s">tertolak tanpa aktivitas berlanjut '+fmt(t.filterStats.rejectedNoContinuation,0)+'</div>':'')+(t.filterStats?.rejectedMomentum?'<div class="s">tertolak spike momentum &gt;'+fmt(t.cfg.maxMomentumPct,0)+'%: '+fmt(t.filterStats.rejectedMomentum,0)+'</div>':'')+(t.filterStats?.rejectedUniqueBuyers?'<div class="s">tertolak buyer unik &lt;'+fmt(t.cfg.minUniqueBuyers,0)+': '+fmt(t.filterStats.rejectedUniqueBuyers,0)+'</div>':''); const filt=t.cfg.minObservedAgeSec?'<div class="s">umur teramati ≥'+t.cfg.minObservedAgeSec+' dtk · MC '+t.cfg.minMcSol+'–'+t.cfg.maxMcSol+' SOL · kandidat '+fmt(t.filterStats?.candidates,0)+' · tertolak umur '+fmt(t.filterStats?.rejectedAge,0)+' / MC '+fmt((t.filterStats?.rejectedMcLow||0)+(t.filterStats?.rejectedMcHigh||0),0)+'</div>':'';
  return '<article class="card tier"><h3>'+esc(t.name)+(t.shadow?' <span class="pill">shadow</span>':'')+'</h3><div class="s">≥'+mt+' trade · net buy ≥'+mn+' SOL · buy share ≥'+mb+(t.cfg.maxMomentumPct!=null?' · momentum ≤'+fmt(t.cfg.maxMomentumPct,0)+'%':'')+(t.cfg.minUniqueBuyers!=null?' · buyer unik ≥'+fmt(t.cfg.minUniqueBuyers,0):'')+' · bundle &gt;'+fmt(bg.minBundlePct??10,0)+'% / '+win+' dtk</div>'+filt+bundleLine+cont
  +'<div class="v">'+fmt(t.signals,0)+' <span class="s">sinyal</span></div><div class="s">'+fmt(t.uniqueMints,0)+' mint unik · '+fmt(t.open,0)+' terbuka · '+(t.signalsPerDay==null?'—':fmt(t.signalsPerDay,0))+' sinyal/hari*</div>'
  +curve(t.curve18)
  +'<div class="s">Exit 18s (utama): n='+fmt(c.n,0)+' · WR '+pct(c.wr)+' · exp <span class="'+cls(c.expectancyNetPct)+'">'+signed(c.expectancyNetPct)+'</span> · stale '+fmt(c.stale,0)+'</div>'
  +'<div class="s">Exit 30s (pembanding): n='+fmt(a.n,0)+' · WR '+pct(a.wr)+' · exp <span class="'+cls(a.expectancyNetPct)+'">'+signed(a.expectancyNetPct)+'</span></div>'
  +'<div class="s">Exit 60s: n='+fmt(b.n,0)+' · WR '+pct(b.wr)+' · exp <span class="'+cls(b.expectancyNetPct)+'">'+signed(b.expectancyNetPct)+'</span></div></article>';
 }).join('');
 document.getElementById('rows').innerHTML=s.tiers.map(t=>{const a=t.paper.exit30s||{},b=t.paper.exit60s||{},c=t.paper.exit18s||{};
  return '<tr><td>'+esc(t.name)+'</td><td>'+fmt(t.signals,0)+'</td><td>'+(t.signalsPerDay==null?'—':fmt(t.signalsPerDay,0))+'</td><td>'+pct(c.wr)+'</td><td class="'+cls(c.expectancyNetPct)+'">'+signed(c.expectancyNetPct)+'</td><td class="'+cls(c.totalPnlSol)+'">'+signed(c.totalPnlSol,' SOL')+'</td><td>'+pct(a.wr)+'</td><td class="'+cls(a.expectancyNetPct)+'">'+signed(a.expectancyNetPct)+'</td><td class="'+cls(a.totalPnlSol)+'">'+signed(a.totalPnlSol,' SOL')+'</td><td>'+pct(b.wr)+'</td><td class="'+cls(b.expectancyNetPct)+'">'+signed(b.expectancyNetPct)+'</td><td class="'+cls(b.totalPnlSol)+'">'+signed(b.totalPnlSol,' SOL')+'</td></tr>'}).join('');
 const TC=t0.triggerCompare||{};
 document.getElementById('triggercmp').innerHTML=(TC.buckets||[]).length?TC.buckets.map(b=>
  '<tr><td>'+esc(b.label)+'</td><td>'+fmt(b.signals,0)+'</td><td>'+fmt(b.n,0)+'</td><td>'+pct(b.wr)+'</td><td class="'+cls(b.expectancyNetPct)+'">'+signed(b.expectancyNetPct)+'</td><td>'+(b.seNetPct==null?'—':fmt(b.seNetPct,2))+'</td><td class="'+cls(b.totalPnlSol)+'">'+signed(b.totalPnlSol,' SOL')+'</td><td>'+fmt(b.stale,0)+'</td></tr>').join('')
  :'<tr><td colspan="8">Menunggu sinyal awal5 tertutup exit 18 dtk.</td></tr>';
 const BC=t0.bundleCompare||{};
 document.getElementById('bundlecmp').innerHTML=(BC.buckets||[]).length?BC.buckets.map(b=>
  '<tr><td>'+esc(b.label)+'</td><td>'+fmt(b.signals,0)+'</td><td>'+fmt(b.n,0)+'</td><td>'+pct(b.wr)+'</td><td class="'+cls(b.expectancyNetPct)+'">'+signed(b.expectancyNetPct)+'</td><td>'+(b.seNetPct==null?'—':fmt(b.seNetPct,2))+'</td><td class="'+cls(b.totalPnlSol)+'">'+signed(b.totalPnlSol,' SOL')+'</td><td>'+(b.avgBundlePct==null?'—':fmt(b.avgBundlePct,2)+'%')+'</td><td>'+fmt(b.stale,0)+'</td></tr>').join('')
  :'<tr><td colspan="9">Menunggu sinyal awal5 tertutup exit 18 dtk.</td></tr>';
 document.getElementById('bundlecmp-note').textContent='Bundle = persen supply dibeli dalam '+(BC.windowSec||1)+' detik pertama sesudah token dibuat (CreateEvent pump.fun teramati di stream), ala cek bundle trench.bot. Syarat utama sejak 2026-12-13: hanya bundle terukur >'+fmt(BC.minBundlePct??BC.maxBundlePct??10,0)+'% yang jadi sinyal; ≤'+fmt(BC.minBundlePct??BC.maxBundlePct??10,0)+'% dan tidak terukur (create tidak teramati) ditolak sebelum paper/order — jumlah tertolak ada di kartu tier, tabel ini hanya sinyal yang lolos gate. Populasi sinyal berubah dari sesi sebelum gate, angka tidak sebanding langsung. Dinilai exit '+(BC.exitSec||18)+' dtk sesudah biaya model. n kecil belum bukti.';
 document.getElementById('triggercmp-note').textContent='Momentum jendela 5 dtk ≤'+fmt(TC.maxMomentumPct,0)+'% kini syarat trigger utama (spike di atasnya ditolak sebelum sinyal, terhitung di kartu tier); buyer unik ≥'+fmt(TC.minUniqueBuyers,0)+' syarat trigger utama (tertolak di bawahnya terhitung di kartu tier). Dinilai exit '+(TC.exitSec||18)+' dtk sesudah biaya model. Kelompok tumpang tindih — bandingkan expectancy vs utama, bukan jumlahnya. n kecil belum bukti.';
 const OP=(s.live||{}).openPositions||[],CT=(s.live||{}).closedTrades||[];
 document.getElementById('openpos').innerHTML=OP.length?OP.map(p=>
  '<div class="sig"><div><div class="mint">' +esc(p.mint)+'</div><div class="s">open '+new Date(p.openedAt).toLocaleTimeString('id-ID')+' · umur '+fmt(p.ageSec,0)+' dtk · '+(p.sellExhausted?'SELL GAGAL TERUS — close manual di wallet':p.buyUnconfirmed?'buy belum terkonfirmasi, dicek berkala':p.exitPending?'exit tertunda, sell di-retry ('+fmt(p.sellAttempts,0)+'x)':'exit ±'+fmt(p.exitInSec,0)+' dtk lagi')+' · size '+fmt(p.sizeSol,2)+' SOL · MC '+fmt(p.entryMcSol,1)+' → '+fmt(p.currentMcSol,1)+' SOL'+(p.priceStale?' · harga terakhir stale/tidak diketahui':'')+(p.lastSellError?' · error sell terakhir: '+esc(p.lastSellError):'')+'</div></div><span class="pill '+cls(p.unrealizedNetPct)+'">'+signed(p.unrealizedNetPct)+' · '+signed(p.unrealizedPnlSol,' SOL')+'</span></div>').join('')
  :'<p class="s">Tidak ada posisi terbuka saat ini.</p>';
 document.getElementById('closedtrades').innerHTML=CT.length?CT.slice(0,10).map(p=>
  '<div class="sig"><div><div class="mint">' +esc(p.mint)+'</div><div class="s">close '+new Date(p.closedAt).toLocaleTimeString('id-ID')+' · hold '+fmt(p.holdSec,0)+' dtk · size '+fmt(p.sizeSol,2)+' SOL · MC '+fmt(p.entryMcSol,1)+' → '+fmt(p.exitMcSol,1)+' SOL'+(p.reason==='time_last_known'?' · harga terakhir (stale)':'')+(p.alreadyEmpty?' · saldo sudah kosong (alreadyEmpty)':'')+(p.buyExpired?' · buy tidak pernah mendarat, PnL 0':p.pnlModel&&p.pnlModel!=='actual_wallet_sol_delta'?' · PnL model, bukan fill aktual':'')+'</div></div><span class="pill '+cls(p.netPct)+'">'+signed(p.netPct)+' · '+signed(p.pnlSol,' SOL')+'</span></div>').join('')
  :'<p class="s">Belum ada trade close sesi ini.</p>';
 document.getElementById('balance-note').textContent=isLive
  ?'Saldo wallet = saldo SOL on-chain wallet bot (getBalance RPC, sinkron berkala ±10 dtk + sesudah order). Terbuka '+fmt(BAL.openExposureSol,2)+' SOL, unrealized model '+signed(BAL.unrealizedPnlSol,' SOL')+', PnL order tertutup kumulatif lintas restart '+signed(BAL.realizedPnlSol,' SOL')+' ('+fmt(BAL.closedTrades,0)+' trade terakhir ditampilkan). Saldo wallet tidak reset tiap restart.'
  :'Saldo paper = modal acuan '+fmt(PB.startSol,2)+' SOL + PnL order tertutup sesi ini ('+fmt(PB.closedTrades,0)+' trade, sesudah biaya model), hanya order lolos filter + risk — bukan PnL semua sinyal dan bukan saldo wallet. Terbuka '+fmt(PB.openExposureSol,2)+' SOL, unrealized '+signed(PB.unrealizedPnlSol,' SOL')+', ekuitas perkiraan '+fmt(PB.equitySol,4)+' SOL. Reset tiap restart.';
 const L=s.live||{},R=L.readiness||{},RK=L.risk||{},ST=L.stats||{};
 document.getElementById('live').innerHTML=[
  ['Mode',R.live?'LIVE':'PAPER','DRY_RUN '+(R.dryRun?'aktif':'mati')+' · route '+(R.route||'—')],
  ['Tier order',L.tier||'—','size '+fmt(L.sizeSol,2)+' SOL · exit '+fmt(L.exitSec,0)+' dtk'],
  ['Wallet',R.walletConfigured?'terkonfigurasi':'belum ada',R.walletConfigured?(R.walletPublicKey||'').slice(0,8)+'…':'isi SOLANA_PRIVATE_KEY di .env VPS'],
  ['Risk hari ini',signed(RK.dailyPnlSol,' SOL'),fmt(RK.tradesToday,0)+' trade · '+fmt(RK.openPositions,0)+' terbuka · kill '+(RK.killSwitch?'AKTIF':'off')],
  ['Filter',fmt(ST.filterPass,0)+' lolos',fmt(ST.filterReject,0)+' ditolak · '+fmt(ST.unverified,0)+' unverified ditolak · '+fmt(ST.candidates,0)+' kandidat'],
  ['Order',fmt(ST.orders,0),fmt(ST.exits,0)+' exit · '+fmt(ST.riskReject,0)+' risk-reject · '+fmt(ST.errors,0)+' error']
 ].map(x=>'<article class="card"><div class="k">'+x[0]+'</div><div class="v">'+x[1]+'</div><div class="s">'+x[2]+'</div></article>').join('');
 const FC=L.filterCompare||{};
 document.getElementById('filtercmp').innerHTML=(FC.buckets||[]).length?FC.buckets.map(b=>
  '<tr><td>'+esc(b.label)+'</td><td>'+fmt(b.n,0)+'</td><td>'+pct(b.wr)+'</td><td class="'+cls(b.expectancyNetPct)+'">'+signed(b.expectancyNetPct)+'</td><td>'+(b.seNetPct==null?'—':fmt(b.seNetPct,2))+'</td><td class="'+cls(b.totalPnlSol)+'">'+signed(b.totalPnlSol,' SOL')+'</td><td>'+fmt(b.stale,0)+'</td></tr>').join('')
  :'<tr><td colspan="7">Menunggu kandidat shadow tertutup (exit '+(FC.exitSec||18)+' dtk).</td></tr>';
 document.getElementById('filtercmp-note').textContent='Hasil paper tiap kandidat awal5 dari harga sinyal (filter RugCheck pra-hitung/cache, tidak memblokir entry; cache miss/unverified ditolak paper & live sama), lolos bersih maupun ditolak, sesudah biaya model; pending '+fmt(FC.pending,0)+' · tertutup '+fmt(FC.closed,0)+(FC.dropped?' · dibuang cap RAM '+fmt(FC.dropped,0):'')+'. Kandidat beralasan ganda dihitung di tiap alasan, jadi baris alasan tumpang tindih — bandingkan expectancy-nya, bukan jumlahnya. n kecil belum bukti.';
 document.getElementById('signals').innerHTML=s.recentSignals.length?s.recentSignals.slice(0,12).map(r=>{
  const w=r.features&&(r.features['w'+(r.windowSec||15)]||r.features.w15)||{};
  return '<div class="sig"><div><div class="mint">' +esc(r.mint)+'</div><div class="s">'+new Date(r.at).toLocaleTimeString('id-ID')+' · '+fmt(w.trades,0)+' trade · net buy '+fmt(w.netBuySol,2)+' SOL · buy share '+fmt(w.buyShare,2)+' · buyer unik '+fmt(w.uniqueBuyers,0)+(r.bundle&&r.bundle.measured?' · bundle '+fmt(r.bundle.bundlePct,2)+'% supply/1dtk':' · bundle tidak terukur')+'</div></div><span class="pill">' +esc(r.tier)+'</span></div>';
 }).join(''):'<p class="s">Belum ada sinyal sesi ini.</p>';
}
let lastOkAt=Date.now();
try{render();}catch(e){document.getElementById('updated').textContent='gagal render awal: '+e.message;}
async function poll(){
 try{
  const ctl=new AbortController();const to=setTimeout(()=>ctl.abort(),5000);
  const r=await fetch('/api/state?t='+Date.now(),{cache:'no-store',signal:ctl.signal});
  clearTimeout(to);
  if(!r.ok)throw new Error('http '+r.status);
  state=await r.json();render();lastOkAt=Date.now();
  setTimeout(poll,15000);
 }catch(e){
  const staleSec=Math.round((Date.now()-lastOkAt)/1000);
  document.getElementById('updated').textContent='gagal memuat data ('+e.message+'), data terakhir '+staleSec+' dtk lalu, mencoba lagi…';
  setTimeout(poll,3000);
 }
}
setTimeout(poll,15000);
</script></body></html>`;
}

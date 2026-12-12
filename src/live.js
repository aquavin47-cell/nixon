// Kesiapan live nixon-burst, DORMANT secara default.
// Paper adalah default mutlak: live hanya bila user sendiri mengeset
// DRY_RUN=false DAN LIVE_CONFIRM=... di .env VPS. Private key hanya
// dibaca dari env SOLANA_PRIVATE_KEY, tidak pernah dilog/dikirim.
// Eksekusi PumpPortal trade-local / Jupiter: transaksi dibangun pihak
// ketiga, DITANDATANGANI LOKAL di sini, dikirim RPC sendiri.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { base58 } from './burst-event.js';
import { dryRunPreview } from './pumpswap.js';

// MC SOL dari harga stream: supply pump.fun 1 miliar token, sama
// dengan hitungan mcSol di detector burst (priceSol * 1e9).
export function mcSolFromPrice(priceSol) {
  return priceSol ? +(priceSol * 1e9).toFixed(2) : null;
}

// Raw token -> string UI eksak (tanpa float): amount PumpPortal
// denominatedInSol=false adalah jumlah token UI, BUKAN raw.
export function formatTokenUiAmount(raw, decimals = 6) {
  const digits = BigInt(raw).toString().padStart(decimals + 1, '0');
  if (!decimals) return digits;
  const whole = digits.slice(0, -decimals);
  const frac = digits.slice(-decimals).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}
export function sellZeroBalanceError(mint) {
  const e = new Error(`sell ${mint}: saldo token wallet 0 (sudah kosong/terjual), tidak ada yang dijual`);
  e.code = 'sell_zero_balance'; e.sellZeroBalance = true;
  return e;
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58Decode(str) {
  let n = 0n;
  for (const c of String(str).trim()) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error('base58 tidak valid');
    n = n * 58n + BigInt(i);
  }
  let hex = n.toString(16); if (hex.length % 2) hex = '0' + hex;
  const body = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  let zeros = 0; while (str[zeros] === '1') zeros++;
  return Buffer.concat([Buffer.alloc(zeros), body]);
}

// Terima SOLANA_PRIVATE_KEY format base58 (64/32 byte) atau JSON array.
export function parseSecretKey(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  let buf;
  if (s.startsWith('[')) buf = Buffer.from(JSON.parse(s));
  else buf = base58Decode(s);
  if (buf.length === 64) return { seed: buf.subarray(0, 32), pubkeyBytes: buf.subarray(32) };
  if (buf.length === 32) return { seed: buf, pubkeyBytes: null };
  throw new Error(`panjang private key ${buf.length} byte, harus 32/64`);
}

export function walletFromEnv(env = process.env) {
  // BOT_WALLET_PRIVATE_KEY = nama lama di .env VPS user; terima
  // sebagai fallback supaya live tidak diam-diam paper.
  const parsed = parseSecretKey(env.SOLANA_PRIVATE_KEY || env.BOT_WALLET_PRIVATE_KEY);
  if (!parsed) return null;
  // PKCS8 DER prefix untuk Ed25519 seed.
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), parsed.seed]);
  const keyObject = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  const jwk = crypto.createPublicKey(keyObject).export({ format: 'jwk' });
  const pubkeyBytes = Buffer.from(jwk.x, 'base64url');
  if (parsed.pubkeyBytes && !parsed.pubkeyBytes.equals(pubkeyBytes))
    throw new Error('private key tidak cocok dengan pubkey di dalamnya');
  return {
    publicKey: base58(pubkeyBytes), pubkeyBytes,
    sign: msg => crypto.sign(null, msg, keyObject),
  };
}

function readCompactU16(buf, off) {
  let val = 0, shift = 0, i = off;
  for (;;) { const b = buf[i++]; val |= (b & 0x7f) << shift; if (!(b & 0x80)) break; shift += 7; }
  return { val, next: i };
}
// Tandatangani serialized transaction (legacy/v0) untuk signer kita.
export function signSerializedTx(bytes, wallet) {
  const buf = Buffer.from(bytes);
  const sigCount = readCompactU16(buf, 0);
  const msgOff = sigCount.next + sigCount.val * 64;
  let p = msgOff;
  if (buf[p] & 0x80) p++; // v0 prefix
  const numSigners = buf[p]; p += 3; // header
  const keyCount = readCompactU16(buf, p); p = keyCount.next;
  let signerIdx = -1;
  for (let i = 0; i < Math.min(numSigners, keyCount.val); i++)
    if (buf.subarray(p + i * 32, p + i * 32 + 32).equals(wallet.pubkeyBytes)) signerIdx = i;
  if (signerIdx < 0) throw new Error('wallet bukan signer transaksi ini');
  const sig = wallet.sign(buf.subarray(msgOff));
  sig.copy(buf, sigCount.next + signerIdx * 64);
  return buf;
}

export const LIVE_CONFIRM_PHRASE = 'SAYA_PAHAM_RISIKO_LIVE';
export function liveMode(env = process.env) {
  const dryRun = String(env.DRY_RUN ?? 'true').toLowerCase() !== 'false';
  const confirmed = env.LIVE_CONFIRM === LIVE_CONFIRM_PHRASE;
  return { dryRun, confirmed, live: !dryRun && confirmed };
}

// ---- Filter holder/dev/bundler/fee (data gratis) ----
// RugCheck publik tanpa key: holders, topHolders, creator+balance,
// insiderNetworks, mint/freeze authority, rugged, score.
// Bundler % ala GMGN tidak tersedia gratis: dipakai proksi jujur
// insiderNetworks RugCheck + konsentrasi buyer teratas dari stream.
// Fee: proksi global fee = volume teramati stream x tarif platform
// pump.fun ~1,25% (lower bound, priority/tips tidak terlihat).
export function summarizeRugCheck(report) {
  if (!report || typeof report !== 'object') return null;
  const known = report.knownAccounts || {};
  const isKnown = h => !!(known[h.owner] || known[h.address]);
  const holders = (report.topHolders || []).filter(h => !isKnown(h));
  const top10Pct = holders.slice(0, 10).reduce((a, h) => a + (h.pct || 0), 0);
  const supply = report.token?.supply;
  const devPct = supply && report.creatorBalance != null
    ? 100 * report.creatorBalance / supply : null;
  const insiderPct = (report.insiderNetworks || [])
    .reduce((a, n) => a + (n.tokenAmountPct || 0), 0);
  return {
    source: 'rugcheck-public',
    totalHolders: report.totalHolders ?? null,
    top10Pct: +top10Pct.toFixed(2),
    largestPct: holders.length ? +(holders[0].pct || 0).toFixed(2) : null,
    creator: report.creator || null,
    devPct: devPct == null ? null : +devPct.toFixed(3),
    insiderPct: +insiderPct.toFixed(2),
    insiderClusters: (report.insiderNetworks || []).length,
    mintAuthority: report.mintAuthority ?? null,
    freezeAuthority: report.freezeAuthority ?? null,
    rugged: !!report.rugged,
    scoreNormalised: report.score_normalised ?? null,
  };
}

export async function fetchRugCheck(mint, fetchFn = fetch, timeoutMs = 4000) {
  // Latensi RugCheck publik terukur 0,9-1,6 dtk (2026-12-13): timeout
  // lama 1,5 dtk membuat banyak prefetch gagal -> null -> kandidat live
  // ditolak unverified. Prefetch di latar, jadi timeout longgar aman;
  // timer unref supaya tidak menahan proses/test.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs); timer.unref?.();
  try {
    const r = await fetchFn(`https://api.rugcheck.xyz/v1/tokens/${mint}/report`, {
      headers: { accept: 'application/json' }, signal: ctrl.signal,
    });
    if (!r.ok) { const e = new Error(`rugcheck http ${r.status}`); e.status = r.status; throw e; }
    return summarizeRugCheck(await r.json());
  } finally { clearTimeout(timer); }
}

export const DEFAULT_FILTERS = {
  minHolders: 30, maxTop10Pct: 30, maxLargestPct: 10, maxDevPct: 1,
  maxInsiderPct: 10, maxTop3BuyerShare: 0.6, minFeeMcRatio: 0.002,
  maxScoreNormalised: 50, requireAuthoritiesRenounced: true,
};
// stream: {cumVolumeSol, mcSol, top3BuyerShare}
// Hasil: {pass, unverified:[], reasons:[], metrics}
export function evaluateFilters(enrich, stream = {}, cfg = {}) {
  const f = { ...DEFAULT_FILTERS, ...cfg };
  const reasons = [], unverified = [];
  const estFeeSol = stream.cumVolumeSol != null ? stream.cumVolumeSol * 0.0125 : null;
  const feeMcRatio = estFeeSol != null && stream.mcSol ? estFeeSol / stream.mcSol : null;
  const metrics = { ...(enrich || {}), estFeeSol, feeMcRatio,
    top3BuyerShare: stream.top3BuyerShare ?? null, cumVolumeSol: stream.cumVolumeSol ?? null };
  if (!enrich) unverified.push('rugcheck_tidak_tersedia');
  else {
    if (enrich.rugged) reasons.push('rugged');
    // Holders token fresh sering belum terindeks RugCheck (0/rendah):
    // dilonggarkan dari hard-reject >=100 menjadi unverified di bawah
    // minHolders (default 30). Paper jalan berlabel unverified; live
    // tetap fail-closed karena unverified ditolak di LiveEngine.
    // Top10/largest hanya dinilai bila holders cukup terindeks,
    // kalau tidak angkanya tidak mewakili distribusi sebenarnya.
    const holdersIndexed = enrich.totalHolders >= f.minHolders;
    if (!enrich.totalHolders) unverified.push('holders_belum_terindeks');
    else if (!holdersIndexed) unverified.push(`holders_rendah_${enrich.totalHolders}<${f.minHolders}_belum_terindeks`);
    if (holdersIndexed && enrich.top10Pct > f.maxTop10Pct) reasons.push(`top10_${enrich.top10Pct}%>${f.maxTop10Pct}%`);
    if (holdersIndexed && enrich.largestPct == null) unverified.push('largest_belum_terindeks');
    else if (holdersIndexed && enrich.largestPct > f.maxLargestPct) reasons.push(`largest_${enrich.largestPct}%>${f.maxLargestPct}%`);
    if (!holdersIndexed) unverified.push('top10_belum_terindeks');
    if (enrich.devPct == null) unverified.push('dev_pct');
    else if (enrich.devPct > f.maxDevPct) reasons.push(`dev_${enrich.devPct}%>${f.maxDevPct}%`);
    if (enrich.insiderPct > f.maxInsiderPct) reasons.push(`insider_${enrich.insiderPct}%>${f.maxInsiderPct}%`);
    if (f.requireAuthoritiesRenounced && (enrich.mintAuthority || enrich.freezeAuthority))
      reasons.push('mint/freeze_authority_aktif');
    if (enrich.scoreNormalised == null) unverified.push('score_belum_terindeks');
    else if (enrich.scoreNormalised > f.maxScoreNormalised)
      reasons.push(`score_${enrich.scoreNormalised}>${f.maxScoreNormalised}`);
  }
  if (stream.top3BuyerShare == null) unverified.push('bundler_proxy');
  else if (stream.top3BuyerShare > f.maxTop3BuyerShare)
    reasons.push(`top3_buyer_share_${stream.top3BuyerShare}>${f.maxTop3BuyerShare}`);
  if (feeMcRatio == null) unverified.push('fee_proxy');
  else if (feeMcRatio < f.minFeeMcRatio) reasons.push(`fee_mc_ratio_${feeMcRatio.toFixed(4)}<${f.minFeeMcRatio}`);
  return { pass: reasons.length === 0, unverified, reasons, metrics };
}

// ---- Risk guard + kill switch ----
export function wibDay(now = Date.now()) {
  return new Date(now + 7 * 3600e3).toISOString().slice(0, 10);
}
export class RiskGuard {
  constructor(cfg = {}, killCheck = () => false) {
    this.cfg = {
      sizeSol: 0.1, maxSizeSol: 0.25, maxOpenPositions: 3,
      maxTradesPerDay: 50, dailyLossLimitSol: 0.2, dailyProfitTargetSol: 1,
      maxConsecutiveLosses: 5, cooldownAfterLossesSec: 1800, ...cfg,
    };
    this.killCheck = killCheck;
    this.day = wibDay(); this.dailyPnlSol = 0; this.tradesToday = 0;
    this.open = new Map(); this.consecutiveLosses = 0; this.cooldownUntil = 0;
  }
  _rollDay(now) {
    const d = wibDay(now);
    if (d !== this.day) { this.day = d; this.dailyPnlSol = 0; this.tradesToday = 0; }
  }
  canOpen(mint, sizeSol, now = Date.now()) {
    this._rollDay(now);
    const reasons = [];
    if (this.killCheck()) reasons.push('kill_switch_aktif');
    if (sizeSol > this.cfg.maxSizeSol) reasons.push(`size_${sizeSol}>maks_${this.cfg.maxSizeSol}`);
    if (this.open.size >= this.cfg.maxOpenPositions) reasons.push('posisi_terbuka_penuh');
    if (this.open.has(mint)) reasons.push('mint_sudah_terbuka');
    if (this.tradesToday >= this.cfg.maxTradesPerDay) reasons.push('batas_trade_harian');
    if (this.dailyPnlSol <= -this.cfg.dailyLossLimitSol) reasons.push('batas_rugi_harian_tercapai');
    if (this.cfg.dailyProfitTargetSol > 0 && this.dailyPnlSol >= this.cfg.dailyProfitTargetSol)
      reasons.push('target_profit_harian_tercapai');
    if (now < this.cooldownUntil) reasons.push('cooldown_rugi_beruntun');
    return { ok: reasons.length === 0, reasons };
  }
  recordOpen(mint, sizeSol, now = Date.now()) {
    this._rollDay(now);
    this.open.set(mint, { sizeSol, at: now }); this.tradesToday++;
  }
  // Batalkan reservasi slot (buy gagal sebelum posisi terbuka):
  // slot + hitungan harian dikembalikan, PnL tidak disentuh.
  cancelOpen(mint) {
    if (this.open.delete(mint)) this.tradesToday = Math.max(0, this.tradesToday - 1);
  }
  recordClose(mint, pnlSol, now = Date.now()) {
    this._rollDay(now);
    this.open.delete(mint); this.dailyPnlSol += pnlSol;
    if (pnlSol < 0) {
      this.consecutiveLosses++;
      if (this.consecutiveLosses >= this.cfg.maxConsecutiveLosses)
        this.cooldownUntil = now + this.cfg.cooldownAfterLossesSec * 1000;
    } else this.consecutiveLosses = 0;
  }
  state(now = Date.now()) {
    this._rollDay(now);
    return {
      dayWib: this.day, dailyPnlSol: +this.dailyPnlSol.toFixed(6),
      tradesToday: this.tradesToday, openPositions: this.open.size,
      consecutiveLosses: this.consecutiveLosses,
      cooldownUntil: this.cooldownUntil || null,
      killSwitch: !!this.killCheck(), cfg: this.cfg,
    };
  }
}
export function killSwitchActive(env, killFile) {
  if (String(env.NIXON_KILL_SWITCH || '') === '1') return true;
  try { return !!killFile && fs.existsSync(killFile); } catch { return false; }
}

// ---- Eksekusi dormant: PumpPortal local / Jupiter ----
export class Executor {
  constructor({ env = process.env, cfg = {}, fetchFn = fetch, rpcUrl = null } = {}) {
    this.env = env; this.fetchFn = fetchFn;
    this.cfg = { route: 'pumpportal', slippagePct: 15, priorityFeeSol: 0.0005,
      // Konfirmasi on-chain sesudah send: signature terkirim belum
      // berarti sukses (slippage/blockhash bisa gagal sesudahnya).
      confirmTimeoutMs: 20000, confirmPollMs: 700, ...cfg };
    this.mode = liveMode(env);
    // SOLANA_RPC_URLS (jamak, nama lama .env user): ambil yang pertama.
    const rpcList = String(env.SOLANA_RPC_URLS || '').split(/[,\s]+/).filter(Boolean);
    this.rpcUrl = rpcUrl || env.SOLANA_RPC_URL || rpcList[0]
      || (env.HELIUS_API_KEY ? `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}` : 'https://api.mainnet-beta.solana.com');
    this._wallet = undefined;
    // Saldo wallet on-chain (hanya mode LIVE): cache hasil getBalance
    // RPC, diperbarui berkala + sesudah order, supaya Mini App sinkron
    // dengan wallet sungguhan. Paper tidak pernah fetch saldo ini.
    this.walletBalance = { sol: null, lamports: null, at: null, error: null };
    this._balanceInFlight = null;
  }
  wallet() {
    if (this._wallet === undefined) {
      try { this._wallet = walletFromEnv(this.env); }
      catch (e) { this._wallet = null; this.walletError = e.message; }
    }
    return this._wallet;
  }
  readiness() {
    const w = this.wallet();
    return {
      dryRun: this.mode.dryRun, liveConfirmed: this.mode.confirmed, live: this.mode.live,
      route: this.cfg.route, walletConfigured: !!w,
      walletPublicKey: w ? w.publicKey : null,
      walletError: this.walletError || null,
      walletBalanceSol: this.walletBalance.sol,
      walletBalanceAt: this.walletBalance.at,
      walletBalanceError: this.walletBalance.error,
      rpc: this.rpcUrl.replace(/api-key=[^&]+/, 'api-key=***'),
    };
  }
  // Baca saldo SOL wallet dari RPC (getBalance, commitment confirmed).
  // Hanya mode LIVE + wallet terkonfigurasi; paper mengembalikan cache
  // kosong tanpa menyentuh network. Gagal: pertahankan angka terakhir
  // + catat error, jangan tampilkan angka karangan.
  async refreshWalletBalance() {
    if (!this.mode.live || !this.wallet()) return this.walletBalance;
    if (this._balanceInFlight) return this._balanceInFlight;
    this._balanceInFlight = (async () => {
      try {
        const r = await this.fetchFn(this.rpcUrl, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance',
            params: [this.wallet().publicKey, { commitment: 'confirmed' }] }),
          signal: AbortSignal.timeout(10000),
        });
        const j = await r.json();
        if (j.error) throw new Error(`rpc getBalance: ${j.error.message || JSON.stringify(j.error)}`);
        const lamports = j?.result?.value;
        if (typeof lamports !== 'number') throw new Error('rpc getBalance: hasil tidak valid');
        this.walletBalance = { sol: +(lamports / 1e9).toFixed(9), lamports, at: Date.now(), error: null };
      } catch (e) {
        this.walletBalance = { ...this.walletBalance, error: String(e.message || e).slice(0, 200) };
      } finally { this._balanceInFlight = null; }
      return this.walletBalance;
    })();
    return this._balanceInFlight;
  }
  // Picu refresh bila cache basi (dipanggil state()/poll Mini App);
  // tidak menunggu hasil, angka tampil dari cache terakhir + umur.
  maybeRefreshWalletBalance(maxAgeMs = 10000) {
    if (!this.mode.live || !this.wallet()) return;
    if (!this.walletBalance.at || Date.now() - this.walletBalance.at > maxAgeMs)
      this.refreshWalletBalance().catch(() => {});
  }
  async _rpc(method, params, timeoutMs = 10000) {
    const r = await this.fetchFn(this.rpcUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json();
    if (j.error) throw new Error(`rpc ${method}: ${j.error.message || JSON.stringify(j.error)}`);
    return j.result;
  }
  // Tunggu status signature: confirmed/finalized = sukses, err =
  // gagal definitif di chain, timeout = belum diketahui (jangan
  // kirim ulang membabi buta: tx pertama bisa saja mendarat).
  async confirmSignature(signature, { timeoutMs = null, pollMs = null } = {}) {
    const deadline = Date.now() + (timeoutMs ?? this.cfg.confirmTimeoutMs ?? 20000);
    const poll = pollMs ?? this.cfg.confirmPollMs ?? 700;
    let lastError = null;
    for (;;) {
      try {
        const res = await this._rpc('getSignatureStatuses',
          [[signature], { searchTransactionHistory: true }], 10000);
        const st = res?.value?.[0];
        if (st?.err) return { status: 'failed', err: st.err, slot: st.slot ?? null };
        if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized'))
          return { status: 'confirmed', confirmationStatus: st.confirmationStatus, slot: st.slot ?? null };
      } catch (e) { lastError = String(e.message || e).slice(0, 200); }
      if (Date.now() >= deadline) return { status: 'timeout', lastError };
      await new Promise(r => setTimeout(r, Math.min(poll, Math.max(0, deadline - Date.now()))));
    }
  }
  // Delta SOL wallet dari tx terkonfirmasi (meta pre/post balance
  // fee payer = wallet kita): PnL nyata termasuk fee/rent, bukan
  // model harga stream. null bila tidak terbaca.
  async txSolDelta(signature) {
    const pub = this.wallet()?.publicKey;
    if (!pub || !signature) return null;
    for (let i = 0; i < 3; i++) {
      try {
        const tx = await this._rpc('getTransaction',
          [signature, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], 10000);
        const keys = tx?.transaction?.message?.accountKeys || [];
        const idx = keys.findIndex(k => (typeof k === 'string' ? k : k.pubkey) === pub);
        const pre = tx?.meta?.preBalances?.[idx], post = tx?.meta?.postBalances?.[idx];
        if (idx >= 0 && typeof pre === 'number' && typeof post === 'number')
          return +((post - pre) / 1e9).toFixed(9);
      } catch { /* coba lagi */ }
      if (i < 2) await new Promise(r => setTimeout(r, 500));
    }
    return null;
  }
  // Saldo token sebenarnya di wallet (raw + desimal). Sell WAJIB
  // memakai ini, bukan estimasi harga entry dan bukan "100%" yang
  // di-resolve PumpPortal terhadap saldo yang bisa sudah nol
  // (error pump.fun 6022/0x1786 SellZeroAmount, live 2026-12-13:
  // dua posisi saldo wallet-nya memang 0, retry 5x+sweep mengulang
  // error yang sama selamanya).
  async tokenBalance(mint) {
    const res = await this._rpc('getTokenAccountsByOwner',
      [this.wallet().publicKey, { mint },
        { encoding: 'jsonParsed', commitment: 'confirmed' }], 10000);
    let total = 0n, decimals = null;
    for (const a of res?.value || []) {
      const ta = a?.account?.data?.parsed?.info?.tokenAmount;
      if (ta?.amount != null) total += BigInt(ta.amount);
      if (ta?.decimals != null) decimals = ta.decimals;
    }
    return { raw: total, decimals: decimals ?? 6 };
  }
  async tokenBalanceRaw(mint) { return (await this.tokenBalance(mint)).raw; }
  async _sendSigned(txBytes) {
    const signed = signSerializedTx(txBytes, this.wallet());
    // Signature diketahui lokal SEBELUM kirim (signature pertama tx):
    // bila respons RPC hilang/timeout, status tetap bisa dicek dan
    // tx tidak dikirim ulang membabi buta (anti dobel buy/sell).
    const sigCount = readCompactU16(signed, 0);
    const signature = base58(signed.subarray(sigCount.next, sigCount.next + 64));
    let j;
    try {
      const r = await this.fetchFn(this.rpcUrl, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction',
          params: [signed.toString('base64'), { encoding: 'base64', skipPreflight: false, maxRetries: 3 }] }),
        signal: AbortSignal.timeout(15000),
      });
      j = await r.json();
    } catch (e) {
      // Respons hilang: tx mungkin mendarat. Cek status signature
      // lokal; hanya timeout yang diteruskan sebagai belum diketahui.
      const conf = await this.confirmSignature(signature);
      if (conf.status === 'confirmed') return { signature, confirmation: 'confirmed' };
      if (conf.status === 'failed') {
        const err = new Error(`tx gagal on-chain: ${JSON.stringify(conf.err)}`);
        err.signature = signature; err.txFailed = true; throw err;
      }
      return { signature, confirmation: 'timeout', sendError: String(e.message || e).slice(0, 200) };
    }
    if (j.error) {
      // Error RPC bisa berarti preflight gagal (tidak mendarat) atau
      // tx sudah diproses. Verifikasi singkat sebelum menyimpulkan.
      const conf = await this.confirmSignature(signature, { timeoutMs: 3000 });
      if (conf.status === 'confirmed') return { signature, confirmation: 'confirmed' };
      const err = new Error(`rpc send: ${j.error.message || JSON.stringify(j.error)}`);
      err.signature = signature; throw err;
    }
    return { signature: j.result || signature, confirmation: null };
  }
  async _pumpportal(action, mint, amount, denominatedInSol, slippagePct = null) {
    const r = await this.fetchFn('https://pumpportal.fun/api/trade-local', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        publicKey: this.wallet().publicKey, action, mint, amount,
        denominatedInSol: denominatedInSol ? 'true' : 'false',
        slippage: slippagePct ?? this.cfg.slippagePct,
        priorityFee: this.cfg.priorityFeeSol,
        // Sell 'auto': token bisa sudah migrasi ke PumpSwap dalam
        // 20 dtk hold; pool 'pump' memaksa bonding curve yang sudah
        // tutup. Buy tetap 'pump' (universe bonding curve).
        pool: action === 'sell' ? 'auto' : 'pump',
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`pumpportal http ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return this._sendSigned(Buffer.from(await r.arrayBuffer()));
  }
  async _jupiter(action, mint, amountSol, tokenAmountRaw, slippagePct = null) {
    const SOL = 'So11111111111111111111111111111111111111112';
    const inputMint = action === 'buy' ? SOL : mint;
    const outputMint = action === 'buy' ? mint : SOL;
    let amt;
    if (action === 'buy') amt = Math.round(amountSol * 1e9);
    else {
      // Sell jumlah saldo sebenarnya, bukan estimasi harga entry.
      const bal = await this.tokenBalanceRaw(mint).catch(() => null);
      amt = bal != null && bal > 0n ? Number(bal) : Math.round(tokenAmountRaw);
      if (!(amt > 0)) throw sellZeroBalanceError(mint);
    }
    const q = await this.fetchFn(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amt}&slippageBps=${Math.round((slippagePct ?? this.cfg.slippagePct) * 100)}`,
      { signal: AbortSignal.timeout(15000) });
    if (!q.ok) throw new Error(`jupiter quote http ${q.status}`);
    const quote = await q.json();
    const s = await this.fetchFn('https://lite-api.jup.ag/swap/v1/swap', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: this.wallet().publicKey, wrapAndUnwrapSol: true }),
      signal: AbortSignal.timeout(15000),
    });
    if (!s.ok) throw new Error(`jupiter swap http ${s.status}`);
    const { swapTransaction } = await s.json();
    return this._sendSigned(Buffer.from(swapTransaction, 'base64'));
  }
  // amount: buy = SOL; sell = persen string (pumpportal) / token raw (jupiter)
  async execute(action, mint, { amountSol = null, tokenAmountRaw = null, slippagePct = null } = {}) {
    if (!this.mode.live)
      return { simulated: true, dryRun: this.mode.dryRun, route: this.cfg.route, action, mint, amountSol };
    if (!this.wallet()) throw new Error('live tapi SOLANA_PRIVATE_KEY tidak ada/tidak valid di env');
    let sellAmount = null, sellBalanceRaw = null;
    if (action === 'sell' && this.cfg.route !== 'jupiter') {
      // Baca saldo nyata dulu: nol = berhenti (bukan kirim sell 0
      // yang pasti gagal 0x1786); >0 = amount UI eksak dari saldo,
      // bukan "100%". RPC gagal baca: fallback "100%" lama.
      const bal = await this.tokenBalance(mint).catch(() => null);
      if (bal) {
        if (bal.raw <= 0n) throw sellZeroBalanceError(mint);
        sellBalanceRaw = bal.raw.toString();
        sellAmount = formatTokenUiAmount(bal.raw, bal.decimals);
      }
    }
    const sent = this.cfg.route === 'jupiter'
      ? await this._jupiter(action, mint, amountSol, tokenAmountRaw, slippagePct)
      : await this._pumpportal(action, mint,
          action === 'buy' ? amountSol : (sellAmount ?? '100%'),
          action === 'buy', slippagePct);
    const signature = sent?.signature || null;
    if (!signature) throw new Error(`${action} live terkirim tanpa signature`);
    // Konfirmasi on-chain: tx gagal (slippage/blockhash) = error,
    // bukan posisi/order sukses. Timeout diteruskan berlabel supaya
    // pemanggil tidak mengirim ulang (tx bisa mendarat belakangan).
    let confirmation = sent.confirmation || null;
    if (!confirmation) {
      const conf = await this.confirmSignature(signature);
      if (conf.status === 'failed') {
        const err = new Error(`tx ${action} gagal on-chain: ${JSON.stringify(conf.err)}`);
        err.signature = signature; err.txFailed = true; throw err;
      }
      confirmation = conf.status;
    }
    const solDelta = confirmation === 'confirmed'
      ? await this.txSolDelta(signature).catch(() => null) : null;
    return { simulated: false, route: this.cfg.route, action, mint, amountSol,
      sellAmount, sellBalanceRaw, slippagePct: slippagePct ?? this.cfg.slippagePct,
      signature, confirmation, solDelta,
      ...(sent.sendError ? { sendError: sent.sendError } : {}) };
  }
}


// ---- Perbandingan filter (shadow paper, hemat RAM) ----
// Setiap kandidat tier terpilih dinilai hasil paper exitSec dari harga
// saat keputusan filter, LOLOS maupun DITOLAK, supaya terlihat filter
// mana membuang pemenang. Di RAM hanya pending terbatas + agregat per
// kelompok/alasan (tanpa riwayat per kandidat); detail tiap kandidat
// ditulis ke log disk saat shadow exit tertutup.
export function filterReasonKey(reason) {
  const r = String(reason || '');
  if (r.startsWith('dev_')) return 'dev';
  if (r.startsWith('top10_')) return 'top10';
  if (r.startsWith('largest_')) return 'largest';
  if (r.startsWith('insider_')) return 'insider';
  if (r.startsWith('score_')) return 'score';
  if (r.startsWith('top3_buyer_share_')) return 'top3_buyer_share';
  if (r.startsWith('fee_mc_ratio_')) return 'fee_mc_ratio';
  if (r.startsWith('holders_rendah_')) return 'holders_rendah';
  return r.replace(/_[0-9][^_]*$/, '').slice(0, 48) || 'lainnya';
}
const COMPARE_LABELS = {
  semua_kandidat: 'Semua kandidat', lolos_filter: 'Lolos filter',
  lolos_bersih: 'Lolos bersih', lolos_unverified: 'Lolos unverified',
  ditolak_filter: 'Ditolak filter', order_dibuka: 'Order dibuka',
  lolos_tidak_order: 'Lolos, tidak order (risk/error)',
};
export class FilterComparison {
  constructor(cfg = {}, onClose = () => {}) {
    this.cfg = { exitSec: 20, sizeSol: 0.1, roundTripCostPct: 3,
      maxPending: 500, exitGraceSec: 10, stalePriceAgeSec: 10, ...cfg };
    this.onClose = onClose;
    this.pending = new Map(); // id -> kandidat shadow (kecil, terbatas)
    this.buckets = new Map(); // key -> agregat saja
    this.seq = 0; this.dropped = 0; this.invalid = 0; this.closed = 0;
  }
  _bucket(key, label) {
    if (!this.buckets.has(key)) this.buckets.set(key, {
      key, label: label || COMPARE_LABELS[key] || key,
      n: 0, wins: 0, sumNet: 0, sumNetSq: 0, sumPnl: 0, stale: 0 });
    return this.buckets.get(key);
  }
  start({ mint, at = Date.now(), entryPriceSol, pass, reasons = [], unverified = [] }) {
    if (!mint || !(entryPriceSol > 0)) { this.invalid++; return null; }
    while (this.pending.size >= this.cfg.maxPending) {
      this.pending.delete(this.pending.keys().next().value); this.dropped++;
    }
    const cand = { id: ++this.seq, mint, openedAt: at, entryPriceSol,
      lastPriceSol: entryPriceSol, lastTradeAt: at,
      pass: !!pass, reasons: [...reasons], unverified: [...unverified],
      riskReasons: [], ordered: false, orderError: false };
    this.pending.set(cand.id, cand);
    return cand;
  }
  _keys(c) {
    const keys = [['semua_kandidat']];
    if (c.pass) {
      keys.push(['lolos_filter']);
      keys.push([c.unverified.length ? 'lolos_unverified' : 'lolos_bersih']);
      keys.push([c.ordered ? 'order_dibuka' : 'lolos_tidak_order']);
    } else keys.push(['ditolak_filter']);
    for (const r of new Set(c.reasons.map(filterReasonKey)))
      keys.push([`alasan:${r}`, `Ditolak: ${r}`]);
    for (const u of new Set(c.unverified.map(filterReasonKey)))
      keys.push([`unverified:${u}`, `Unverified: ${u}`]);
    for (const r of new Set(c.riskReasons.map(filterReasonKey)))
      keys.push([`risk:${r}`, `Risk: ${r}`]);
    return keys;
  }
  _close(cand, priceSol, priceAt, now, reason) {
    if (!this.pending.delete(cand.id)) return null;
    const grossPct = (priceSol / cand.entryPriceSol - 1) * 100;
    const netPct = +(grossPct - this.cfg.roundTripCostPct).toFixed(3);
    const pnlSol = +(this.cfg.sizeSol * netPct / 100).toFixed(6);
    const deadline = cand.openedAt + this.cfg.exitSec * 1000;
    const stale = (deadline - priceAt) / 1000 > this.cfg.stalePriceAgeSec;
    for (const [key, label] of this._keys(cand)) {
      const b = this._bucket(key, label);
      b.n++; b.sumNet += netPct; b.sumNetSq += netPct * netPct;
      b.sumPnl += pnlSol; if (netPct > 0) b.wins++; if (stale) b.stale++;
    }
    this.closed++;
    const rec = { mint: cand.mint, decision: cand.pass ? 'lolos_filter' : 'ditolak_filter',
      ordered: cand.ordered, reasons: cand.reasons, unverified: cand.unverified,
      riskReasons: cand.riskReasons, entryPriceSol: cand.entryPriceSol,
      exitPriceSol: priceSol, holdSec: +((priceAt - cand.openedAt) / 1000).toFixed(1),
      exitReason: reason, grossPct: +grossPct.toFixed(3), netPct, pnlSol,
      sizeSol: this.cfg.sizeSol, stale,
      pnlModel: 'shadow_paper_decision_price_cost_model_not_actual_fill' };
    this.onClose(rec);
    return rec;
  }
  onTrade(trade, now = Date.now()) {
    if (!trade.priceSol) return;
    for (const cand of [...this.pending.values()]) {
      if (cand.mint !== trade.mint || now <= cand.openedAt) continue;
      cand.lastPriceSol = trade.priceSol; cand.lastTradeAt = now;
      if (now - cand.openedAt >= this.cfg.exitSec * 1000)
        this._close(cand, trade.priceSol, now, now, 'time');
    }
  }
  sweep(now = Date.now()) {
    for (const cand of [...this.pending.values()]) {
      if (now - cand.openedAt >= (this.cfg.exitSec + this.cfg.exitGraceSec) * 1000)
        this._close(cand, cand.lastPriceSol, cand.lastTradeAt, now, 'time_last_known');
    }
  }
  state() {
    const order = ['semua_kandidat', 'lolos_filter', 'lolos_bersih',
      'lolos_unverified', 'ditolak_filter', 'order_dibuka', 'lolos_tidak_order'];
    const rank = k => { const i = order.indexOf(k); return i < 0 ? 99 : i; };
    const buckets = [...this.buckets.values()]
      .sort((a, b) => rank(a.key) - rank(b.key) || b.n - a.n)
      .map(b => {
        const exp = b.n ? b.sumNet / b.n : null;
        const variance = b.n > 1 ? Math.max(0, (b.sumNetSq - b.n * exp * exp) / (b.n - 1)) : null;
        return { key: b.key, label: b.label, n: b.n,
          wr: b.n ? +(b.wins / b.n).toFixed(3) : null,
          expectancyNetPct: exp == null ? null : +exp.toFixed(3),
          seNetPct: variance == null ? null : +(Math.sqrt(variance / b.n)).toFixed(3),
          totalPnlSol: +b.sumPnl.toFixed(6), stale: b.stale };
      });
    return { exitSec: this.cfg.exitSec, sizeSol: this.cfg.sizeSol,
      roundTripCostPct: this.cfg.roundTripCostPct,
      pending: this.pending.size, closed: this.closed,
      dropped: this.dropped, invalid: this.invalid, buckets,
      note: 'Shadow paper tiap kandidat dari harga keputusan filter; kandidat beralasan ganda dihitung di tiap alasan (tumpang tindih).' };
  }
}

// ---- Mesin kandidat: sinyal tier terpilih -> filter -> risk -> order
// -> exit mekanis. Di paper semua dicatat sebagai order simulasi;
// filter gagal = tidak order; unverified = paper boleh, live ditolak.
export class LiveEngine {
  constructor({ cfg = {}, env = process.env, log = () => {}, fetchFn = fetch, killFile = null, enrichmentEnabled = true } = {}) {
    this.cfg = {
      tier: 'awal5', sizeSol: 0.1, exitSec: 20, tpPct: null, slPct: null,
      // Versi tes eliminasi 2026-12-12: filter RugCheck pra-hitung/
      // cache, TIDAK memblokir entry (gap harga sinyal->keputusan
      // -2,68pp sesi 4,71 jam). Cache miss paper = unverified jalan
      // berlabel; live tetap fail-closed ditolak.
      filterNonBlocking: true, prefetchMaxInFlight: 6, prefetchMaxQueue: 300,
      // TTL cache dibedakan: lengkap 60dtk, belum terindeks 8dtk,
      // gagal/null 5dtk (dulu semua 60dtk: satu timeout mengunci mint
      // semenit tanpa retry). Refresh-ahead: cache lengkap umur
      // >=40dtk diperbarui di latar sambil tetap dilayani.
      enrichIncompleteCacheSec: 8, enrichFailCacheSec: 5,
      enrichRefreshAfterSec: 40, prefetchRateLimitPauseSec: 15,
      // Sell live WAJIB terkirim (bug 2026-12-13: order_exit
      // order:null 4/5, posisi tertinggal di wallet). Retry dengan
      // backoff; catatan posisi TIDAK ditutup sebelum ada signature
      // sell. Semua retry gagal -> posisi tetap terbuka berlabel
      // exitPending dan sweep mencoba lagi berkala.
      sellRetryAttempts: 5, sellRetryDelayMs: 1000, sellRetrySweepDelayMs: 5000,
      // Batas TOTAL percobaan sell lintas sweep: error persisten
      // (mis. pool tutup) tidak di-retry tiap 5 dtk selamanya;
      // sesudah batas posisi ditandai sellExhausted = close manual.
      sellMaxTotalAttempts: 25,
      // Slippage sell naik tiap retry: 15% yang gagal karena harga
      // jatuh (TooLittleSolReceived) tidak akan berhasil diulang
      // persis sama. Exit mekanis mengutamakan fill.
      sellSlippageStepsPct: [15, 25, 40, 60, 90],
      // Persistensi posisi LIVE + risk harian ke disk: restart tidak
      // lagi menghilangkan posisi terbuka (token tertinggal tanpa
      // exit) dan tidak mereset cap harian. Paper tidak dipersist.
      stateFile: null, pendingSellMaxWaitSec: 90,
      // Modal acuan saldo paper order (sama dengan acuan risk guard
      // 0,5 SOL); hanya akuntansi tampilan, bukan syarat order.
      paperStartBalanceSol: 0.5,
      roundTripCostPct: 3, enrichTimeoutMs: 4000, enrichCacheSec: 60,
      filters: {}, risk: {}, execution: {}, ...cfg,
    };
    this.env = env; this.log = log; this.fetchFn = fetchFn;
    this.enrichmentEnabled = enrichmentEnabled;
    this.executor = new Executor({ env, cfg: this.cfg.execution, fetchFn });
    this.risk = new RiskGuard({ sizeSol: this.cfg.sizeSol, ...this.cfg.risk },
      () => killSwitchActive(env, killFile));
    this.stream = new Map(); // mint -> {cumVolumeSol, buyers:Map, lastPriceSol, lastAt}
    this.positions = new Map();
    this.closedTrades = []; // maks 20 trade order terakhir sesi ini
    this.realizedPnlSol = 0; // PnL order tertutup sesi ini (bukan harian)
    this.enrichCache = new Map();
    this.prefetchInFlight = new Set(); this.prefetchQueue = []; // {mint,priority,at}
    this.prefetchPausedUntil = 0; this._enrichInFlight = new Map();
    this.stats = { candidates: 0, filterPass: 0, filterReject: 0, unverified: 0, riskReject: 0, orders: 0, exits: 0, errors: 0, filterCacheHit: 0, filterCacheMiss: 0, prefetchStarted: 0, prefetchDone: 0, prefetchDropped: 0, prefetchFailed: 0, prefetchRateLimited: 0, prefetchEvicted: 0, sellFailures: 0, sellRetries: 0, sellZeroBalance: 0, sellExhausted: 0 };
    this.recent = [];
    // Shadow perbandingan filter: hasil paper tiap kandidat (lolos &
    // ditolak) dari harga keputusan; agregat saja di RAM, detail ke log.
    // Saldo wallet sinkron saat LIVE: refresh langsung + tiap 10 dtk
    // (unref supaya test/proses pendek tidak tertahan interval).
    if (this.executor.mode.live && this.executor.wallet()) {
      this.executor.refreshWalletBalance().catch(() => {});
      this._balanceTimer = setInterval(() => this.executor.refreshWalletBalance().catch(() => {}), 10000);
      this._balanceTimer.unref?.();
    }
    this.filterCompare = new FilterComparison({
      exitSec: this.cfg.exitSec, sizeSol: this.cfg.sizeSol,
      roundTripCostPct: this.cfg.roundTripCostPct,
      maxPending: this.cfg.filterCompareMaxPending ?? 500,
    }, rec => this.log({ event: 'filter_compare_exit',
      at: Date.now(), mode: 'paper_shadow', tier: this.cfg.tier, ...rec }));
    this._restoreLiveState();
  }
  // ---- Persistensi posisi live (restart aman) ----
  _persistLiveState() {
    if (!this.executor.mode.live || !this.cfg.stateFile) return;
    try {
      const data = {
        version: 1, savedAt: Date.now(),
        walletPublicKey: this.executor.wallet()?.publicKey || null,
        positions: [...this.positions.values()].map(p => ({
          mint: p.mint, tier: p.tier, openedAt: p.openedAt,
          entryPriceSol: p.entryPriceSol, entryMcSol: p.entryMcSol,
          sizeSol: p.sizeSol, order: p.order, buySolDelta: p.buySolDelta ?? null,
          buyUnconfirmed: !!p.buyUnconfirmed,
          exitPending: !!p.exitPending, exitReason: p.exitReason || null,
          sellAttempts: p.sellAttempts || 0, lastSellError: p.lastSellError || null,
          nextSellRetryAt: p.nextSellRetryAt || null,
          pendingSell: p.pendingSell || null, pendingSellAt: p.pendingSellAt || null,
          sellExhausted: !!p.sellExhausted,
        })),
        risk: { day: this.risk.day, dailyPnlSol: this.risk.dailyPnlSol,
          tradesToday: this.risk.tradesToday,
          consecutiveLosses: this.risk.consecutiveLosses,
          cooldownUntil: this.risk.cooldownUntil },
        realizedPnlSol: this.realizedPnlSol, closedTrades: this.closedTrades,
        stats: this.stats,
      };
      const tmp = `${this.cfg.stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, this.cfg.stateFile); // atomik: tidak korup saat crash
    } catch (e) { this._err('persist', null, e); }
  }
  _restoreLiveState() {
    if (!this.executor.mode.live || !this.cfg.stateFile) return;
    let data;
    try { data = JSON.parse(fs.readFileSync(this.cfg.stateFile, 'utf8')); }
    catch { return; } // belum ada / korup: mulai bersih, jangan crash
    const pub = this.executor.wallet()?.publicKey || null;
    if (data.walletPublicKey && pub && data.walletPublicKey !== pub) {
      this._rec('live_state_wallet_mismatch', { savedWallet: data.walletPublicKey });
      return; // posisi wallet lain tidak boleh dijual wallet ini
    }
    const now = Date.now();
    for (const p of data.positions || []) {
      if (!p?.mint || this.positions.has(p.mint)) continue;
      const pos = { ...p, restored: true };
      // Lewat deadline exit saat bot mati: exit segera via sweep.
      if (now - pos.openedAt >= this.cfg.exitSec * 1000) {
        pos.exitPending = true; pos.exitReason = pos.exitReason || 'time_restart';
        pos.nextSellRetryAt = now;
      }
      this.positions.set(pos.mint, pos);
      this.risk.open.set(pos.mint, { sizeSol: pos.sizeSol, at: pos.openedAt });
      this._scheduleExit(pos);
    }
    if (data.risk && data.risk.day === wibDay(now)) {
      this.risk.dailyPnlSol = data.risk.dailyPnlSol || 0;
      this.risk.tradesToday = data.risk.tradesToday || 0;
      this.risk.consecutiveLosses = data.risk.consecutiveLosses || 0;
      this.risk.cooldownUntil = data.risk.cooldownUntil || 0;
    }
    this.realizedPnlSol = data.realizedPnlSol || 0;
    this.closedTrades = Array.isArray(data.closedTrades) ? data.closedTrades.slice(0, 20) : [];
    if (data.stats) this.stats = { ...this.stats, ...data.stats };
    if (this.positions.size)
      this._rec('positions_restored', { count: this.positions.size,
        mints: [...this.positions.keys()] });
  }
  // Timer exit tepat deadline (sweep 5dtk hanya cadangan): tanpa
  // trade baru pun sell tetap terkirim di exitSec, bukan exitSec+10.
  _scheduleExit(pos) {
    if (pos.exitTimer) clearTimeout(pos.exitTimer);
    const delay = pos.openedAt + this.cfg.exitSec * 1000 - Date.now();
    if (delay <= 0) return; // sweep/onTrade menangani yang sudah lewat
    pos.exitTimer = setTimeout(() => {
      if (!this.positions.has(pos.mint) || pos.exitPending) return;
      const price = this.stream.get(pos.mint)?.lastPriceSol || pos.entryPriceSol;
      this._close(pos, price, 'time').catch(e => this._err('exit', pos.mint, e));
    }, delay);
    pos.exitTimer.unref?.();
  }
  _rec(event, obj) {
    const rec = { event, at: Date.now(), mode: this.executor.mode.live ? 'live' : 'paper', ...obj };
    this.recent.unshift(rec); this.recent.length = Math.min(this.recent.length, 20);
    this.log(rec); return rec;
  }
  onTrade(trade, now = Date.now()) {
    let s = this.stream.get(trade.mint);
    if (!s) { s = { cumVolumeSol: 0, buyers: new Map(), lastPriceSol: null, lastAt: now }; this.stream.set(trade.mint, s); }
    s.cumVolumeSol += trade.sol || 0;
    if (trade.side === 'buy') {
      s.buyers.set(trade.owner, (s.buyers.get(trade.owner) || 0) + (trade.sol || 0));
      if (s.buyers.size > 200) { // ringkas: top-50 + sisa digabung
        const sorted = [...s.buyers.entries()].sort((a, b) => b[1] - a[1]);
        const rest = sorted.slice(50).reduce((a, [, v]) => a + v, 0);
        s.buyers = new Map(sorted.slice(0, 50));
        if (rest > 0) s.buyers.set('__lainnya__', (s.buyers.get('__lainnya__') || 0) + rest);
      }
    }
    if (trade.priceSol) s.lastPriceSol = trade.priceSol;
    s.lastAt = now;
    if (this.stream.size > 5000) this.cleanup(now);
    this.filterCompare.onTrade(trade, now);
    const pos = this.positions.get(trade.mint);
    if (pos && trade.priceSol && now > pos.openedAt) {
      const gross = (trade.priceSol / pos.entryPriceSol - 1) * 100;
      let reason = null;
      if (this.cfg.tpPct != null && gross >= this.cfg.tpPct) reason = 'tp';
      else if (this.cfg.slPct != null && gross <= this.cfg.slPct) reason = 'sl';
      else if (now - pos.openedAt >= this.cfg.exitSec * 1000) reason = 'time';
      // Posisi exitPending (sell live gagal): coba lagi hanya sesudah
      // jadwal retry, bukan tiap trade.
      if (pos.exitPending && now < (pos.nextSellRetryAt || 0)) reason = null;
      if (reason) this._close(pos, trade.priceSol, pos.exitReason || reason, now).catch(e => this._err('exit', pos.mint, e));
    }
  }
  _streamStats(mint, mcSol) {
    const s = this.stream.get(mint);
    if (!s) return { cumVolumeSol: null, mcSol, top3BuyerShare: null };
    const buys = [...s.buyers.values()].sort((a, b) => b - a);
    const total = buys.reduce((a, b) => a + b, 0);
    return {
      cumVolumeSol: +s.cumVolumeSol.toFixed(4), mcSol,
      top3BuyerShare: total ? +(buys.slice(0, 3).reduce((a, b) => a + b, 0) / total).toFixed(3) : null,
    };
  }
  _cacheComplete(value) {
    const minHolders = { ...DEFAULT_FILTERS, ...this.cfg.filters }.minHolders;
    return !!value && value.totalHolders >= minHolders && value.devPct != null;
  }
  _cacheTtlMs(value) {
    if (!value) return (this.cfg.enrichFailCacheSec ?? 5) * 1000;
    return (this._cacheComplete(value) ? this.cfg.enrichCacheSec
      : (this.cfg.enrichIncompleteCacheSec ?? 8)) * 1000;
  }
  async _enrich(mint, force = false) {
    if (!this.enrichmentEnabled) return null;
    const c = this.enrichCache.get(mint);
    if (!force && c && Date.now() - c.at < c.ttlMs && this._cacheComplete(c.value)) return c.value;
    if (this._enrichInFlight.has(mint)) return this._enrichInFlight.get(mint);
    const job = (async () => {
      let value = null, error = null;
      try { value = await fetchRugCheck(mint, this.fetchFn, this.cfg.enrichTimeoutMs); }
      catch (e) {
        error = String(e.message || e).slice(0, 120);
        this.stats.prefetchFailed++;
        if (e.status === 429) { // hormati rate limit API publik: jeda prefetch
          this.stats.prefetchRateLimited++;
          this.prefetchPausedUntil = Date.now() + (this.cfg.prefetchRateLimitPauseSec ?? 15) * 1000;
        }
      }
      this.enrichCache.set(mint, { at: Date.now(), value, ttlMs: this._cacheTtlMs(value), error });
      return value;
    })();
    this._enrichInFlight.set(mint, job);
    try { return await job; } finally { this._enrichInFlight.delete(mint); }
  }
  // Pra-hitung RugCheck di latar (tidak pernah ditunggu entry):
  // antrean PRIORITAS (pending/burst dekat sinyal duluan), bukan FIFO
  // semua buy band MC — dulu mint sinyal tenggelam di antrean 100
  // mint acak dengan konkurensi 2. Antrean penuh: prioritas rendah
  // terlama digusur prioritas lebih tinggi.
  prefetch(mint, priority = 0) {
    if (!this.enrichmentEnabled || !mint) return false;
    const c = this.enrichCache.get(mint);
    let force = false;
    if (c) {
      const ageMs = Date.now() - c.at;
      if (this._cacheComplete(c.value)) {
        if (ageMs < (this.cfg.enrichRefreshAfterSec ?? 40) * 1000) return false;
        force = true; // refresh-ahead: paksa fetch, cache tetap dilayani
      } else if (ageMs < c.ttlMs) return false; // backoff gagal/belum terindeks
    }
    if (this.prefetchInFlight.has(mint)) return false;
    const queued = this.prefetchQueue.find(q => q.mint === mint);
    if (queued) { if (priority > queued.priority) queued.priority = priority; queued.force = queued.force || force; return true; }
    if (this.prefetchQueue.length >= (this.cfg.prefetchMaxQueue ?? 300)) {
      let minIdx = 0;
      for (let i = 1; i < this.prefetchQueue.length; i++)
        if (this.prefetchQueue[i].priority < this.prefetchQueue[minIdx].priority) minIdx = i;
      if (priority <= this.prefetchQueue[minIdx].priority) { this.stats.prefetchDropped++; return false; }
      this.prefetchQueue.splice(minIdx, 1); this.stats.prefetchEvicted++;
    }
    this.prefetchQueue.push({ mint, priority, at: Date.now(), force });
    this._pumpPrefetch();
    return true;
  }
  _pumpPrefetch() {
    if (Date.now() < this.prefetchPausedUntil) {
      if (!this._prefetchPauseTimer) {
        this._prefetchPauseTimer = setTimeout(() => {
          this._prefetchPauseTimer = null; this._pumpPrefetch();
        }, Math.max(10, this.prefetchPausedUntil - Date.now()));
        this._prefetchPauseTimer.unref?.();
      }
      return;
    }
    while (this.prefetchInFlight.size < (this.cfg.prefetchMaxInFlight ?? 6) && this.prefetchQueue.length) {
      let bestIdx = 0;
      for (let i = 1; i < this.prefetchQueue.length; i++)
        if (this.prefetchQueue[i].priority > this.prefetchQueue[bestIdx].priority) bestIdx = i;
      const { mint, force } = this.prefetchQueue.splice(bestIdx, 1)[0];
      this.prefetchInFlight.add(mint); this.stats.prefetchStarted++;
      this._enrich(mint, force).catch(() => null).finally(() => {
        this.prefetchInFlight.delete(mint); this.stats.prefetchDone++;
        this._pumpPrefetch();
      });
    }
  }
  // Nilai cache segar saja, sinkron: keputusan entry tidak menunggu
  // jaringan. Miss memicu prefetch prioritas sinyal untuk berikutnya.
  // Cache kedaluwarsa TIDAK dilayani (fail-closed live utuh); cache
  // lengkap yang menua dilayani sambil refresh di latar.
  _enrichCached(mint) {
    const c = this.enrichCache.get(mint);
    if (c && Date.now() - c.at < (c.ttlMs ?? this.cfg.enrichCacheSec * 1000)) {
      this.stats.filterCacheHit++;
      if (this._cacheComplete(c.value)
        && Date.now() - c.at >= (this.cfg.enrichRefreshAfterSec ?? 40) * 1000)
        this.prefetch(mint, 30);
      return c.value;
    }
    this.stats.filterCacheMiss++;
    this.prefetch(mint, 90);
    return null;
  }
  // Sesudah order live terkirim, saldo berubah sesudah konfirmasi:
  // refresh tertunda 2 dtk (sekali, unref). Paper: no-op.
  _scheduleBalanceRefresh() {
    if (!this.executor.mode.live) return;
    const t = setTimeout(() => this.executor.refreshWalletBalance().catch(() => {}), 2000);
    t.unref?.();
  }
  _err(stage, mint, e) {
    this.stats.errors++;
    this._rec('error', { stage, mint, error: String(e.message || e).slice(0, 300) });
  }
  async onSignal(tierName, sig) {
    if (tierName !== this.cfg.tier) return null;
    this.stats.candidates++;
    const t0 = Date.now();
    // Non-blocking (default versi tes): pakai cache pra-hitung saja,
    // entry pada harga sinyal. Mode lama hanya bila config mematikan.
    const enrich = this.cfg.filterNonBlocking ? this._enrichCached(sig.mint) : await this._enrich(sig.mint);
    const verdict = evaluateFilters(enrich, this._streamStats(sig.mint, sig.mcSol), this.cfg.filters);
    const base = { tier: tierName, mint: sig.mint, decisionDelayMs: Date.now() - t0,
      filterNonBlocking: !!this.cfg.filterNonBlocking,
      filter: verdict, entryPriceSol: sig.entryPriceSol || this.stream.get(sig.mint)?.lastPriceSol };
    const compare = this.filterCompare.start({ mint: sig.mint, at: sig.at || Date.now(),
      entryPriceSol: base.entryPriceSol, pass: verdict.pass,
      reasons: verdict.reasons, unverified: verdict.unverified });
    if (!verdict.pass) {
      this.stats.filterReject++;
      return this._rec('filter_reject', base);
    }
    if (verdict.unverified.length) {
      this.stats.unverified++;
      if (this.executor.mode.live) {
        if (compare) { compare.pass = false; compare.reasons = ['unverified_live_fail_closed', ...verdict.unverified]; }
        return this._rec('filter_reject', { ...base, reasons: ['unverified_live_fail_closed', ...verdict.unverified] });
      }
    }
    this.stats.filterPass++;
    const risk = this.risk.canOpen(sig.mint, this.cfg.sizeSol);
    if (!risk.ok) { this.stats.riskReject++; if (compare) compare.riskReasons = risk.reasons; return this._rec('risk_reject', { ...base, reasons: risk.reasons }); }
    // Saldo wallet diketahui tidak cukup (size + cadangan fee/rent):
    // tolak sebelum kirim, jangan bakar fee tx yang pasti gagal.
    const wb = this.executor.walletBalance;
    if (this.executor.mode.live && wb.sol != null && wb.sol < this.cfg.sizeSol + 0.01) {
      this.stats.riskReject++;
      const reasons = [`saldo_wallet_${wb.sol}<size+fee_${(this.cfg.sizeSol + 0.01).toFixed(3)}`];
      if (compare) compare.riskReasons = reasons;
      return this._rec('risk_reject', { ...base, reasons });
    }
    // Reservasi slot risk SINKRON sebelum await buy: sinyal paralel
    // tidak bisa sama-sama lolos maks posisi/cap harian/mint sama
    // selagi buy pertama belum selesai (race lama).
    this.risk.recordOpen(sig.mint, this.cfg.sizeSol);
    let order;
    try {
      order = await this.executor.execute('buy', sig.mint, { amountSol: this.cfg.sizeSol });
      if (this.executor.mode.live && !order?.signature)
        throw new Error('buy live terkirim tanpa signature');
    } catch (e) {
      this.risk.cancelOpen(sig.mint);
      if (compare) compare.orderError = true;
      this._err('buy', sig.mint, e); return null;
    }
    this.stats.orders++;
    this._scheduleBalanceRefresh();
    if (compare) compare.ordered = true;
    const pos = { mint: sig.mint, tier: tierName, openedAt: sig.at || Date.now(),
      entryPriceSol: base.entryPriceSol, entryMcSol: mcSolFromPrice(base.entryPriceSol),
      sizeSol: this.cfg.sizeSol, order,
      buySolDelta: order.solDelta ?? null,
      buyUnconfirmed: order.confirmation === 'timeout' };
    this.positions.set(sig.mint, pos);
    this._scheduleExit(pos);
    this._persistLiveState();
    // Pola dry-run pumpclaw: preview quote/fee/slippage dicatat sebelum
    // order dianggap jalan; hanya log, tidak mengubah keputusan.
    const preview = dryRunPreview({ side: 'buy', sizeSol: this.cfg.sizeSol,
      priceSol: base.entryPriceSol,
      poolBaseReservesRaw: sig.poolBaseReservesRaw ?? null,
      poolQuoteReservesRaw: sig.poolQuoteReservesRaw ?? null,
      virtualQuoteReserves: sig.virtualQuoteReserves ?? null,
      feeBps: sig.feeBps ?? null,
      slippagePct: this.cfg.execution?.slippagePct ?? 15 });
    return this._rec('order_open', { ...base, entryMcSol: pos.entryMcSol,
      sizeSol: this.cfg.sizeSol, order, dryRunPreview: preview });
  }
  // Exit: sell WAJIB terkirim sebelum catatan ditutup. Dulu posisi
  // dihapus dulu dan error sell ditelan, sehingga order_exit tercatat
  // order:null padahal token masih di wallet (bug live 2026-12-13,
  // 4/5 exit). Sekarang: retry backoff; live tanpa signature = gagal;
  // semua retry gagal -> posisi TETAP terbuka (exitPending), tidak ada
  // order_exit/recordClose/PnL, sweep mencoba lagi berkala.
  async _close(pos, priceSol, reason, now = Date.now()) {
    if (!this.positions.has(pos.mint) || pos.closing) return null;
    if (pos.sellExhausted) return null;
    pos.closing = true;
    pos.exitReason = pos.exitReason || reason;
    try {
      const isLive = this.executor.mode.live;
      const attempts = isLive ? Math.max(1, this.cfg.sellRetryAttempts ?? 5) : 1;
      let order = null, lastErr = null;
      // Sell sebelumnya terkirim tapi konfirmasi timeout: cek status
      // signature itu DULU. Confirmed = tutup; failed = kirim ulang;
      // masih timeout = tunggu (kirim ulang bisa dobel sell).
      if (isLive && pos.pendingSell?.signature) {
        const conf = await this.executor.confirmSignature(pos.pendingSell.signature,
          { timeoutMs: 3000 }).catch(() => ({ status: 'timeout' }));
        if (conf.status === 'confirmed') {
          order = { ...pos.pendingSell, confirmation: 'confirmed',
            solDelta: pos.pendingSell.solDelta
              ?? await this.executor.txSolDelta(pos.pendingSell.signature).catch(() => null) };
          pos.pendingSell = null; pos.pendingSellAt = null;
        } else if (conf.status === 'failed') {
          this._rec('sell_tx_failed_onchain', { mint: pos.mint,
            signature: pos.pendingSell.signature, err: conf.err });
          pos.pendingSell = null; pos.pendingSellAt = null;
        } else if (Date.now() - (pos.pendingSellAt || 0)
            < (this.cfg.pendingSellMaxWaitSec ?? 90) * 1000) {
          pos.exitPending = true;
          pos.nextSellRetryAt = Date.now() + (this.cfg.sellRetrySweepDelayMs ?? 5000);
          this._persistLiveState();
          return null;
        } else {
          // Blockhash lama pasti kedaluwarsa: aman kirim ulang.
          pos.pendingSell = null; pos.pendingSellAt = null;
        }
      }
      let zeroBalance = false;
      for (let i = 0; !order && i < attempts; i++) {
        try {
          const steps = this.cfg.sellSlippageStepsPct || [15, 25, 40, 60, 90];
          const slip = steps[Math.min((pos.sellAttempts || 0), steps.length - 1)];
          order = await this.executor.execute('sell', pos.mint, {
            amountSol: null, slippagePct: slip,
            tokenAmountRaw: (pos.sizeSol / pos.entryPriceSol) * 1e6,
          });
          if (isLive && !order?.signature)
            throw new Error('sell live terkirim tanpa signature');
          if (isLive && order.confirmation === 'timeout') {
            // Terkirim, belum diketahui: JANGAN retry/dobel sell dan
            // jangan tutup catatan. Sweep mengecek signature ini.
            pos.pendingSell = order; pos.pendingSellAt = Date.now();
            pos.exitPending = true;
            pos.nextSellRetryAt = Date.now() + (this.cfg.sellRetrySweepDelayMs ?? 5000);
            this._rec('sell_unconfirmed', { mint: pos.mint, tier: pos.tier,
              signature: order.signature, nextSellRetryAt: pos.nextSellRetryAt });
            this._persistLiveState();
            return null;
          }
          break;
        } catch (e) {
          order = null; lastErr = e;
          if (e.sellZeroBalance || e.code === 'sell_zero_balance'
              || /0x1786|SellZeroAmount|Custom.: ?6022/.test(String(e.message || e))) {
            if (pos.buyUnconfirmed) {
              // Buy belum terkonfirmasi: saldo 0 bisa berarti buy
              // belum mendarat, BUKAN sudah terjual. Jangan tutup
              // catatan; cek buy dulu, coba lagi via sweep.
              pos.exitPending = true;
              pos.nextSellRetryAt = Date.now() + (this.cfg.sellRetrySweepDelayMs ?? 5000);
              this._rec('sell_zero_balance_buy_unconfirmed', { mint: pos.mint, tier: pos.tier });
              this._checkBuyConfirmation(pos).catch(() => {});
              this._persistLiveState();
              return null;
            }
            // Saldo memang kosong (sudah terjual manual / sell
            // sebelumnya mendarat tanpa konfirmasi / buy gagal):
            // tidak ada yang bisa dijual, retry hanya mengulang
            // 0x1786. Tutup catatan berlabel alreadyEmpty.
            zeroBalance = true; this.stats.sellZeroBalance++;
            order = { simulated: false, route: this.executor.cfg.route,
              action: 'sell', mint: pos.mint, signature: null,
              alreadyEmpty: true, confirmation: 'already_empty', solDelta: null };
            this._rec('sell_zero_balance_closed', { mint: pos.mint, tier: pos.tier,
              sellAttempts: pos.sellAttempts || 0 });
            break;
          }
          pos.sellAttempts = (pos.sellAttempts || 0) + 1;
          pos.lastSellError = String(e.message || e).slice(0, 300);
          this.stats.sellFailures++;
          if (i + 1 < attempts) this.stats.sellRetries++;
          this._rec('sell_retry_failed', { mint: pos.mint, tier: pos.tier,
            reason: pos.exitReason, attempt: i + 1, attempts,
            sellAttemptsTotal: pos.sellAttempts, error: pos.lastSellError });
          if (i + 1 < attempts) {
            const delay = Math.min((this.cfg.sellRetryDelayMs ?? 1000) * 2 ** i, 8000);
            if (delay > 0) await new Promise(r => setTimeout(r, delay));
          }
        }
      }
      if (!order) {
        pos.exitPending = true;
        if ((pos.sellAttempts || 0) >= (this.cfg.sellMaxTotalAttempts ?? 25)) {
          pos.sellExhausted = true; this.stats.sellExhausted++;
          pos.nextSellRetryAt = null;
          this._err('sell', pos.mint, lastErr || new Error('sell gagal tanpa error'));
          this._rec('sell_exhausted_manual_close', { mint: pos.mint, tier: pos.tier,
            sellAttempts: pos.sellAttempts, error: pos.lastSellError });
          this._persistLiveState();
          return null;
        }
        pos.nextSellRetryAt = Date.now() + (this.cfg.sellRetrySweepDelayMs ?? 5000);
        this._err('sell', pos.mint, lastErr || new Error('sell gagal tanpa error'));
        this._rec('sell_failed_position_kept_open', { mint: pos.mint, tier: pos.tier,
          reason: pos.exitReason, sellAttempts: pos.sellAttempts,
          error: pos.lastSellError, nextSellRetryAt: pos.nextSellRetryAt });
        this._persistLiveState();
        return null;
      }
      // Signature sell terkonfirmasi (atau paper simulasi): baru
      // tutup catatan.
      if (pos.exitTimer) clearTimeout(pos.exitTimer);
      this.positions.delete(pos.mint);
      const closedAt = Date.now();
      const grossPct = (priceSol / pos.entryPriceSol - 1) * 100;
      // PnL nyata dari delta SOL wallet buy+sell bila terbaca
      // (termasuk fee/rent); model harga stream hanya fallback.
      // Risk harian memakai angka nyata ini, bukan model.
      const actualPnl = (pos.buySolDelta != null && order.solDelta != null)
        ? +(pos.buySolDelta + order.solDelta).toFixed(9) : null;
      const netPct = actualPnl != null ? actualPnl / pos.sizeSol * 100
        : grossPct - this.cfg.roundTripCostPct;
      const pnlSol = actualPnl ?? pos.sizeSol * netPct / 100;
      this.risk.recordClose(pos.mint, pnlSol, closedAt);
      this.stats.exits++;
      this._scheduleBalanceRefresh();
      this.realizedPnlSol += pnlSol;
      this.closedTrades.unshift({ mint: pos.mint, tier: pos.tier,
        openedAt: pos.openedAt, closedAt, sizeSol: pos.sizeSol,
        entryPriceSol: pos.entryPriceSol, exitPriceSol: priceSol,
        entryMcSol: pos.entryMcSol ?? mcSolFromPrice(pos.entryPriceSol),
        exitMcSol: mcSolFromPrice(priceSol),
        holdSec: +((closedAt - pos.openedAt) / 1000).toFixed(1), reason: pos.exitReason,
        sellAttempts: pos.sellAttempts || 0,
        grossPct: +grossPct.toFixed(3), netPct: +netPct.toFixed(3),
        pnlSol: +pnlSol.toFixed(6) });
      this.closedTrades.length = Math.min(this.closedTrades.length, 20);
      this._persistLiveState();
      return this._rec('order_exit', { mint: pos.mint, tier: pos.tier, reason: pos.exitReason,
        entryMcSol: pos.entryMcSol ?? mcSolFromPrice(pos.entryPriceSol),
        exitMcSol: mcSolFromPrice(priceSol),
        holdSec: +((closedAt - pos.openedAt) / 1000).toFixed(1),
        grossPct: +grossPct.toFixed(3), netPct: +netPct.toFixed(3),
        pnlSol: +pnlSol.toFixed(6), sizeSol: pos.sizeSol, order,
        sellAttempts: pos.sellAttempts || 0,
        pnlModel: actualPnl != null ? 'actual_wallet_sol_delta'
          : zeroBalance ? 'sell_zero_balance_stream_model_not_actual_fill'
          : 'stream_price_cost_model_not_actual_fill' });
    } finally {
      if (this.positions.has(pos.mint)) pos.closing = false;
    }
  }
  // Buang state mint selesai/sepi + cache kedaluwarsa (hemat RAM).
  // Posisi terbuka tidak pernah dibuang.
  cleanup(now = Date.now()) {
    let removed = 0;
    for (const [mint, v] of this.stream) {
      if (!this.positions.has(mint) && now - v.lastAt > 600e3) { this.stream.delete(mint); removed++; }
    }
    while (this.stream.size > 5000) {
      const oldest = this.stream.keys().next().value;
      if (this.positions.has(oldest)) break;
      this.stream.delete(oldest); removed++;
    }
    for (const [mint, c] of this.enrichCache)
      if (now - c.at > (c.ttlMs ?? this.cfg.enrichCacheSec * 1000)) this.enrichCache.delete(mint);
    while (this.enrichCache.size > 1000)
      this.enrichCache.delete(this.enrichCache.keys().next().value);
    return { removed, stream: this.stream.size, enrichCache: this.enrichCache.size };
  }
  // Buy terkirim tapi konfirmasi timeout: cek berkala. Gagal di
  // chain = posisi hantu dibuang (fee saja yang hilang); confirmed
  // = lanjut normal dengan delta SOL nyata.
  async _checkBuyConfirmation(pos) {
    if (pos.buyChecking || !pos.order?.signature) return;
    pos.buyChecking = true;
    try {
      const conf = await this.executor.confirmSignature(pos.order.signature,
        { timeoutMs: 3000 }).catch(() => ({ status: 'timeout' }));
      if (conf.status === 'confirmed') {
        pos.buyUnconfirmed = false;
        pos.buySolDelta = pos.buySolDelta
          ?? await this.executor.txSolDelta(pos.order.signature).catch(() => null);
        this._rec('buy_confirmed_late', { mint: pos.mint, signature: pos.order.signature });
        this._persistLiveState();
      } else if (conf.status === 'failed') {
        if (pos.exitTimer) clearTimeout(pos.exitTimer);
        this.positions.delete(pos.mint);
        const feeDelta = await this.executor.txSolDelta(pos.order.signature).catch(() => null);
        this.risk.recordClose(pos.mint, feeDelta ?? 0);
        this.realizedPnlSol += feeDelta ?? 0;
        this._rec('buy_failed_onchain', { mint: pos.mint,
          signature: pos.order.signature, err: conf.err, pnlSol: feeDelta });
        this._persistLiveState();
      }
    } finally { pos.buyChecking = false; }
  }
  sweep(now = Date.now()) {
    this.filterCompare.sweep(now);
    for (const pos of [...this.positions.values()]) {
      if (pos.buyUnconfirmed && now >= (pos.nextBuyCheckAt || 0)) {
        pos.nextBuyCheckAt = now + 5000;
        this._checkBuyConfirmation(pos).catch(e => this._err('buy_confirm', pos.mint, e));
      }
      // Sell live gagal semua retry: posisi tetap terbuka, sweep
      // mencoba lagi sesudah jadwal retry (harga stream terakhir).
      if (pos.exitPending && !pos.sellExhausted) {
        if (now >= (pos.nextSellRetryAt || 0)) {
          const price = this.stream.get(pos.mint)?.lastPriceSol || pos.entryPriceSol;
          this._close(pos, price, pos.exitReason || 'time_last_known', now)
            .catch(e => this._err('exit', pos.mint, e));
        }
      } else if (now - pos.openedAt >= (this.cfg.exitSec + 2) * 1000) {
        const price = this.stream.get(pos.mint)?.lastPriceSol || pos.entryPriceSol;
        this._close(pos, price, 'time_last_known', now).catch(e => this._err('exit', pos.mint, e));
      }
    }
  }
  state(now = Date.now()) {
    const openPositions = [...this.positions.values()].map(p => {
      const lastPriceSol = this.stream.get(p.mint)?.lastPriceSol || p.entryPriceSol;
      const grossPct = (lastPriceSol / p.entryPriceSol - 1) * 100;
      const netPct = grossPct - this.cfg.roundTripCostPct;
      return { mint: p.mint, tier: p.tier, openedAt: p.openedAt,
        sizeSol: p.sizeSol, entryPriceSol: p.entryPriceSol, lastPriceSol,
        entryMcSol: p.entryMcSol ?? mcSolFromPrice(p.entryPriceSol),
        currentMcSol: mcSolFromPrice(lastPriceSol),
        exitPending: !!p.exitPending, sellAttempts: p.sellAttempts || 0,
        lastSellError: p.lastSellError || null,
        buyUnconfirmed: !!p.buyUnconfirmed,
        pendingSellSignature: p.pendingSell?.signature || null,
        sellExhausted: !!p.sellExhausted,
        restored: !!p.restored,
        ageSec: +Math.max(0, (now - p.openedAt) / 1000).toFixed(1),
        exitInSec: +Math.max(0, this.cfg.exitSec - (now - p.openedAt) / 1000).toFixed(1),
        unrealizedNetPct: +netPct.toFixed(3),
        unrealizedPnlSol: +(p.sizeSol * netPct / 100).toFixed(6) };
    });
    const openExposureSol = openPositions.reduce((a, p) => a + p.sizeSol, 0);
    const unrealizedPnlSol = openPositions.reduce((a, p) => a + p.unrealizedPnlSol, 0);
    const startSol = this.cfg.paperStartBalanceSol ?? 0.5;
    this.executor.maybeRefreshWalletBalance();
    const isLive = this.executor.mode.live;
    const wb = this.executor.walletBalance;
    return {
      readiness: this.executor.readiness(),
      tier: this.cfg.tier, sizeSol: this.cfg.sizeSol, exitSec: this.cfg.exitSec,
      tpPct: this.cfg.tpPct, slPct: this.cfg.slPct,
      filters: { ...DEFAULT_FILTERS, ...this.cfg.filters },
      risk: this.risk.state(), stats: this.stats,
      prefetch: { queued: this.prefetchQueue.length, inFlight: this.prefetchInFlight.size,
        cacheSize: this.enrichCache.size,
        pausedUntil: this.prefetchPausedUntil > now ? this.prefetchPausedUntil : null },
      filterCompare: this.filterCompare.state(),
      openPositions,
      closedTrades: this.closedTrades,
      // Saldo paper ORDER (lolos filter + risk, maks posisi/harian):
      // modal acuan + PnL tertutup sesi ini. Bukan PnL semua sinyal
      // paper dan bukan saldo wallet. Reset tiap restart.
      paperBalance: { startSol,
        realizedPnlSol: +this.realizedPnlSol.toFixed(6),
        balanceSol: +(startSol + this.realizedPnlSol).toFixed(6),
        openExposureSol: +openExposureSol.toFixed(6),
        unrealizedPnlSol: +unrealizedPnlSol.toFixed(6),
        equitySol: +(startSol + this.realizedPnlSol + unrealizedPnlSol).toFixed(6),
        closedTrades: this.stats.exits },
      // Saldo utama Mini App: LIVE = saldo wallet on-chain (getBalance
      // RPC, sinkron berkala); paper = saldo paper order di atas.
      balance: isLive
        ? { mode: 'live', source: 'onchain', sol: wb.sol, lamports: wb.lamports,
            walletPublicKey: this.executor.wallet()?.publicKey || null,
            updatedAt: wb.at,
            ageSec: wb.at ? +Math.max(0, (now - wb.at) / 1000).toFixed(1) : null,
            error: wb.error,
            openExposureSol: +openExposureSol.toFixed(6),
            unrealizedPnlSol: +unrealizedPnlSol.toFixed(6),
            realizedPnlSol: +this.realizedPnlSol.toFixed(6),
            closedTrades: this.stats.exits }
        : { mode: 'paper', source: 'paper',
            sol: +(startSol + this.realizedPnlSol).toFixed(6),
            startSol, updatedAt: now, ageSec: 0, error: null,
            openExposureSol: +openExposureSol.toFixed(6),
            unrealizedPnlSol: +unrealizedPnlSol.toFixed(6),
            realizedPnlSol: +this.realizedPnlSol.toFixed(6),
            equitySol: +(startSol + this.realizedPnlSol + unrealizedPnlSol).toFixed(6),
            closedTrades: this.stats.exits },
      recent: this.recent,
    };
  }
}

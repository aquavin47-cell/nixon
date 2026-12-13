// Kesiapan live nixon-burst, DORMANT secara default.
// Paper adalah default mutlak: live hanya bila user sendiri mengeset
// DRY_RUN=false DAN LIVE_CONFIRM=... di .env VPS. Private key hanya
// dibaca dari env SOLANA_PRIVATE_KEY, tidak pernah dilog/dikirim.
// Eksekusi PumpPortal trade-local / Jupiter: transaksi dibangun pihak
// ketiga, DITANDATANGANI LOKAL di sini, dikirim RPC sendiri.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { base58 } from './burst-event.js';
import { dryRunPreview } from './pumpswap.js';
import { rpcUrlsFromEnv, redactRpcUrl } from './rpc-endpoints.js';
import { evaluateBundleGate } from './bundle.js';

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

// Validasi tx pihak ketiga sebelum tanda tangan (anti blind-signing):
// tolak transfer SOL system-program dari wallet melebihi cap debit
// (PumpPortal/Jupiter kompromi tidak bisa menguras wallet), dan
// ambil signature dari slot signer kita, bukan slot pertama.
const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export function parseTxMessage(bytes) {
  const buf = Buffer.from(bytes);
  const sigCount = readCompactU16(buf, 0);
  let p = sigCount.next + sigCount.val * 64;
  if (buf[p] & 0x80) p++;
  const numSigners = buf[p]; p += 3;
  const keyCount = readCompactU16(buf, p); p = keyCount.next;
  const keys = [];
  for (let i = 0; i < keyCount.val; i++) { keys.push(base58(buf.subarray(p, p + 32))); p += 32; }
  p += 32; // blockhash
  const ixCount = readCompactU16(buf, p); p = ixCount.next;
  const instructions = [];
  for (let i = 0; i < ixCount.val; i++) {
    const programIdIndex = buf[p++];
    const acctCount = readCompactU16(buf, p); p = acctCount.next;
    const accounts = [...buf.subarray(p, p + acctCount.val)]; p += acctCount.val;
    const dataLen = readCompactU16(buf, p); p = dataLen.next;
    const data = buf.subarray(p, p + dataLen.val); p += dataLen.val;
    instructions.push({ programId: keys[programIdIndex], accounts: accounts.map(a => keys[a]), data });
  }
  return { sigCount: sigCount.val, sigOff: sigCount.next, numSigners, keys, instructions };
}
export function validateTxDebit(bytes, wallet, maxDebitSol) {
  const { keys, instructions } = parseTxMessage(bytes);
  if (!keys.includes(wallet.publicKey)) throw new Error('wallet tidak ada di tx');
  let debitLamports = 0n;
  for (const ix of instructions) {
    if (ix.programId !== SYSTEM_PROGRAM || ix.data.length < 12) continue;
    const type = ix.data.readUInt32LE(0);
    if (type === 2 && ix.accounts[0] === wallet.publicKey) // transfer
      debitLamports += ix.data.readBigUInt64LE(4);
    if (type === 0 && ix.accounts[0] === wallet.publicKey) // createAccount
      debitLamports += ix.data.readBigUInt64LE(4);
  }
  if (debitLamports > BigInt(Math.round(maxDebitSol * 1e9)))
    throw new Error(`tx debit SOL ${Number(debitLamports) / 1e9} melebihi cap ${maxDebitSol}, ditolak`);
  return { debitSol: Number(debitLamports) / 1e9 };
}
export function txSignatureForWallet(signedBytes, wallet) {
  const { sigOff, numSigners, keys } = parseTxMessage(signedBytes);
  const idx = keys.slice(0, numSigners).indexOf(wallet.publicKey);
  if (idx < 0) throw new Error('wallet bukan signer transaksi ini');
  return base58(Buffer.from(signedBytes).subarray(sigOff + idx * 64, sigOff + idx * 64 + 64));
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
  const holdersRaw = (report.topHolders || []).filter(h => !isKnown(h));
  const holders = holdersRaw.filter(h => Number.isFinite(h.pct))
    .sort((a, b) => b.pct - a.pct);
  // Cakupan: top10 hanya sah bila holder non-known terlihat cukup;
  // known/terpotong tidak boleh membuat top10 semu kecil.
  const need = Math.min(10, report.totalHolders || 0);
  const coverageOk = holders.length >= need && holders.length === holdersRaw.length;
  const top10Pct = coverageOk ? holders.slice(0, 10).reduce((a, h) => a + h.pct, 0) : null;
  const supply = report.token?.supply;
  const devPct = supply && report.creatorBalance != null
    ? 100 * report.creatorBalance / supply : null;
  const insiderPct = Array.isArray(report.insiderNetworks)
    ? report.insiderNetworks.reduce((a, n) => a + (n.tokenAmountPct || 0), 0)
    : null; // field hilang = tidak diketahui, bukan 0
  return {
    source: 'rugcheck-public',
    totalHolders: report.totalHolders ?? null,
    top10Pct: top10Pct == null ? null : +top10Pct.toFixed(2),
    largestPct: holders.length ? +holders[0].pct.toFixed(2) : null,
    holderCoverage: holders.length,
    creator: report.creator || null,
    devPct: devPct == null ? null : +devPct.toFixed(3),
    insiderPct: insiderPct == null ? null : +insiderPct.toFixed(2),
    insiderClusters: (report.insiderNetworks || []).length,
    // undefined = field tidak ada di report (tidak diketahui ->
    // unverified, DITOLAK paper & live), null = authority
    // memang renounced. Authority AKTIF tetap hard-reject.
    mintAuthority: report.mintAuthority,
    freezeAuthority: report.freezeAuthority,
    rugged: report.rugged === undefined ? undefined : !!report.rugged,
    scoreNormalised: report.score_normalised ?? null,
  };
}

export async function fetchRugCheck(mint, fetchFn = fetch, timeoutMs = 4000) {
  // Latensi RugCheck publik terukur 0,9-1,6 dtk (2026-12-13): timeout
  // lama 1,5 dtk membuat banyak prefetch gagal -> null -> kandidat
  // unverified dan ditolak (keputusan user 2026-12-13: tolak
  // unverified, saring semua sampah). Prefetch di latar, timeout longgar aman;
  // timer unref supaya tidak menahan proses/test.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs); timer.unref?.();
  try {
    const r = await fetchFn(`https://api.rugcheck.xyz/v1/tokens/${mint}/report`, {
      headers: { accept: 'application/json' }, signal: ctrl.signal,
    });
    if (!r.ok) { const e = new Error(`rugcheck http ${r.status}`); e.status = r.status;
      const ra = Number(r.headers?.get?.('retry-after'));
      if (Number.isFinite(ra) && ra > 0) e.retryAfterSec = ra;
      throw e; }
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
    if (enrich.rugged === undefined) unverified.push('rugged_belum_terindeks');
    else if (enrich.rugged) reasons.push('rugged');
    if (!enrich.creator) unverified.push('creator_belum_terindeks');
    // Holders token fresh sering belum terindeks RugCheck (0/rendah):
    // di bawah minHolders (default 30) = unverified. Keputusan user
    // 2026-12-13: unverified DITOLAK di paper DAN live sama persis
    // (saring semua sampah dan buang) — pass hanya bila data lengkap
    // bersih DAN tidak ada hard reason.
    // Top10/largest hanya dinilai bila holders cukup terindeks,
    // kalau tidak angkanya tidak mewakili distribusi sebenarnya.
    const holdersIndexed = enrich.totalHolders >= f.minHolders;
    if (!enrich.totalHolders) unverified.push('holders_belum_terindeks');
    else if (!holdersIndexed) unverified.push(`holders_rendah_${enrich.totalHolders}<${f.minHolders}_belum_terindeks`);
    if (holdersIndexed && !Number.isFinite(enrich.top10Pct)) unverified.push('top10_belum_terindeks');
    else if (holdersIndexed && enrich.top10Pct > f.maxTop10Pct) reasons.push(`top10_${enrich.top10Pct}%>${f.maxTop10Pct}%`);
    if (holdersIndexed && !Number.isFinite(enrich.largestPct)) unverified.push('largest_belum_terindeks');
    else if (holdersIndexed && Number.isFinite(enrich.largestPct) && enrich.largestPct > f.maxLargestPct) reasons.push(`largest_${enrich.largestPct}%>${f.maxLargestPct}%`);
    if (!holdersIndexed) unverified.push('top10_belum_terindeks');
    if (!Number.isFinite(enrich.devPct)) unverified.push('dev_pct');
    else if (enrich.devPct > f.maxDevPct) reasons.push(`dev_${enrich.devPct}%>${f.maxDevPct}%`);
    if (!Number.isFinite(enrich.insiderPct)) unverified.push('insider_belum_terindeks');
    else if (enrich.insiderPct > f.maxInsiderPct) reasons.push(`insider_${enrich.insiderPct}%>${f.maxInsiderPct}%`);
    if (f.requireAuthoritiesRenounced) {
      if (enrich.mintAuthority === undefined || enrich.freezeAuthority === undefined)
        unverified.push('authority_belum_terindeks');
      else if (enrich.mintAuthority || enrich.freezeAuthority)
        reasons.push('mint/freeze_authority_aktif');
    }
    if (!Number.isFinite(enrich.scoreNormalised)) unverified.push('score_belum_terindeks');
    else if (enrich.scoreNormalised > f.maxScoreNormalised)
      reasons.push(`score_${enrich.scoreNormalised}>${f.maxScoreNormalised}`);
  }
  if (!Number.isFinite(stream.top3BuyerShare)) unverified.push('bundler_proxy');
  else if (stream.top3BuyerShare > f.maxTop3BuyerShare)
    reasons.push(`top3_buyer_share_${stream.top3BuyerShare}>${f.maxTop3BuyerShare}`);
  if (!Number.isFinite(feeMcRatio)) unverified.push('fee_proxy');
  else if (feeMcRatio < f.minFeeMcRatio) reasons.push(`fee_mc_ratio_${feeMcRatio.toFixed(4)}<${f.minFeeMcRatio}`);
  return { pass: reasons.length === 0 && unverified.length === 0, unverified, reasons, metrics };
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
    if (d !== this.day) { this.day = d; this.dailyPnlSol = 0; this.tradesToday = 0; this.consecutiveLosses = 0; this.cooldownUntil = 0; }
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
    // Worst-case exposure terbuka ikut batas rugi: 3 posisi rug
    // bersamaan tidak boleh menembus batas sebelum gate bekerja.
    const openExposure = [...this.open.values()].reduce((a, x) => a + (x.sizeSol || 0), 0);
    if (this.dailyPnlSol - openExposure - sizeSol < -this.cfg.dailyLossLimitSol - 1e-9
        && this.dailyPnlSol > -this.cfg.dailyLossLimitSol)
      reasons.push('exposure_terbuka_menembus_batas_rugi');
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
  cancelOpen(mint, { keepTradeCount = false } = {}) {
    // Tx buy yang sempat terkirim (signature ada, gagal on-chain)
    // tetap dihitung trade harian: fee terbakar, cap tidak boleh
    // dilewati lewat buy gagal berulang.
    if (this.open.delete(mint) && !keepTradeCount)
      this.tradesToday = Math.max(0, this.tradesToday - 1);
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
  try { return !!killFile && fs.existsSync(killFile); } catch { return !!killFile; } // error fs = fail-closed
}

// ---- Eksekusi dormant: PumpPortal local / Jupiter ----
export class Executor {
  constructor({ env = process.env, cfg = {}, fetchFn = fetch, rpcUrl = null } = {}) {
    this.env = env; this.fetchFn = fetchFn;
    this.cfg = { route: 'pumpportal', slippagePct: 15, priorityFeeSol: 0.0005,
      // Konfirmasi on-chain sesudah send: signature terkirim belum
      // berarti sukses (slippage/blockhash bisa gagal sesudahnya).
      // Percepat 2026-12-13: poll konfirmasi rapat di awal (200ms,
      // melonggar sesudah 4 dtk), buy/sell hanya MENUNGGU konfirmasi
      // sebentar (3/6 dtk) lalu status diputuskan di latar oleh
      // timer cek ulang — dulu buy/sell memblokir sampai 20 dtk +
      // fetch delta, jam exit baru jalan sesudahnya dan close
      // tercatat jauh lewat 20 dtk. Anti-dobel tidak berubah:
      // timeout = signature dicek dulu, tidak pernah kirim ulang
      // membabi buta. skipPreflight: simulasi RPC sebelum forward
      // menambah latensi; tx gagal tetap terdeteksi konfirmasi dan
      // di-retry slippage naik (fee tx gagal kecil).
      confirmTimeoutMs: 20000, confirmPollMs: 200,
      buyConfirmWaitMs: 3000, sellConfirmWaitMs: 6000,
      skipPreflight: true, sendMaxRetries: 2, parallelSend: true, ...cfg };
    // Clamp config eksekusi: salah ketik tidak boleh jadi fee/slippage raksasa.
    this.cfg.slippagePct = Math.min(90, Math.max(0.1, Number(this.cfg.slippagePct) || 15));
    this.cfg.priorityFeeSol = Math.min(0.01, Math.max(0, Number(this.cfg.priorityFeeSol) || 0));
    if (!['pumpportal', 'jupiter'].includes(this.cfg.route)) this.cfg.route = 'pumpportal';
    this.mode = liveMode(env);
    // Satu sumber endpoint dengan stream (rpc-endpoints.js):
    // SOLANA_RPC_URL > SOLANA_RPC_URLS > HELIUS_API_KEY > publik.
    this.rpcUrls = rpcUrlsFromEnv(env, rpcUrl);
    this.rpcIdx = 0;
    this.rpcUrl = this.rpcUrls[0];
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
      catch (e) { this._wallet = null; this.walletError = 'private key tidak valid'; }
    }
    return this._wallet;
  }
  readiness() {
    const w = this.wallet();
    return {
      dryRun: this.mode.dryRun, liveConfirmed: this.mode.confirmed, live: this.mode.live,
      route: this.cfg.route, rpc: redactRpcUrl(this.rpcUrl), walletConfigured: !!w,
      walletPublicKey: w ? w.publicKey : null,
      walletError: this.walletError || null,
      walletBalanceSol: this.walletBalance.sol,
      walletBalanceAt: this.walletBalance.at,
      walletBalanceError: this.walletBalance.error,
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
        const res = await this._rpc('getBalance',
          [this.wallet().publicKey, { commitment: 'confirmed' }], 10000);
        const lamports = res?.value;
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
  _rotateRpc() {
    if (this.rpcUrls.length > 1) {
      this.rpcIdx = (this.rpcIdx + 1) % this.rpcUrls.length;
      this.rpcUrl = this.rpcUrls[this.rpcIdx];
    }
  }
  async _rpc(method, params, timeoutMs = 10000) {
    let lastErr;
    for (let attempt = 0; attempt < Math.min(3, this.rpcUrls.length); attempt++) {
      try {
        const r = await this.fetchFn(this.rpcUrl, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (r.status === 429) { const e = new Error(`rpc ${method}: 429`); e.status = 429; throw e; }
        const j = await r.json();
        if (j.error) throw new Error(`rpc ${method}: ${j.error.message || JSON.stringify(j.error)}`);
        return j.result;
      } catch (e) { lastErr = e; this._rotateRpc(); }
    }
    throw lastErr;
  }
  // Tunggu status signature: confirmed/finalized = sukses, err =
  // gagal definitif di chain, timeout = belum diketahui (jangan
  // kirim ulang membabi buta: tx pertama bisa saja mendarat).
  async confirmSignature(signature, { timeoutMs = null, pollMs = null,
      searchTransactionHistory = false } = {}) {
    const startedAt = Date.now();
    const deadline = startedAt + (timeoutMs ?? this.cfg.confirmTimeoutMs ?? 20000);
    const poll = pollMs ?? this.cfg.confirmPollMs ?? 200;
    let lastError = null, seen = false, polls = 0;
    for (;;) {
      polls++;
      try {
        // searchTransactionHistory=false untuk tx segar (lebih cepat
        // di RPC); pemanggil signature lama mengeset true eksplisit.
        // Timeout per poll pendek: satu RPC menggantung tidak boleh
        // memakan seluruh jendela konfirmasi.
        const res = await this._rpc('getSignatureStatuses',
          [[signature], { searchTransactionHistory }], 2500);
        // RPC menjawab: error poll sebelumnya tidak lagi berarti
        // status tidak diketahui. seen=false + lastError=null =
        // signature memang tidak pernah terlihat chain.
        lastError = null;
        const st = res?.value?.[0];
        if (st) seen = true;
        if (st?.err) return { status: 'failed', err: st.err, slot: st.slot ?? null, seen,
          polls, elapsedMs: Date.now() - startedAt };
        if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized'))
          return { status: 'confirmed', confirmationStatus: st.confirmationStatus, slot: st.slot ?? null, seen,
            polls, elapsedMs: Date.now() - startedAt };
      } catch (e) { lastError = String(e.message || e).slice(0, 200); }
      if (Date.now() >= deadline) return { status: 'timeout', lastError, seen,
        polls, elapsedMs: Date.now() - startedAt };
      // Rapat di awal (tx normal confirmed <2 dtk), longgar sesudah
      // 4 dtk supaya tidak membakar kuota RPC/Helius saat macet.
      const interval = Date.now() - startedAt < 4000 ? poll : Math.max(poll, 600);
      await new Promise(r => setTimeout(r, Math.min(interval, Math.max(0, deadline - Date.now()))));
    }
  }
  // Delta SOL wallet dari tx terkonfirmasi (meta pre/post balance
  // fee payer = wallet kita): PnL nyata termasuk fee/rent, bukan
  // model harga stream. null bila tidak terbaca.
  async txSolDelta(signature) {
    const pub = this.wallet()?.publicKey;
    if (!pub || !signature) return null;
    for (let i = 0; i < 4; i++) {
      try {
        const tx = await this._rpc('getTransaction',
          [signature, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }], 5000);
        const keys = tx?.transaction?.message?.accountKeys || [];
        const idx = keys.findIndex(k => (typeof k === 'string' ? k : k.pubkey) === pub);
        const pre = tx?.meta?.preBalances?.[idx], post = tx?.meta?.postBalances?.[idx];
        if (idx >= 0 && typeof pre === 'number' && typeof post === 'number')
          return +((post - pre) / 1e9).toFixed(9);
      } catch { /* coba lagi */ }
      if (i < 3) await new Promise(r => setTimeout(r, 200));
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
        { encoding: 'jsonParsed', commitment: 'confirmed' }], 4000);
    let total = 0n, decimals = null;
    for (const a of res?.value || []) {
      const ta = a?.account?.data?.parsed?.info?.tokenAmount;
      if (ta?.amount != null) total += BigInt(ta.amount);
      if (ta?.decimals != null) decimals = ta.decimals;
    }
    return { raw: total, decimals: decimals ?? 6 };
  }
  async tokenBalanceRaw(mint) { return (await this.tokenBalance(mint)).raw; }
  async _sendSigned(txBytes, maxDebitSol = 0.2) {
    validateTxDebit(txBytes, this.wallet(), maxDebitSol);
    const signed = signSerializedTx(txBytes, this.wallet());
    // Signature diketahui lokal SEBELUM kirim (signature pertama tx):
    // bila respons RPC hilang/timeout, status tetap bisa dicek dan
    // tx tidak dikirim ulang membabi buta (anti dobel buy/sell).
    const signature = txSignatureForWallet(signed, this.wallet());
    const sentAt = Date.now();
    const sendBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction',
      params: [signed.toString('base64'), { encoding: 'base64',
        skipPreflight: this.cfg.skipPreflight !== false,
        maxRetries: this.cfg.sendMaxRetries ?? 2 }] });
    // Kirim tx IDENTIK (signature sama) paralel ke endpoint kedua:
    // balapan landing tanpa risiko dobel — jaringan mendupe tx yang
    // sama persis. Fire-and-forget, hasil utama dari endpoint aktif.
    if (this.cfg.parallelSend !== false && this.rpcUrls.length > 1) {
      const alt = this.rpcUrls.find(u => u !== this.rpcUrl);
      if (alt) this.fetchFn(alt, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: sendBody,
        signal: AbortSignal.timeout(8000) }).catch(() => {});
    }
    let j;
    try {
      const r = await this.fetchFn(this.rpcUrl, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: sendBody,
        signal: AbortSignal.timeout(8000),
      });
      j = await r.json();
    } catch (e) {
      // Respons hilang: tx mungkin mendarat. Cek status signature
      // lokal; hanya timeout yang diteruskan sebagai belum diketahui.
      const conf = await this.confirmSignature(signature,
        { timeoutMs: this.cfg.buyConfirmWaitMs ?? 3000 });
      if (conf.status === 'confirmed') return { signature, confirmation: 'confirmed', sentAt };
      if (conf.status === 'failed') {
        const err = new Error(`tx gagal on-chain: ${JSON.stringify(conf.err)}`);
        err.signature = signature; err.txFailed = true; throw err;
      }
      return { signature, confirmation: 'timeout', sentAt, sendError: String(e.message || e).slice(0, 200) };
    }
    if (j.error) {
      // Error RPC bisa berarti preflight gagal (tidak mendarat) atau
      // tx sudah diproses. Verifikasi singkat sebelum menyimpulkan.
      const conf = await this.confirmSignature(signature, { timeoutMs: 2000 });
      if (conf.status === 'confirmed') return { signature, confirmation: 'confirmed', sentAt };
      const err = new Error(`rpc send: ${j.error.message || JSON.stringify(j.error)}`);
      err.signature = signature;
      if (conf.status === 'failed') err.txFailed = true;
      throw err;
    }
    return { signature: j.result || signature, confirmation: null, sentAt };
  }
  async _buildPumpportal(action, mint, amount, denominatedInSol, slippagePct = null) {
    const r = await this.fetchFn('https://pumpportal.fun/api/trade-local', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        publicKey: this.wallet().publicKey, action, mint, amount,
        denominatedInSol: denominatedInSol ? 'true' : 'false',
        slippage: slippagePct ?? this.cfg.slippagePct,
        priorityFee: this.cfg.priorityFeeSol,
        // Sell 'auto': token bisa sudah migrasi ke PumpSwap dalam
        // 18 dtk hold; pool 'pump' memaksa bonding curve yang sudah
        // tutup. Buy tetap 'pump' (universe bonding curve).
        pool: action === 'sell' ? 'auto' : 'pump',
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`pumpportal http ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return Buffer.from(await r.arrayBuffer());
  }
  async _buildJupiter(action, mint, amountSol, tokenAmountRaw, slippagePct = null) {
    const SOL = 'So11111111111111111111111111111111111111112';
    const inputMint = action === 'buy' ? SOL : mint;
    const outputMint = action === 'buy' ? mint : SOL;
    let amt;
    if (action === 'buy') amt = Math.round(amountSol * 1e9);
    else {
      // Sell jumlah saldo sebenarnya, bukan estimasi harga entry.
      amt = tokenAmountRaw != null ? String(tokenAmountRaw) : '0';
      if (!(amt > 0)) throw sellZeroBalanceError(mint);
    }
    const q = await this.fetchFn(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amt}&slippageBps=${Math.round((slippagePct ?? this.cfg.slippagePct) * 100)}`,
      { signal: AbortSignal.timeout(8000) });
    if (!q.ok) throw new Error(`jupiter quote http ${q.status}`);
    const quote = await q.json();
    const s = await this.fetchFn('https://lite-api.jup.ag/swap/v1/swap', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: this.wallet().publicKey, wrapAndUnwrapSol: true }),
      signal: AbortSignal.timeout(8000),
    });
    if (!s.ok) throw new Error(`jupiter swap http ${s.status}`);
    const { swapTransaction } = await s.json();
    return Buffer.from(swapTransaction, 'base64');
  }
  // amount: buy = SOL; sell = persen string (pumpportal) / token raw (jupiter)
  // baselinePromise (buy): saldo pra-buy dibaca PARALEL dengan build
  // tx dan hanya ditunggu tepat sebelum kirim — semantik baseline
  // utuh (dibaca sebelum buy mendarat), latensi serial hilang.
  // prefetchedBalance (sell): saldo dibaca sebelum deadline exit;
  // dipakai hanya bila segar (<4 dtk) dan > baseline, selain itu
  // baca ulang segar (stale nol tidak boleh menutup posisi).
  async execute(action, mint, { amountSol = null, tokenAmountRaw = null,
      slippagePct = null, baselineRaw = null, baselinePromise = null,
      prefetchedBalance = null } = {}) {
    if (!this.mode.live)
      return { simulated: true, dryRun: this.mode.dryRun, route: this.cfg.route, action, mint, amountSol };
    if (!this.wallet()) throw new Error('live tapi SOLANA_PRIVATE_KEY tidak ada/tidak valid di env');
    const t0 = Date.now();
    const timing = { balanceMs: 0, buildMs: 0, sendMs: 0, confirmMs: 0,
      totalMs: 0, sentAt: null, confirmedAt: null, balancePrefetched: false };
    let sellAmount = null, sellBalanceRaw = null;
    if (action === 'sell') {
      const tb = Date.now();
      const base = baselineRaw != null ? BigInt(baselineRaw) : 0n;
      let bal = null;
      if (prefetchedBalance && Date.now() - prefetchedBalance.at < 4000
          && BigInt(prefetchedBalance.raw) > base) {
        bal = { raw: BigInt(prefetchedBalance.raw), decimals: prefetchedBalance.decimals ?? 6 };
        timing.balancePrefetched = true;
      } else bal = await this.tokenBalance(mint);
      timing.balanceMs = Date.now() - tb;
      const raw = bal.raw > base ? bal.raw - base : 0n;
      if (raw <= 0n) throw sellZeroBalanceError(mint);
      sellBalanceRaw = raw.toString();
      sellAmount = formatTokenUiAmount(raw, bal.decimals);
      if (this.cfg.route === 'jupiter') tokenAmountRaw = raw.toString();
    }
    const tBuild = Date.now();
    const txBytes = this.cfg.route === 'jupiter'
      ? await this._buildJupiter(action, mint, amountSol, tokenAmountRaw, slippagePct)
      : await this._buildPumpportal(action, mint,
          action === 'buy' ? amountSol : sellAmount,
          action === 'buy', slippagePct);
    timing.buildMs = Date.now() - tBuild;
    if (baselinePromise) await baselinePromise.catch(() => null);
    const tSend = Date.now();
    const sent = await this._sendSigned(txBytes,
      action === 'buy' ? amountSol + 0.05 : 0.05);
    timing.sendMs = Date.now() - tSend;
    timing.sentAt = sent.sentAt || tSend;
    const signature = sent?.signature || null;
    if (!signature) throw new Error(`${action} live terkirim tanpa signature`);
    // Konfirmasi on-chain: tx gagal (slippage/blockhash) = error,
    // bukan posisi/order sukses. Tunggu hanya sebentar (buy 3 dtk,
    // sell 6 dtk): timeout diteruskan berlabel dan diputuskan di
    // latar (timer cek ulang), TIDAK kirim ulang — anti-dobel utuh.
    let confirmation = sent.confirmation || null;
    if (!confirmation) {
      const waitMs = action === 'buy'
        ? (this.cfg.buyConfirmWaitMs ?? 3000)
        : (this.cfg.sellConfirmWaitMs ?? 6000);
      const conf = await this.confirmSignature(signature, { timeoutMs: waitMs });
      timing.confirmMs = conf.elapsedMs ?? 0;
      if (conf.status === 'failed') {
        const err = new Error(`tx ${action} gagal on-chain: ${JSON.stringify(conf.err)}`);
        err.signature = signature; err.txFailed = true; throw err;
      }
      confirmation = conf.status;
    }
    if (confirmation === 'confirmed') timing.confirmedAt = Date.now();
    // Delta SOL buy TIDAK ditunggu di sini (dulu getTransaction +
    // retry menahan jam exit): engine mengambilnya di latar / saat
    // close. Sell tetap mengambil delta untuk PnL nyata.
    const solDelta = action === 'sell' && confirmation === 'confirmed'
      ? await this.txSolDelta(signature).catch(() => null) : null;
    timing.totalMs = Date.now() - t0;
    return { simulated: false, route: this.cfg.route, action, mint, amountSol,
      sellAmount, sellBalanceRaw, slippagePct: slippagePct ?? this.cfg.slippagePct,
      signature, confirmation, solDelta, timing,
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
  const r = String(reason || '').replace(/^saldo_wallet_[^<]+/, 'saldo_wallet_kurang');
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
  lolos_bersih: 'Lolos bersih', ditolak_unverified: 'Ditolak unverified',
  ditolak_filter: 'Ditolak filter', order_dibuka: 'Order dibuka',
  lolos_tidak_order: 'Lolos, tidak order (risk/error)',
};
export class FilterComparison {
  constructor(cfg = {}, onClose = () => {}) {
    this.cfg = { exitSec: 60, sizeSol: 0.1, roundTripCostPct: 3,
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
      keys.push(['lolos_bersih']);
      keys.push([c.ordered ? 'order_dibuka' : 'lolos_tidak_order']);
    } else {
      keys.push(['ditolak_filter']);
      if (c.unverified.length) keys.push(['ditolak_unverified']);
    }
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
      'ditolak_filter', 'ditolak_unverified', 'order_dibuka', 'lolos_tidak_order'];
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
// filter hard-reject DAN unverified = tidak order di kedua mode
// (keputusan user 2026-12-13: tolak unverified, saring sampah).
export class LiveEngine {
  constructor({ cfg = {}, env = process.env, log = () => {}, fetchFn = fetch, killFile = null, enrichmentEnabled = true } = {}) {
    this.cfg = {
      tier: 'choomr60', sizeSol: 0.1, exitSec: 60, tpPct: null, slPct: null,
      // Filter RugCheck pra-hitung/cache, TIDAK memblokir entry
      // menunggu fetch (gap harga sinyal->keputusan -2,68pp sesi
      // 4,71 jam): keputusan sinkron dari cache pada harga sinyal.
      // Cache miss / data belum terindeks = unverified DITOLAK
      // paper dan live sama (2026-12-13), jadi prefetch yang
      // menentukan berapa kandidat bisa lolos bersih.
      filterNonBlocking: true, prefetchMaxInFlight: 6, prefetchMaxQueue: 300,
      // TTL cache dibedakan: lengkap 60dtk, belum terindeks 8dtk,
      // gagal/null 5dtk (dulu semua 60dtk: satu timeout mengunci mint
      // semenit tanpa retry). Refresh-ahead: cache lengkap umur
      // >=40dtk diperbarui di latar sambil tetap dilayani.
      enrichIncompleteCacheSec: 8, enrichFailCacheSec: 5,
      enrichRefreshAfterSec: 20, prefetchRateLimitPauseSec: 15,
      // Sell live WAJIB terkirim (bug 2026-12-13: order_exit
      // order:null 4/5, posisi tertinggal di wallet). Retry dengan
      // backoff; catatan posisi TIDAK ditutup sebelum ada signature
      // sell. Semua retry gagal -> posisi tetap terbuka berlabel
      // exitPending dan sweep mencoba lagi berkala.
      sellRetryAttempts: 5, sellRetryDelayMs: 400, sellRetrySweepDelayMs: 2000,
      // Cek ulang sell/buy unconfirmed via timer 1 dtk (bukan sweep
      // 5 dtk); saldo sell dibaca 2 dtk sebelum deadline supaya
      // sell terkirim tepat deadline, bukan deadline+RPC saldo.
      sellRecheckMs: 1000, buyRecheckMs: 700, sellBalancePrefetchMs: 2000,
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
      // Buy terkirim tapi konfirmasi timeout: blockhash tx kedaluwarsa
      // sesudah ±150 blok, jadi buy yang signature-nya tidak pernah
      // terlihat chain sesudah batas ini TIDAK AKAN mendarat lagi.
      // Diputuskan expired/closed (dengan cek saldo token), bukan
      // ditahan selamanya (posisi 943A68eU tertahan 532 dtk,
      // sell_zero_balance_buy_unconfirmed berulang, 2026-12-13).
      buyUnconfirmedMaxWaitSec: 120,
      // Modal acuan saldo paper order (sama dengan acuan risk guard
      // 0,5 SOL); hanya akuntansi tampilan, bukan syarat order.
      paperStartBalanceSol: 0.5,
      roundTripCostPct: 3, enrichTimeoutMs: 4000, enrichCacheSec: 30,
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
    this.stats = { execTiming: { buy: { n: 0, buildMs: 0, sendMs: 0, confirmMs: 0, totalMs: 0 },
        sell: { n: 0, balanceMs: 0, buildMs: 0, sendMs: 0, confirmMs: 0, totalMs: 0 } },
      candidates: 0, bundleReject: 0, filterPass: 0, filterReject: 0, unverified: 0, riskReject: 0, orders: 0, exits: 0, errors: 0, filterCacheHit: 0, filterCacheMiss: 0, prefetchStarted: 0, prefetchDone: 0, prefetchDropped: 0, prefetchFailed: 0, prefetchRateLimited: 0, prefetchEvicted: 0, sellFailures: 0, sellRetries: 0, sellZeroBalance: 0, sellExhausted: 0, buyExpired: 0, paperUnverifiedOrders: 0, paperCleanOrders: 0, unverifiedOrders: 0, cleanOrders: 0 };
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
          buyUnconfirmed: !!p.buyUnconfirmed, buySentAt: p.buySentAt || null,
          exitPending: !!p.exitPending, exitReason: p.exitReason || null,
          sellAttempts: p.sellAttempts || 0, lastSellError: p.lastSellError || null,
          nextSellRetryAt: p.nextSellRetryAt || null,
          pendingSell: p.pendingSell || null, pendingSellAt: p.pendingSellAt || null,
          sellExhausted: !!p.sellExhausted, buyExpired: !!p.buyExpired,
          baselineRaw: p.baselineRaw ?? null, intent: !!p.intent,
          unverified: p.unverified || [],
        })),
        risk: { day: this.risk.day, dailyPnlSol: this.risk.dailyPnlSol,
          tradesToday: this.risk.tradesToday,
          consecutiveLosses: this.risk.consecutiveLosses,
          cooldownUntil: this.risk.cooldownUntil },
        realizedPnlSol: this.realizedPnlSol, closedTrades: this.closedTrades,
        stats: this.stats,
      };
      // Folder data dibuat otomatis bila belum ada (clone baru).
      fs.mkdirSync(path.dirname(this.cfg.stateFile), { recursive: true });
      const tmp = `${this.cfg.stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      const fd = fs.openSync(tmp, 'r'); fs.fsyncSync(fd); fs.closeSync(fd);
      fs.renameSync(tmp, this.cfg.stateFile); // atomik: tidak korup saat crash
      this._persistOk = true;
    } catch (e) { this._persistOk = false; this._err('persist', null, e); }
  }
  _restoreLiveState() {
    if (!this.executor.mode.live || !this.cfg.stateFile) return;
    let data;
    try { data = JSON.parse(fs.readFileSync(this.cfg.stateFile, 'utf8')); }
    catch (e) {
      if (e.code !== 'ENOENT') {
        // State korup: posisi/cap bisa hilang — halt entry, jangan
        // reset diam-diam lalu trading buta.
        this._stateHalt = 'live_state_korup';
        this._rec('live_state_corrupt_halt', { error: String(e.message).slice(0, 200) });
      }
      return;
    }
    const pub = this.executor.wallet()?.publicKey || null;
    if (data.walletPublicKey && pub && data.walletPublicKey !== pub) {
      this._stateHalt = 'live_state_wallet_mismatch';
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
    // Baca saldo token SEBELUM deadline (live): di deadline sell
    // langsung build+kirim. Hasil basi/nol tidak dipakai executor.
    if (this.executor.mode.live && delay > 0) {
      const preMs = Math.max(0, delay - (this.cfg.sellBalancePrefetchMs ?? 2000));
      if (pos.balancePrefetchTimer) clearTimeout(pos.balancePrefetchTimer);
      pos.balancePrefetchTimer = setTimeout(() => {
        if (!this.positions.has(pos.mint)) return;
        this.executor.tokenBalance(pos.mint).then(b => {
          pos.prefetchedBalance = { raw: b.raw.toString(), decimals: b.decimals, at: Date.now() };
        }).catch(() => {});
      }, preMs);
      pos.balancePrefetchTimer.unref?.();
    }
  }
  _recordTiming(action, order) {
    const t = order?.timing; if (!t || !this.stats.execTiming?.[action]) return;
    const a = this.stats.execTiming[action];
    a.n++; a.buildMs += t.buildMs || 0; a.sendMs += t.sendMs || 0;
    a.confirmMs += t.confirmMs || 0; a.totalMs += t.totalMs || 0;
    if (action === 'sell') a.balanceMs += t.balanceMs || 0;
  }
  // Timer cek ulang buy unconfirmed (700ms): keputusan confirmed/
  // failed/expired tidak menunggu sweep 5 dtk.
  _scheduleBuyCheck(pos) {
    if (!pos.buyUnconfirmed || pos.buyCheckTimer) return;
    pos.buyCheckTimer = setTimeout(() => {
      pos.buyCheckTimer = null;
      if (!this.positions.has(pos.mint) || !pos.buyUnconfirmed) return;
      this._checkBuyConfirmation(pos)
        .then(() => this._scheduleBuyCheck(pos))
        .catch(e => this._err('buy_confirm', pos.mint, e));
    }, this.cfg.buyRecheckMs ?? 700);
    pos.buyCheckTimer.unref?.();
  }
  // Timer cek ulang sell unconfirmed (1 dtk): signature lama dicek
  // dulu di _close, tidak ada kirim dobel.
  _scheduleSellRecheck(pos) {
    if (pos.sellRecheckTimer) return;
    pos.sellRecheckTimer = setTimeout(() => {
      pos.sellRecheckTimer = null;
      if (!this.positions.has(pos.mint) || pos.sellExhausted) return;
      const price = this.stream.get(pos.mint)?.lastPriceSol || pos.entryPriceSol;
      this._close(pos, price, pos.exitReason || 'time_last_known')
        .catch(e => this._err('exit', pos.mint, e));
    }, this.cfg.sellRecheckMs ?? 1000);
    pos.sellRecheckTimer.unref?.();
  }
  _rec(event, obj) {
    const rec = { event, at: Date.now(), mode: this.executor.mode.live ? 'live' : 'paper', ...obj };
    this.recent.unshift(rec); this.recent.length = Math.min(this.recent.length, 20);
    this.log(rec); return rec;
  }
  onTrade(trade, now = Date.now()) {
    let s = this.stream.get(trade.mint);
    if (!s) { s = { trades: [], lastPriceSol: null, lastAt: now }; this.stream.set(trade.mint, s); }
    else { this.stream.delete(trade.mint); this.stream.set(trade.mint, s); } // LRU touch
    // Jendela bergeser 30 menit untuk proksi fee/top3: kumulatif
    // seumur sesi membuat fee ratio akhirnya selalu lolos dan top3
    // terdilusi; agregat pseudo-buyer juga merusak ranking top3.
    s.trades.push({ at: now, owner: trade.owner, side: trade.side, sol: trade.sol || 0 });
    const cutoff = now - 1800e3;
    while (s.trades.length && s.trades[0].at < cutoff) s.trades.shift();
    if (s.trades.length > 5000) s.trades.splice(0, s.trades.length - 5000);
    if (trade.priceSol) s.lastPriceSol = trade.priceSol;
    s.lastAt = now;
    if (this.stream.size > 5000 && now - (this._lastCleanupAt || 0) > 5000) { this._lastCleanupAt = now; this.cleanup(now); }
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
    const cutoff = Date.now() - 1800e3;
    let volume = 0; const buyers = new Map();
    for (const t of s.trades) {
      if (t.at < cutoff) continue;
      volume += t.sol;
      if (t.side === 'buy') buyers.set(t.owner, (buyers.get(t.owner) || 0) + t.sol);
    }
    const buys = [...buyers.values()].sort((a, b) => b - a);
    const total = buys.reduce((a, b) => a + b, 0);
    return {
      cumVolumeSol: +volume.toFixed(4), mcSol, windowSec: 1800,
      top3BuyerShare: total ? +(buys.slice(0, 3).reduce((a, b) => a + b, 0) / total).toFixed(3) : null,
    };
  }
  _cacheComplete(value) {
    const minHolders = { ...DEFAULT_FILTERS, ...this.cfg.filters }.minHolders;
    return !!value && value.totalHolders >= minHolders
      && ['devPct', 'top10Pct', 'largestPct', 'insiderPct', 'scoreNormalised']
        .every(k => Number.isFinite(value[k]))
      && !!value.creator && value.rugged !== undefined
      && value.mintAuthority !== undefined && value.freezeAuthority !== undefined;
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
      try { value = await fetchRugCheck(mint, this.fetchFn, this.cfg.enrichTimeoutMs); this._enrichErrorStreak = 0; }
      catch (e) {
        error = String(e.message || e).slice(0, 120);
        this.stats.prefetchFailed++;
        if (e.status === 429) { // hormati rate limit API publik: jeda prefetch
          this.stats.prefetchRateLimited++;
          const pauseSec = Math.max(this.cfg.prefetchRateLimitPauseSec ?? 15, e.retryAfterSec || 0);
          this.prefetchPausedUntil = Date.now() + pauseSec * 1000;
        } else {
          // RugCheck down/403/5xx: backoff global bertingkat, bukan
          // menghantam terus per mint.
          this._enrichErrorStreak = (this._enrichErrorStreak || 0) + 1;
          if (this._enrichErrorStreak >= 5)
            this.prefetchPausedUntil = Date.now()
              + Math.min(120, 5 * 2 ** Math.min(5, this._enrichErrorStreak - 5)) * 1000;
        }
      }
      this.enrichCache.delete(mint); this.enrichCache.set(mint, { at: Date.now(), value, ttlMs: this._cacheTtlMs(value), error });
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
        if (ageMs < (this.cfg.enrichRefreshAfterSec ?? 20) * 1000) return false;
        force = true; // refresh-ahead: paksa fetch, cache tetap dilayani
      } else if (ageMs < c.ttlMs && priority < 90) return false; // backoff; prioritas sinyal menembus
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
    // Job basi >20 dtk dibuang: mint sudah tidak relevan, kuota hemat.
    const qCutoff = Date.now() - 20000;
    const before = this.prefetchQueue.length;
    this.prefetchQueue = this.prefetchQueue.filter(q => q.at >= qCutoff || q.priority >= 90);
    this.stats.prefetchDropped += before - this.prefetchQueue.length;
    while (this.prefetchQueue.length) {
      let bestIdx = 0;
      for (let i = 1; i < this.prefetchQueue.length; i++)
        if (this.prefetchQueue[i].priority > this.prefetchQueue[bestIdx].priority) bestIdx = i;
      // Slot cadangan: prioritas >=90 boleh melebihi cap +2.
      const cap = (this.cfg.prefetchMaxInFlight ?? 6)
        + (this.prefetchQueue[bestIdx].priority >= 90 ? 2 : 0);
      if (this.prefetchInFlight.size >= cap) break;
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
  // Cache kedaluwarsa TIDAK dilayani (kandidat jadi unverified
  // dan ditolak, prefetch dipicu untuk berikutnya); cache
  // lengkap yang menua dilayani sambil refresh di latar.
  _enrichCached(mint) {
    const c = this.enrichCache.get(mint);
    if (c && Date.now() - c.at < (c.ttlMs ?? this.cfg.enrichCacheSec * 1000)) {
      if (this._cacheComplete(c.value)) this.stats.filterCacheHit++;
      else this.stats.filterCacheMiss++;
      if (this._cacheComplete(c.value)
        && Date.now() - c.at >= (this.cfg.enrichRefreshAfterSec ?? 20) * 1000)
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
    // Pertahanan kedua gate bundle syarat utama (gate pertama di
    // index.js sebelum sinyal diterbitkan): bila cfg.minBundlePct
    // diset (produksi: 10), order paper/live hanya untuk bundle
    // terukur > ambang; <= ambang / tidak terukur ditolak di sini
    // juga supaya jalur order tidak bisa melewati gate sinyal.
    if (this.cfg.minBundlePct != null) {
      const gate = evaluateBundleGate(sig.bundle, this.cfg.minBundlePct);
      if (!gate.pass) {
        this.stats.bundleReject++;
        return this._rec('bundle_reject', { tier: tierName, mint: sig.mint,
          bundle: sig.bundle ?? null, reason: gate.reason });
      }
    }
    this.stats.candidates++;
    const t0 = Date.now();
    // Non-blocking (default versi tes): pakai cache pra-hitung saja,
    // entry pada harga sinyal. Mode lama hanya bila config mematikan.
    const enrich = this.cfg.filterNonBlocking ? this._enrichCached(sig.mint) : await this._enrich(sig.mint);
    const streamStats = this._streamStats(sig.pool || sig.mint, sig.mcSol);
    const verdict = evaluateFilters(enrich, streamStats.cumVolumeSol == null && sig.pool ? this._streamStats(sig.mint, sig.mcSol) : streamStats, this.cfg.filters);
    const base = { tier: tierName, mint: sig.mint, decisionDelayMs: Date.now() - t0,
      filterNonBlocking: !!this.cfg.filterNonBlocking,
      filter: verdict, entryPriceSol: sig.entryPriceSol || this.stream.get(sig.mint)?.lastPriceSol };
    const compare = this.filterCompare.start({ mint: sig.mint, at: sig.at || Date.now(),
      entryPriceSol: base.entryPriceSol, pass: verdict.pass,
      reasons: verdict.reasons, unverified: verdict.unverified });
    if (verdict.unverified.length) this.stats.unverified++;
    if (!verdict.pass) {
      // Hard reason ATAU unverified (cache miss / RugCheck belum
      // terindeks / field hilang): ditolak, tidak order, paper dan
      // live sama. Kandidat tetap dinilai shadow filterCompare
      // supaya biaya penolakan ini terukur, bukan dibuang diam-diam
      // dari statistik.
      this.stats.filterReject++;
      return this._rec('filter_reject', { ...base,
        reasons: [...verdict.reasons,
          ...verdict.unverified.map(u => `unverified_${u}`)] });
    }
    this.stats.filterPass++;
    if (this.executor.mode.live && (this._stateHalt || this._persistOk === false || !this.executor.wallet())) {
      this.stats.riskReject++;
      const reasons = [this._stateHalt || (this._persistOk === false ? 'persist_state_gagal' : 'wallet_live_tidak_siap')];
      if (compare) compare.riskReasons = reasons;
      return this._rec('risk_reject', { ...base, reasons });
    }
    const risk = this.risk.canOpen(sig.mint, this.cfg.sizeSol);
    if (!risk.ok) { this.stats.riskReject++; if (compare) compare.riskReasons = risk.reasons; return this._rec('risk_reject', { ...base, reasons: risk.reasons }); }
    // Saldo wallet diketahui tidak cukup (size + cadangan fee/rent):
    // tolak sebelum kirim, jangan bakar fee tx yang pasti gagal.
    const wb = this.executor.walletBalance;
    const openExposure = [...this.risk.open.values()].reduce((a, x) => a + (x.sizeSol || 0), 0);
    const needSol = openExposure + this.cfg.sizeSol + 0.01;
    if (this.executor.mode.live && (wb.sol == null || !wb.at || Date.now() - wb.at > 15000 || wb.sol < needSol)) {
      this.stats.riskReject++;
      this.executor.refreshWalletBalance().catch(() => {});
      const reasons = [wb.sol == null || !wb.at || Date.now() - wb.at > 15000
        ? 'saldo_wallet_belum_diketahui_basi'
        : `saldo_wallet_${wb.sol}<exposure+size+fee_${needSol.toFixed(3)}`];
      if (compare) compare.riskReasons = reasons;
      return this._rec('risk_reject', { ...base, reasons });
    }
    // Reservasi slot risk SINKRON sebelum await buy: sinyal paralel
    // tidak bisa sama-sama lolos maks posisi/cap harian/mint sama
    // selagi buy pertama belum selesai (race lama).
    this.risk.recordOpen(sig.mint, this.cfg.sizeSol);
    const buyStartedAt = Date.now();
    // Baseline saldo token pra-buy: sell hanya menjual delta posisi,
    // sisa lama/manual tidak ikut; expiry membandingkan ke baseline.
    let baselineRaw = null, baselinePromise = null;
    if (this.executor.mode.live) {
      // Baseline dibaca paralel dengan build tx buy (executor hanya
      // menunggu tepat sebelum kirim): hemat satu RPC serial.
      baselinePromise = this.executor.tokenBalanceRaw(sig.mint)
        .then(v => v.toString()).catch(() => null);
      // Intent dipersist SEBELUM execute: crash/restart saat buy
      // in-flight tidak meninggalkan token yatim tanpa catatan.
      const intent = { mint: sig.mint, tier: tierName, openedAt: sig.at || buyStartedAt,
        entryPriceSol: base.entryPriceSol, entryMcSol: mcSolFromPrice(base.entryPriceSol),
        sizeSol: this.cfg.sizeSol, order: null, buySolDelta: null,
        buySentAt: buyStartedAt, buyUnconfirmed: true, intent: true, baselineRaw,
        unverified: [...verdict.unverified] };
      this.positions.set(sig.mint, intent);
      baselinePromise.then(v => { baselineRaw = v; intent.baselineRaw = v; });
      this._persistLiveState();
      if (this._persistOk === false) {
        this.positions.delete(sig.mint); this.risk.cancelOpen(sig.mint);
        this.stats.riskReject++;
        return this._rec('risk_reject', { ...base, reasons: ['persist_intent_gagal'] });
      }
    }
    let order;
    try {
      // Kill switch dicek ulang tepat sebelum kirim.
      if (this.risk.killCheck()) throw new Error('kill_switch_aktif_sebelum_buy');
      order = await this.executor.execute('buy', sig.mint,
        { amountSol: this.cfg.sizeSol, baselinePromise });
      if (baselinePromise) baselineRaw = await baselinePromise.catch(() => null);
      if (this.executor.mode.live && !order?.signature)
        throw new Error('buy live terkirim tanpa signature');
    } catch (e) {
      // Error ambigu ber-signature (bukan gagal on-chain): tx bisa
      // mendarat belakangan — jadikan posisi buyUnconfirmed yang
      // diputuskan sesudah blockhash expiry, bukan dibuang yatim.
      if (this.executor.mode.live && e.signature && !e.txFailed) {
        const pos = this.positions.get(sig.mint) || { mint: sig.mint, tier: tierName,
          openedAt: sig.at || buyStartedAt, entryPriceSol: base.entryPriceSol,
          entryMcSol: mcSolFromPrice(base.entryPriceSol), sizeSol: this.cfg.sizeSol,
          buySentAt: buyStartedAt, baselineRaw };
        pos.order = { signature: e.signature, confirmation: 'timeout', sendError: String(e.message).slice(0, 200) };
        pos.buyUnconfirmed = true; pos.intent = false;
        this.positions.set(sig.mint, pos);
        this.stats.orders++;
        if (compare) compare.ordered = true;
        this._scheduleExit(pos); this._scheduleBuyCheck(pos); this._persistLiveState();
        this._err('buy_ambiguous_kept_unconfirmed', sig.mint, e);
        return this._rec('order_open_unconfirmed', { ...base, order: pos.order });
      }
      this.positions.delete(sig.mint);
      this.risk.cancelOpen(sig.mint, { keepTradeCount: !!e.signature });
      if (compare) compare.orderError = true;
      // Buy gagal on-chain: fee nyata terbakar — masuk PnL harian +
      // daftar close, bukan hilang dari akuntansi.
      if (e.txFailed && e.signature) {
        const feeDelta = await this.executor.txSolDelta(e.signature).catch(() => null);
        if (feeDelta != null) {
          this.risk.dailyPnlSol += feeDelta;
          this.realizedPnlSol += feeDelta;
          this.closedTrades.unshift({ mint: sig.mint, tier: tierName,
            openedAt: buyStartedAt, closedAt: Date.now(), sizeSol: this.cfg.sizeSol,
            entryPriceSol: base.entryPriceSol, exitPriceSol: base.entryPriceSol,
            entryMcSol: mcSolFromPrice(base.entryPriceSol),
            exitMcSol: mcSolFromPrice(base.entryPriceSol),
            holdSec: +((Date.now() - buyStartedAt) / 1000).toFixed(1),
            reason: 'buy_failed_onchain', alreadyEmpty: false, buyExpired: false,
            pnlModel: 'buy_failed_fee_only', sellAttempts: 0, grossPct: 0,
            netPct: +((feeDelta / this.cfg.sizeSol) * 100).toFixed(3),
            pnlSol: +feeDelta.toFixed(6) });
          this.closedTrades.length = Math.min(this.closedTrades.length, 20);
          this._persistLiveState();
        }
      }
      this._err('buy', sig.mint, e); return null;
    }
    this.stats.orders++;
    this._recordTiming('buy', order);
    this._scheduleBalanceRefresh();
    if (compare) compare.ordered = true;
    if (verdict.unverified.length) {
      this.stats.unverifiedOrders = (this.stats.unverifiedOrders || 0) + 1;
      if (!this.executor.mode.live) this.stats.paperUnverifiedOrders++;
    } else {
      this.stats.cleanOrders = (this.stats.cleanOrders || 0) + 1;
      if (!this.executor.mode.live) this.stats.paperCleanOrders++;
    }
    const pos = { mint: sig.mint, tier: tierName,
      // Jam exit dari fill (live) / sinyal (paper), bukan sinyal live
      // yang confirm-nya bisa makan 15-20 dtk dari hold 18 dtk.
      // Jam exit dari waktu KIRIM buy (≈fill, selisih <1-2 dtk),
      // bukan sesudah konfirmasi+delta yang dulu menggeser deadline.
      openedAt: this.executor.mode.live
        ? (order.timing?.sentAt || buyStartedAt) : (sig.at || Date.now()),
      signalAt: sig.at || null,
      entryPriceSol: base.entryPriceSol, entryMcSol: mcSolFromPrice(base.entryPriceSol),
      sizeSol: this.cfg.sizeSol, order, baselineRaw,
      buySolDelta: order.solDelta ?? null, buySentAt: buyStartedAt,
      buyUnconfirmed: order.confirmation === 'timeout',
      unverified: [...verdict.unverified] };
    this.positions.set(sig.mint, pos);
    this._scheduleExit(pos);
    if (pos.buyUnconfirmed) this._scheduleBuyCheck(pos);
    else if (this.executor.mode.live && order.signature && pos.buySolDelta == null) {
      // Delta SOL buy di latar: tidak menahan entry/jam exit.
      this.executor.txSolDelta(order.signature).then(d => {
        if (d != null && this.positions.get(sig.mint) === pos) {
          pos.buySolDelta = d; this._persistLiveState();
        }
      }).catch(() => {});
    }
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
    return this._rec('order_open', { ...base, unverified: [...verdict.unverified], entryMcSol: pos.entryMcSol,
      sizeSol: this.cfg.sizeSol, order, dryRunPreview: preview,
      buyDelayMs: order.timing?.sentAt && sig.at ? order.timing.sentAt - sig.at : null });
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
          { timeoutMs: 2500, searchTransactionHistory: true }).catch(() => ({ status: 'timeout' }));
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
          pos.nextSellRetryAt = Date.now() + (this.cfg.sellRecheckMs ?? 1000);
          this._scheduleSellRecheck(pos);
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
          const slip = steps[Math.min((pos.sellSlippageAttempts || 0), steps.length - 1)];
          order = await this.executor.execute('sell', pos.mint, {
            amountSol: null, slippagePct: slip,
            tokenAmountRaw: (pos.sizeSol / pos.entryPriceSol) * 1e6,
            baselineRaw: pos.baselineRaw ?? null,
            // Prefetch saldo hanya percobaan pertama; retry baca segar.
            prefetchedBalance: i === 0 ? (pos.prefetchedBalance || null) : null,
          });
          if (isLive && !order?.signature)
            throw new Error('sell live terkirim tanpa signature');
          if (isLive && order.confirmation === 'timeout') {
            // Terkirim, belum diketahui: JANGAN retry/dobel sell dan
            // jangan tutup catatan. Sweep mengecek signature ini.
            pos.sellAttempts = (pos.sellAttempts || 0) + 1; // timeout = attempt, tidak loop selamanya
            pos.pendingSell = order; pos.pendingSellAt = Date.now();
            pos.exitPending = true;
            pos.nextSellRetryAt = Date.now() + (this.cfg.sellRecheckMs ?? 1000);
            this._recordTiming('sell', order);
            this._rec('sell_unconfirmed', { mint: pos.mint, tier: pos.tier,
              signature: order.signature, nextSellRetryAt: pos.nextSellRetryAt });
            this._scheduleSellRecheck(pos);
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
              // belum mendarat, BUKAN sudah terjual. Keputusan buy
              // DITUNGGU di sini (bukan fire-and-forget): confirmed/
              // expired -> lanjut tutup alreadyEmpty di bawah;
              // saldo ternyata >0 -> buy mendarat, ulangi sell;
              // masih muda/RPC tidak sehat -> tahan, sweep coba lagi.
              // Buy lama lewat blockhash expiry diputuskan expired
              // di _checkBuyConfirmation, tidak tertahan selamanya.
              const decision = await this._checkBuyConfirmation(pos)
                .catch(() => 'timeout');
              if (!this.positions.has(pos.mint)) return null; // buy failed: posisi dibuang
              if (decision === 'confirmed_balance') {
                // Saldo >0 terbaca: sell berikutnya menjual saldo
                // nyata. Dihitung percobaan supaya pandangan RPC
                // yang bertentangan tetap terbatas sellMaxTotalAttempts.
                pos.sellAttempts = (pos.sellAttempts || 0) + 1;
                continue;
              }
              if (pos.buyUnconfirmed) {
                pos.exitPending = true;
                pos.nextSellRetryAt = Date.now() + (this.cfg.sellRecheckMs ?? 1000);
                this._scheduleBuyCheck(pos); this._scheduleSellRecheck(pos);
                // Throttle log: dulu baris ini spam tiap sweep 5 dtk.
                if (Date.now() - (pos.lastBuyUnconfirmedLogAt || 0) >= 30000) {
                  pos.lastBuyUnconfirmedLogAt = Date.now();
                  this._rec('sell_zero_balance_buy_unconfirmed', { mint: pos.mint, tier: pos.tier,
                    buyAgeSec: +((Date.now() - (pos.buySentAt || pos.openedAt)) / 1000).toFixed(1) });
                }
                this._persistLiveState();
                return null;
              }
              // buyUnconfirmed selesai (confirmed/expired) dan saldo
              // memang 0: jatuh ke tutup alreadyEmpty di bawah.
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
          if (isLive && e.signature && !e.txFailed) {
            pos.sellAttempts = (pos.sellAttempts || 0) + 1;
            pos.pendingSell = { signature: e.signature, confirmation: 'timeout' };
            pos.pendingSellAt = Date.now(); pos.exitPending = true;
            pos.nextSellRetryAt = Date.now() + (this.cfg.sellRecheckMs ?? 1000);
            this._rec('sell_unconfirmed', { mint: pos.mint, signature: e.signature });
            this._scheduleSellRecheck(pos);
            this._persistLiveState();
            return null;
          }
          pos.sellAttempts = (pos.sellAttempts || 0) + 1;
          // Slippage hanya naik untuk kegagalan on-chain (txFailed),
          // bukan error HTTP/RPC.
          if (e.txFailed) pos.sellSlippageAttempts = (pos.sellSlippageAttempts || 0) + 1;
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
          this.risk.open.delete(pos.mint); // slot bebas; token manual di wallet
          pos.nextSellRetryAt = null;
          this._err('sell', pos.mint, lastErr || new Error('sell gagal tanpa error'));
          this._rec('sell_exhausted_manual_close', { mint: pos.mint, tier: pos.tier,
            sellAttempts: pos.sellAttempts, error: pos.lastSellError });
          this._persistLiveState();
          return null;
        }
        pos.nextSellRetryAt = Date.now() + (this.cfg.sellRecheckMs ?? 1000);
        this._err('sell', pos.mint, lastErr || new Error('sell gagal tanpa error'));
        this._rec('sell_failed_position_kept_open', { mint: pos.mint, tier: pos.tier,
          reason: pos.exitReason, sellAttempts: pos.sellAttempts,
          error: pos.lastSellError, nextSellRetryAt: pos.nextSellRetryAt });
        this._scheduleSellRecheck(pos);
        this._persistLiveState();
        return null;
      }
      // Signature sell terkonfirmasi (atau paper simulasi): baru
      // tutup catatan.
      if (pos.exitTimer) clearTimeout(pos.exitTimer);
      if (pos.balancePrefetchTimer) clearTimeout(pos.balancePrefetchTimer);
      if (pos.buyCheckTimer) clearTimeout(pos.buyCheckTimer);
      if (pos.sellRecheckTimer) clearTimeout(pos.sellRecheckTimer);
      this._recordTiming('sell', order);
      this.positions.delete(pos.mint);
      const closedAt = Date.now();
      const grossPct = (priceSol / pos.entryPriceSol - 1) * 100;
      // PnL nyata dari delta SOL wallet buy+sell bila terbaca
      // (termasuk fee/rent); model harga stream hanya fallback.
      // Risk harian memakai angka nyata ini, bukan model.
      if (isLive && pos.buySolDelta == null && pos.order?.signature)
        pos.buySolDelta = await this.executor.txSolDelta(pos.order.signature).catch(() => null);
      const actualPnl = (pos.buySolDelta != null && order.solDelta != null)
        ? +(pos.buySolDelta + order.solDelta).toFixed(9) : null;
      // Buy expired tidak pernah mendarat: PnL persis 0, bukan model
      // harga stream (uang tidak pernah keluar).
      const netPct = pos.buyExpired ? 0
        : actualPnl != null ? actualPnl / pos.sizeSol * 100
        : grossPct - this.cfg.roundTripCostPct;
      const pnlSol = pos.buyExpired ? 0 : actualPnl ?? pos.sizeSol * netPct / 100;
      const pnlModel = pos.buyExpired ? 'buy_expired_no_fill'
        : actualPnl != null ? 'actual_wallet_sol_delta'
        : zeroBalance ? 'sell_zero_balance_stream_model_not_actual_fill'
        : 'stream_price_cost_model_not_actual_fill';
      // alreadyEmpty model positif tidak dikreditkan ke risk (bisa
      // PnL hantu); model negatif tetap dihitung konservatif.
      const riskPnl = zeroBalance && actualPnl == null && pnlSol > 0 ? 0 : pnlSol;
      this.risk.recordClose(pos.mint, riskPnl, closedAt);
      this.stats.exits++;
      this._scheduleBalanceRefresh();
      this.realizedPnlSol += pnlSol;
      this.closedTrades.unshift({ mint: pos.mint, tier: pos.tier,
        openedAt: pos.openedAt, closedAt, sizeSol: pos.sizeSol,
        entryPriceSol: pos.entryPriceSol, exitPriceSol: priceSol,
        entryMcSol: pos.entryMcSol ?? mcSolFromPrice(pos.entryPriceSol),
        exitMcSol: mcSolFromPrice(priceSol),
        holdSec: +((closedAt - pos.openedAt) / 1000).toFixed(1), reason: pos.exitReason,
        alreadyEmpty: !!order.alreadyEmpty, buyExpired: !!pos.buyExpired, pnlModel,
        unverified: pos.unverified || [],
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
        unverified: pos.unverified || [],
        sellAttempts: pos.sellAttempts || 0,
        // Delay sell nyata: deadline exit -> tx sell terkirim.
        sellDelayMs: order.timing?.sentAt
          ? order.timing.sentAt - (pos.openedAt + this.cfg.exitSec * 1000) : null,
        pnlModel });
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
      let evicted = false;
      for (const mint of this.stream.keys()) {
        if (this.positions.has(mint)) continue;
        this.stream.delete(mint); removed++; evicted = true; break;
      }
      if (!evicted) break;
    }
    for (const [mint, c] of this.enrichCache)
      if (now - c.at > (c.ttlMs ?? this.cfg.enrichCacheSec * 1000)) this.enrichCache.delete(mint);
    while (this.enrichCache.size > 1000)
      this.enrichCache.delete(this.enrichCache.keys().next().value);
    return { removed, stream: this.stream.size, enrichCache: this.enrichCache.size };
  }
  // Buy terkirim tapi konfirmasi timeout: cek berkala. Gagal di
  // chain = posisi hantu dibuang (fee saja yang hilang); confirmed
  // = lanjut normal dengan delta SOL nyata. Timeout yang sudah
  // lewat blockhash expiry TIDAK ditahan selamanya: signature tidak
  // pernah terlihat chain (RPC sehat) + saldo token 0 = buy tidak
  // mendarat dan tidak akan mendarat -> expired, posisi ditutup
  // jalur exit normal (alreadyEmpty). Saldo >0 = buy ternyata
  // mendarat -> confirmed. RPC tidak sehat = belum diputuskan.
  // Return: 'confirmed' | 'confirmed_balance' | 'failed' |
  // 'expired' | 'timeout' | 'checking'.
  async _checkBuyConfirmation(pos) {
    if (!pos.buyUnconfirmed) return 'confirmed';
    if (pos.buyChecking) return 'checking';
    pos.buyChecking = true;
    try {
      const signature = pos.order?.signature || null;
      const conf = signature
        ? await this.executor.confirmSignature(signature,
            { timeoutMs: 2500, searchTransactionHistory: true })
            .catch(e => ({ status: 'timeout', seen: false,
              lastError: String(e.message || e).slice(0, 200) }))
        : { status: 'timeout', seen: false, lastError: null };
      if (conf.status === 'confirmed') {
        pos.buyUnconfirmed = false;
        pos.buySolDelta = pos.buySolDelta
          ?? await this.executor.txSolDelta(signature).catch(() => null);
        this._rec('buy_confirmed_late', { mint: pos.mint, signature });
        this._persistLiveState();
        return 'confirmed';
      }
      if (conf.status === 'failed') {
        if (!this.positions.has(pos.mint)) return 'failed';
        pos.buyUnconfirmed = false;
        if (pos.exitTimer) clearTimeout(pos.exitTimer);
        this.positions.delete(pos.mint);
        const feeDelta = await this.executor.txSolDelta(signature).catch(() => null);
        this.risk.recordClose(pos.mint, feeDelta ?? 0);
        this.realizedPnlSol += feeDelta ?? 0;
        this.closedTrades.unshift({ mint: pos.mint, tier: pos.tier,
          openedAt: pos.openedAt, closedAt: Date.now(), sizeSol: pos.sizeSol,
          entryPriceSol: pos.entryPriceSol, exitPriceSol: pos.entryPriceSol,
          entryMcSol: pos.entryMcSol ?? mcSolFromPrice(pos.entryPriceSol),
          exitMcSol: pos.entryMcSol ?? mcSolFromPrice(pos.entryPriceSol),
          holdSec: +((Date.now() - pos.openedAt) / 1000).toFixed(1),
          reason: 'buy_failed_onchain', alreadyEmpty: false, buyExpired: false,
          pnlModel: 'buy_failed_fee_only', sellAttempts: 0,
          grossPct: 0, netPct: +(((feeDelta ?? 0) / pos.sizeSol) * 100).toFixed(3),
          pnlSol: +(feeDelta ?? 0).toFixed(6) });
        this.closedTrades.length = Math.min(this.closedTrades.length, 20);
        this._rec('buy_failed_onchain', { mint: pos.mint,
          signature, err: conf.err, pnlSol: feeDelta });
        this._persistLiveState();
        return 'failed';
      }
      // Timeout: hanya diputuskan bila buy sudah lewat blockhash
      // expiry DAN RPC sehat menjawab (lastError = RPC sakit, belum
      // boleh disimpulkan). Status processed yang tidak pernah
      // confirmed sesudah expiry juga mati: blockhash-nya sudah
      // tidak bisa mendarat lagi.
      const buyAgeMs = Date.now() - (pos.buySentAt || pos.openedAt || 0);
      const maxWaitMs = (this.cfg.buyUnconfirmedMaxWaitSec ?? 120) * 1000;
      if (conf.lastError && buyAgeMs > 600e3 && !pos.buyUnconfirmedAlarmed) {
        pos.buyUnconfirmedAlarmed = true;
        this._rec('buy_unconfirmed_rpc_sick_10m', { mint: pos.mint,
          buyAgeSec: +(buyAgeMs / 1000).toFixed(1), lastError: conf.lastError });
      }
      if (buyAgeMs < maxWaitMs || conf.lastError) return 'timeout';
      // Corroborasi saldo: status lookup saja tidak cukup (RPC bisa
      // kehilangan riwayat). Saldo >0 berarti buy mendarat.
      let balanceRaw;
      try { balanceRaw = await this.executor.tokenBalanceRaw(pos.mint); }
      catch { return 'timeout'; } // RPC sakit: coba lagi sweep berikut
      if (balanceRaw > BigInt(pos.baselineRaw ?? 0)) {
        pos.buyUnconfirmed = false;
        pos.buySolDelta = pos.buySolDelta
          ?? await this.executor.txSolDelta(signature).catch(() => null);
        this._rec('buy_confirmed_late', { mint: pos.mint, signature,
          via: 'token_balance', balanceRaw: balanceRaw.toString() });
        this._persistLiveState();
        return 'confirmed_balance';
      }
      // Saldo 0 + signature tidak terlihat + blockhash kedaluwarsa:
      // buy tidak mendarat. Tandai expired; penutupan catatan lewat
      // _close alreadyEmpty supaya PnL/risk/exit tercatat satu jalur.
      pos.buyUnconfirmed = false;
      pos.buyExpired = true;
      this.stats.buyExpired = (this.stats.buyExpired || 0) + 1;
      this._rec('buy_expired_unconfirmed', { mint: pos.mint, signature,
        buyAgeSec: +(buyAgeMs / 1000).toFixed(1) });
      this._persistLiveState();
      if (!pos.closing && (pos.exitPending
          || Date.now() - pos.openedAt >= this.cfg.exitSec * 1000)) {
        const price = this.stream.get(pos.mint)?.lastPriceSol || pos.entryPriceSol;
        this._close(pos, price, pos.exitReason || 'time_last_known')
          .catch(e => this._err('exit', pos.mint, e));
      }
      return 'expired';
    } finally { pos.buyChecking = false; }
  }
  sweep(now = Date.now()) {
    this.filterCompare.sweep(now);
    for (const pos of [...this.positions.values()]) {
      if (pos.buyUnconfirmed && now >= (pos.nextBuyCheckAt || 0)) {
        pos.nextBuyCheckAt = now + 1000;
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
      const streamMint = this.stream.get(p.mint);
      const lastPriceSol = streamMint?.lastPriceSol || p.entryPriceSol;
      const lastPriceAt = streamMint?.lastPriceSol ? streamMint.lastAt : null;
      const grossPct = (lastPriceSol / p.entryPriceSol - 1) * 100;
      const netPct = grossPct - this.cfg.roundTripCostPct;
      return { mint: p.mint, tier: p.tier, openedAt: p.openedAt,
        sizeSol: p.sizeSol, entryPriceSol: p.entryPriceSol, lastPriceSol,
        entryMcSol: p.entryMcSol ?? mcSolFromPrice(p.entryPriceSol),
        currentMcSol: mcSolFromPrice(lastPriceSol),
        exitPending: !!p.exitPending, sellAttempts: p.sellAttempts || 0,
        lastSellError: p.lastSellError || null,
        buyUnconfirmed: !!p.buyUnconfirmed, lastPriceAt,
        priceStale: !lastPriceAt || now - lastPriceAt > 10000,
        pendingSellSignature: p.pendingSell?.signature || null,
        sellExhausted: !!p.sellExhausted,
        unverified: p.unverified || [],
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
      // Rata-rata delay eksekusi terukur sesi ini (ms): build tx,
      // kirim, tunggu konfirmasi. Bukti kecepatan, bukan klaim.
      execTimingAvgMs: Object.fromEntries(Object.entries(this.stats.execTiming || {})
        .map(([k, a]) => [k, a.n ? { n: a.n,
          balanceMs: Math.round((a.balanceMs || 0) / a.n),
          buildMs: Math.round(a.buildMs / a.n), sendMs: Math.round(a.sendMs / a.n),
          confirmMs: Math.round(a.confirmMs / a.n), totalMs: Math.round(a.totalMs / a.n) }
          : { n: 0 }])),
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

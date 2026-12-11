// Kesiapan live nixon-burst, DORMANT secara default.
// Paper adalah default mutlak: live hanya bila user sendiri mengeset
// DRY_RUN=false DAN LIVE_CONFIRM=... di .env VPS. Private key hanya
// dibaca dari env SOLANA_PRIVATE_KEY, tidak pernah dilog/dikirim.
// Eksekusi PumpPortal trade-local / Jupiter: transaksi dibangun pihak
// ketiga, DITANDATANGANI LOKAL di sini, dikirim RPC sendiri.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { base58 } from './burst-event.js';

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
  const parsed = parseSecretKey(env.SOLANA_PRIVATE_KEY);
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

export async function fetchRugCheck(mint, fetchFn = fetch, timeoutMs = 1500) {
  const r = await fetchFn(`https://api.rugcheck.xyz/v1/tokens/${mint}/report`, {
    headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`rugcheck http ${r.status}`);
  return summarizeRugCheck(await r.json());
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
    if (holdersIndexed && enrich.largestPct != null && enrich.largestPct > f.maxLargestPct) reasons.push(`largest_${enrich.largestPct}%>${f.maxLargestPct}%`);
    if (!holdersIndexed) unverified.push('top10_belum_terindeks');
    if (enrich.devPct == null) unverified.push('dev_pct');
    else if (enrich.devPct > f.maxDevPct) reasons.push(`dev_${enrich.devPct}%>${f.maxDevPct}%`);
    if (enrich.insiderPct > f.maxInsiderPct) reasons.push(`insider_${enrich.insiderPct}%>${f.maxInsiderPct}%`);
    if (f.requireAuthoritiesRenounced && (enrich.mintAuthority || enrich.freezeAuthority))
      reasons.push('mint/freeze_authority_aktif');
    if (enrich.scoreNormalised != null && enrich.scoreNormalised > f.maxScoreNormalised)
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
    this.cfg = { route: 'pumpportal', slippagePct: 15, priorityFeeSol: 0.0005, ...cfg };
    this.mode = liveMode(env);
    this.rpcUrl = rpcUrl || env.SOLANA_RPC_URL
      || (env.HELIUS_API_KEY ? `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}` : 'https://api.mainnet-beta.solana.com');
    this._wallet = undefined;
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
      rpc: this.rpcUrl.replace(/api-key=[^&]+/, 'api-key=***'),
    };
  }
  async _sendSigned(txBytes) {
    const signed = signSerializedTx(txBytes, this.wallet());
    const r = await this.fetchFn(this.rpcUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction',
        params: [signed.toString('base64'), { encoding: 'base64', skipPreflight: false, maxRetries: 3 }] }),
      signal: AbortSignal.timeout(15000),
    });
    const j = await r.json();
    if (j.error) throw new Error(`rpc send: ${j.error.message || JSON.stringify(j.error)}`);
    return j.result; // signature
  }
  async _pumpportal(action, mint, amount, denominatedInSol) {
    const r = await this.fetchFn('https://pumpportal.fun/api/trade-local', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        publicKey: this.wallet().publicKey, action, mint, amount,
        denominatedInSol: denominatedInSol ? 'true' : 'false',
        slippage: this.cfg.slippagePct, priorityFee: this.cfg.priorityFeeSol, pool: 'pump',
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`pumpportal http ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return this._sendSigned(Buffer.from(await r.arrayBuffer()));
  }
  async _jupiter(action, mint, amountSol, tokenAmountRaw) {
    const SOL = 'So11111111111111111111111111111111111111112';
    const inputMint = action === 'buy' ? SOL : mint;
    const outputMint = action === 'buy' ? mint : SOL;
    const amt = action === 'buy' ? Math.round(amountSol * 1e9) : Math.round(tokenAmountRaw);
    const q = await this.fetchFn(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amt}&slippageBps=${Math.round(this.cfg.slippagePct * 100)}`,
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
  async execute(action, mint, { amountSol = null, tokenAmountRaw = null } = {}) {
    if (!this.mode.live)
      return { simulated: true, dryRun: this.mode.dryRun, route: this.cfg.route, action, mint, amountSol };
    if (!this.wallet()) throw new Error('live tapi SOLANA_PRIVATE_KEY tidak ada/tidak valid di env');
    const signature = this.cfg.route === 'jupiter'
      ? await this._jupiter(action, mint, amountSol, tokenAmountRaw)
      : await this._pumpportal(action, mint,
          action === 'buy' ? amountSol : '100%', action === 'buy');
    return { simulated: false, route: this.cfg.route, action, mint, amountSol, signature };
  }
}

// ---- Mesin kandidat: sinyal tier terpilih -> filter -> risk -> order
// -> exit mekanis. Di paper semua dicatat sebagai order simulasi;
// filter gagal = tidak order; unverified = paper boleh, live ditolak.
export class LiveEngine {
  constructor({ cfg = {}, env = process.env, log = () => {}, fetchFn = fetch, killFile = null, enrichmentEnabled = true } = {}) {
    this.cfg = {
      tier: 'awal5', sizeSol: 0.1, exitSec: 33, tpPct: null, slPct: null,
      roundTripCostPct: 3, enrichTimeoutMs: 1500, enrichCacheSec: 60,
      filters: {}, risk: {}, execution: {}, ...cfg,
    };
    this.env = env; this.log = log; this.fetchFn = fetchFn;
    this.enrichmentEnabled = enrichmentEnabled;
    this.executor = new Executor({ env, cfg: this.cfg.execution, fetchFn });
    this.risk = new RiskGuard({ sizeSol: this.cfg.sizeSol, ...this.cfg.risk },
      () => killSwitchActive(env, killFile));
    this.stream = new Map(); // mint -> {cumVolumeSol, buyers:Map, lastPriceSol, lastAt}
    this.positions = new Map();
    this.enrichCache = new Map();
    this.stats = { candidates: 0, filterPass: 0, filterReject: 0, unverified: 0, riskReject: 0, orders: 0, exits: 0, errors: 0 };
    this.recent = [];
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
    const pos = this.positions.get(trade.mint);
    if (pos && trade.priceSol && now > pos.openedAt) {
      const gross = (trade.priceSol / pos.entryPriceSol - 1) * 100;
      let reason = null;
      if (this.cfg.tpPct != null && gross >= this.cfg.tpPct) reason = 'tp';
      else if (this.cfg.slPct != null && gross <= this.cfg.slPct) reason = 'sl';
      else if (now - pos.openedAt >= this.cfg.exitSec * 1000) reason = 'time';
      if (reason) this._close(pos, trade.priceSol, reason, now).catch(e => this._err('exit', pos.mint, e));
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
  async _enrich(mint) {
    if (!this.enrichmentEnabled) return null;
    const c = this.enrichCache.get(mint);
    if (c && Date.now() - c.at < this.cfg.enrichCacheSec * 1000) return c.value;
    let value = null;
    try { value = await fetchRugCheck(mint, this.fetchFn, this.cfg.enrichTimeoutMs); }
    catch { value = null; }
    this.enrichCache.set(mint, { at: Date.now(), value });
    return value;
  }
  _err(stage, mint, e) {
    this.stats.errors++;
    this._rec('error', { stage, mint, error: String(e.message || e).slice(0, 300) });
  }
  async onSignal(tierName, sig) {
    if (tierName !== this.cfg.tier) return null;
    this.stats.candidates++;
    const t0 = Date.now();
    const enrich = await this._enrich(sig.mint);
    const verdict = evaluateFilters(enrich, this._streamStats(sig.mint, sig.mcSol), this.cfg.filters);
    const base = { tier: tierName, mint: sig.mint, decisionDelayMs: Date.now() - t0,
      filter: verdict, entryPriceSol: this.stream.get(sig.mint)?.lastPriceSol || sig.entryPriceSol };
    if (!verdict.pass) {
      this.stats.filterReject++;
      return this._rec('filter_reject', base);
    }
    if (verdict.unverified.length) {
      this.stats.unverified++;
      if (this.executor.mode.live) return this._rec('filter_reject', { ...base, reasons: ['unverified_live_fail_closed', ...verdict.unverified] });
    }
    this.stats.filterPass++;
    const risk = this.risk.canOpen(sig.mint, this.cfg.sizeSol);
    if (!risk.ok) { this.stats.riskReject++; return this._rec('risk_reject', { ...base, reasons: risk.reasons }); }
    let order;
    try {
      order = await this.executor.execute('buy', sig.mint, { amountSol: this.cfg.sizeSol });
    } catch (e) { this._err('buy', sig.mint, e); return null; }
    this.stats.orders++;
    this.risk.recordOpen(sig.mint, this.cfg.sizeSol);
    const pos = { mint: sig.mint, tier: tierName, openedAt: Date.now(),
      entryPriceSol: base.entryPriceSol, sizeSol: this.cfg.sizeSol, order };
    this.positions.set(sig.mint, pos);
    return this._rec('order_open', { ...base, sizeSol: this.cfg.sizeSol, order });
  }
  async _close(pos, priceSol, reason, now = Date.now()) {
    if (!this.positions.has(pos.mint)) return;
    this.positions.delete(pos.mint);
    const grossPct = (priceSol / pos.entryPriceSol - 1) * 100;
    const netPct = grossPct - this.cfg.roundTripCostPct;
    const pnlSol = pos.sizeSol * netPct / 100;
    let order = null;
    try {
      order = await this.executor.execute('sell', pos.mint, {
        amountSol: null,
        tokenAmountRaw: (pos.sizeSol / pos.entryPriceSol) * 1e6,
      });
    } catch (e) { this._err('sell', pos.mint, e); }
    this.risk.recordClose(pos.mint, pnlSol, now);
    this.stats.exits++;
    this._rec('order_exit', { mint: pos.mint, tier: pos.tier, reason,
      holdSec: +((now - pos.openedAt) / 1000).toFixed(1),
      grossPct: +grossPct.toFixed(3), netPct: +netPct.toFixed(3),
      pnlSol: +pnlSol.toFixed(6), sizeSol: pos.sizeSol, order,
      pnlModel: 'stream_price_cost_model_not_actual_fill' });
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
      if (now - c.at > this.cfg.enrichCacheSec * 1000) this.enrichCache.delete(mint);
    while (this.enrichCache.size > 500)
      this.enrichCache.delete(this.enrichCache.keys().next().value);
    return { removed, stream: this.stream.size, enrichCache: this.enrichCache.size };
  }
  sweep(now = Date.now()) {
    for (const pos of [...this.positions.values()]) {
      if (now - pos.openedAt >= (this.cfg.exitSec + 10) * 1000) {
        const price = this.stream.get(pos.mint)?.lastPriceSol || pos.entryPriceSol;
        this._close(pos, price, 'time_last_known', now).catch(e => this._err('exit', pos.mint, e));
      }
    }
  }
  state() {
    return {
      readiness: this.executor.readiness(),
      tier: this.cfg.tier, sizeSol: this.cfg.sizeSol, exitSec: this.cfg.exitSec,
      tpPct: this.cfg.tpPct, slPct: this.cfg.slPct,
      filters: { ...DEFAULT_FILTERS, ...this.cfg.filters },
      risk: this.risk.state(), stats: this.stats,
      openPositions: [...this.positions.values()].map(p => ({ mint: p.mint, tier: p.tier, openedAt: p.openedAt, sizeSol: p.sizeSol })),
      recent: this.recent,
    };
  }
}

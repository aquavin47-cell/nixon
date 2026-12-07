// Cek on-chain via RPC publik Solana: mint/freeze authority + Top10 holder.
// Hormati rate limit: jeda antar panggilan, retry terbatas, fallback endpoint.
// Kegagalan mengembalikan null per item — pemanggil menandainya
// "belum terverifikasi", tidak pernah mengarang lolos.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeRpc(cfg) {
  const endpoints = cfg.rpc_endpoints || ['https://solana-rpc.publicnode.com'];
  const delay = cfg.rpc_delay_ms ?? 400;
  let epIdx = 0;
  let lastCall = 0;

  async function call(method, params, opts = {}) {
    const callDelay = opts.delayMs ?? delay;
    const timeoutMs = opts.timeoutMs ?? 8000;
    const maxAttempts = opts.retries != null ? opts.retries + 1 : 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const wait = Math.max(0, lastCall + callDelay - Date.now());
      if (wait) await sleep(wait);
      lastCall = Date.now();
      const url = endpoints[epIdx % endpoints.length];
      try {
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (r.status === 429) { epIdx++; await sleep(1500 * (attempt + 1)); continue; }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || 'rpc error');
        return j.result;
      } catch (e) {
        if (attempt === maxAttempts - 1) throw e;
        epIdx++;
        await sleep(800 * (attempt + 1));
      }
    }
    throw new Error('rpc gagal');
  }

  // { mintRevoked, freezeRevoked } atau null-null bila gagal.
  async function mintAuthorities(mint, opts) {
    try {
      const res = await call('getAccountInfo', [mint, { encoding: 'jsonParsed' }], opts);
      const info = res?.value?.data?.parsed?.info;
      if (!info) return { mintRevoked: null, freezeRevoked: null };
      return {
        mintRevoked: info.mintAuthority == null,
        freezeRevoked: info.freezeAuthority == null,
      };
    } catch (e) {
      console.log(`[nixon] rpc mint gagal ${mint.slice(0, 8)}: ${e.message}`);
      return { mintRevoked: null, freezeRevoked: null };
    }
  }

  // Top10 % supply. Akun pool dikeluarkan HANYA bila owner akun token
  // terbesar cocok persis dengan pairAddress; selain itu lpSeparated=false
  // dan angka bersifat konservatif (LP ikut terhitung).
  async function topHolders(mint, pairAddress, opts) {
    try {
      const [supplyRes, largest] = await Promise.all([
        call('getTokenSupply', [mint], opts),
        call('getTokenLargestAccounts', [mint], opts),
      ]);
      const supply = Number(supplyRes?.value?.uiAmount);
      if (!supply) return { top10Pct: null, top1Pct: null, lpSeparated: false };
      const accounts = (largest?.value || []).map((a) => ({ address: a.address, ui: Number(a.uiAmount) || 0 }));
      if (!accounts.length) return { top10Pct: null, top1Pct: null, lpSeparated: false };

      // Owner semua akun terbesar dalam SATU panggilan batch (sebelumnya
      // sampai 14 getAccountInfo berurutan — sumber utama lambatnya cek CA).
      const batch = accounts.slice(0, 14);
      let owners = batch.map(() => null);
      try {
        const infos = await call('getMultipleAccounts', [batch.map((a) => a.address), { encoding: 'jsonParsed' }], opts);
        owners = (infos?.value || []).map((v) => v?.data?.parsed?.info?.owner || null);
      } catch { /* owner tidak diketahui — perlakukan sebagai holder biasa */ }
      let lpSeparated = false;
      const holders = [];
      batch.forEach((acc, i) => {
        if (pairAddress && owners[i] === pairAddress) { lpSeparated = true; return; }
        if (holders.length < 10) holders.push(acc);
      });
      const top10 = holders.slice(0, 10).reduce((a, h) => a + h.ui, 0);
      return {
        top10Pct: (top10 / supply) * 100,
        top1Pct: holders.length ? (holders[0].ui / supply) * 100 : null,
        lpSeparated,
      };
    } catch (e) {
      console.log(`[nixon] rpc holder gagal ${mint.slice(0, 8)}: ${e.message}`);
      return { top10Pct: null, top1Pct: null, lpSeparated: false };
    }
  }

  async function checkToken(mint, pairAddress, opts) {
    const [auth, holders] = await Promise.all([mintAuthorities(mint, opts), topHolders(mint, pairAddress, opts)]);
    return { ...auth, ...holders };
  }

  return { checkToken, call, mintAuthorities, topHolders };
}

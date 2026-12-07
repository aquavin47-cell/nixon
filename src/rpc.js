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

  async function call(method, params) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const wait = Math.max(0, lastCall + delay - Date.now());
      if (wait) await sleep(wait);
      lastCall = Date.now();
      const url = endpoints[epIdx % endpoints.length];
      try {
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        if (r.status === 429) { epIdx++; await sleep(1500 * (attempt + 1)); continue; }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || 'rpc error');
        return j.result;
      } catch (e) {
        if (attempt === 2) throw e;
        epIdx++;
        await sleep(800 * (attempt + 1));
      }
    }
    throw new Error('rpc gagal');
  }

  // { mintRevoked, freezeRevoked } atau null-null bila gagal.
  async function mintAuthorities(mint) {
    try {
      const res = await call('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
      const info = res?.value?.data?.parsed?.info;
      if (!info) return { mintRevoked: null, freezeRevoked: null };
      return {
        mintRevoked: info.mintAuthority == null,
        freezeRevoked: info.freezeAuthority == null,
      };
    } catch (e) {
      console.log(`[kureen] rpc mint gagal ${mint.slice(0, 8)}: ${e.message}`);
      return { mintRevoked: null, freezeRevoked: null };
    }
  }

  // Top10 % supply. Akun pool dikeluarkan HANYA bila owner akun token
  // terbesar cocok persis dengan pairAddress; selain itu lpSeparated=false
  // dan angka bersifat konservatif (LP ikut terhitung).
  async function topHolders(mint, pairAddress) {
    try {
      const supplyRes = await call('getTokenSupply', [mint]);
      const supply = Number(supplyRes?.value?.uiAmount);
      if (!supply) return { top10Pct: null, top1Pct: null, lpSeparated: false };
      const largest = await call('getTokenLargestAccounts', [mint]);
      const accounts = (largest?.value || []).map((a) => ({ address: a.address, ui: Number(a.uiAmount) || 0 }));
      if (!accounts.length) return { top10Pct: null, top1Pct: null, lpSeparated: false };

      let lpSeparated = false;
      const holders = [];
      for (const acc of accounts.slice(0, 14)) {
        let owner = null;
        try {
          const info = await call('getAccountInfo', [acc.address, { encoding: 'jsonParsed' }]);
          owner = info?.value?.data?.parsed?.info?.owner || null;
        } catch { /* owner tidak diketahui — perlakukan sebagai holder biasa */ }
        if (pairAddress && owner === pairAddress) { lpSeparated = true; continue; }
        holders.push(acc);
        if (holders.length >= 10) break;
      }
      const top10 = holders.slice(0, 10).reduce((a, h) => a + h.ui, 0);
      return {
        top10Pct: (top10 / supply) * 100,
        top1Pct: holders.length ? (holders[0].ui / supply) * 100 : null,
        lpSeparated,
      };
    } catch (e) {
      console.log(`[kureen] rpc holder gagal ${mint.slice(0, 8)}: ${e.message}`);
      return { top10Pct: null, top1Pct: null, lpSeparated: false };
    }
  }

  async function checkToken(mint, pairAddress) {
    const auth = await mintAuthorities(mint);
    const holders = await topHolders(mint, pairAddress);
    return { ...auth, ...holders };
  }

  return { checkToken, call };
}

// Cluster/bubblemap dari RPC: untuk top holder (owner, tanpa LP), telusuri
// sumber dana SOL masuk pertama tiap wallet dan kelompokkan sumber yang sama.
// Batasan kuota: maks N wallet per kandidat, 1 panggilan signature + maks 1
// panggilan transaksi per wallet. Wallet dengan >=100 signature dianggap
// aktif/lama — sumber dana pertamanya tidak ditelusuri (tidak diketahui).
// Gagal/limit per wallet -> wallet itu tidak diketahui, bukan dikarang bersih.

const SIG_LIMIT = 100;
const FRESH_DAYS = 7;

async function firstFundingSource(rpc, wallet, opts) {
  const sigs = await rpc.call('getSignaturesForAddress', [wallet, { limit: SIG_LIMIT }], opts);
  if (!Array.isArray(sigs) || !sigs.length) return { source: null, fresh: null, sigCount: 0 };
  if (sigs.length >= SIG_LIMIT) return { source: null, fresh: false, sigCount: sigs.length };
  const earliest = sigs[sigs.length - 1];
  const firstAt = earliest.blockTime ? earliest.blockTime * 1000 : null;
  const fresh = firstAt != null ? (Date.now() - firstAt) < FRESH_DAYS * 86400e3 : null;
  let source = null;
  try {
    const tx = await rpc.call('getTransaction', [earliest.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }], opts);
    const instructions = [
      ...(tx?.transaction?.message?.instructions || []),
      ...((tx?.meta?.innerInstructions || []).flatMap((i) => i.instructions || [])),
    ];
    for (const ix of instructions) {
      const info = ix?.parsed?.info;
      if (ix?.program === 'system' && ix?.parsed?.type === 'transfer' && info?.destination === wallet) {
        source = info.source; break;
      }
    }
    if (!source && tx?.meta && tx?.transaction?.message?.accountKeys) {
      // Fallback: akun yang saldonya turun paling besar pada tx pertama.
      const keys = tx.transaction.message.accountKeys.map((k) => k.pubkey || k);
      let best = null, bestDrop = 0;
      keys.forEach((k, i) => {
        const drop = (tx.meta.preBalances[i] || 0) - (tx.meta.postBalances[i] || 0);
        if (k !== wallet && drop > bestDrop) { bestDrop = drop; best = k; }
      });
      if (bestDrop > 100000) source = best;
    }
  } catch { /* sumber tidak diketahui */ }
  return { source, fresh, sigCount: sigs.length };
}

// holders: [{ owner, pct }] terurut besar. Mengembalikan ringkasan cluster
// atau null bila semua wallet gagal ditelusuri.
export async function checkClusters(rpc, holders, maxWallets = 6, opts) {
  const targets = holders.filter((h) => h.owner).slice(0, maxWallets);
  if (!targets.length) return null;
  const results = await Promise.all(targets.map(async (h) => {
    try {
      const f = await firstFundingSource(rpc, h.owner, opts);
      return { owner: h.owner, pct: h.pct || 0, ...f };
    } catch (e) {
      console.log(`[nixon] cluster gagal ${h.owner.slice(0, 8)}: ${e.message}`);
      return { owner: h.owner, pct: h.pct || 0, source: null, fresh: null, sigCount: null, error: true };
    }
  }));
  if (results.every((r) => r.error)) return null;
  const bySource = new Map();
  for (const r of results) {
    if (!r.source) continue;
    const cur = bySource.get(r.source) || { source: r.source, wallets: 0, pct: 0, freshWallets: 0 };
    cur.wallets++; cur.pct += r.pct; if (r.fresh) cur.freshWallets++;
    bySource.set(r.source, cur);
  }
  const clusters = [...bySource.values()].filter((c) => c.wallets >= 2).sort((a, b) => b.pct - a.pct);
  return {
    checkedWallets: results.length,
    knownSources: results.filter((r) => r.source).length,
    freshWallets: results.filter((r) => r.fresh).length,
    largestClusterPct: clusters.length ? clusters[0].pct : 0,
    largestClusterWallets: clusters.length ? clusters[0].wallets : 0,
    freshCluster: clusters.some((c) => c.freshWallets >= 2),
    clusters,
  };
}

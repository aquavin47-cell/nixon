// RugCheck API gratis (api.rugcheck.xyz): skor risiko, riwayat dev,
// mint/freeze, LP locked, top holder + owner, insider networks.
// Gagal/limit -> null; pemanggil menandai "belum terverifikasi".
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (r.status === 429) { await sleep(2000); continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (attempt === 1) throw e;
      await sleep(1000);
    }
  }
  throw new Error('rugcheck gagal');
}

const cache = new Map(); // mint -> { at, value }, TTL 5 menit
const CACHE_MS = 5 * 60e3;

// Mengembalikan objek ternormalisasi atau null bila gagal.
export async function fetchRugCheck(mint) {
  const hit = cache.get(mint);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  try {
    const [report, summary] = await Promise.all([
      getJson(`https://api.rugcheck.xyz/v1/tokens/${mint}/report`),
      getJson(`https://api.rugcheck.xyz/v1/tokens/${mint}/report/summary`).catch(() => null),
    ]);
    const supply = Number(report?.token?.supply) || null;
    const decimals = report?.token?.decimals ?? 6;
    const creatorBalancePct = supply && report?.creatorBalance != null
      ? (Number(report.creatorBalance) / supply) * 100 : null;
    const insiderNetworks = (report?.insiderNetworks || []).map((n) => ({
      size: n.size ?? null,
      holdingPct: supply && n.currentHolding != null ? (Number(n.currentHolding) / supply) * 100 : null,
    }));
    const value = {
      scoreNormalised: summary?.score_normalised ?? report?.score_normalised ?? null,
      risks: (summary?.risks || report?.risks || []).map((r) => ({ name: r.name, level: r.level, description: r.description })),
      lpLockedPct: summary?.lpLockedPct ?? null,
      rugged: report?.rugged ?? null,
      creator: report?.creator || null,
      creatorBalancePct,
      creatorTokens: Array.isArray(report?.creatorTokens) ? report.creatorTokens : null,
      mintRevoked: report?.token ? report.token.mintAuthority == null : null,
      freezeRevoked: report?.token ? report.token.freezeAuthority == null : null,
      topHolders: (report?.topHolders || []).map((h) => ({
        address: h.address, owner: h.owner || null, pct: h.pct ?? null, insider: !!h.insider,
      })),
      knownAccounts: report?.knownAccounts || {},
      markets: (report?.markets || []).map((m) => ({ pubkey: m.pubkey, liquidityA: m.liquidityA })),
      insiderNetworks,
      graphInsidersDetected: report?.graphInsidersDetected ?? null,
      totalHolders: report?.totalHolders ?? null,
      decimals,
    };
    cache.set(mint, { at: Date.now(), value });
    return value;
  } catch (e) {
    console.log(`[nixon] rugcheck gagal ${mint.slice(0, 8)}: ${e.message}`);
    return null;
  }
}

// Top10 dari RugCheck: keluarkan akun pool (owner = pair, atau akun dikenal
// bertipe AMM, atau liquidityA market). lpSeparated=true bila ada yang dikeluarkan.
export function top10FromRugCheck(rug, pairAddress) {
  if (!rug?.topHolders?.length) return { top10Pct: null, top1Pct: null, lpSeparated: false, holders: [] };
  const lpAccounts = new Set(rug.markets.map((m) => m.liquidityA).filter(Boolean));
  let lpSeparated = false;
  const holders = [];
  for (const h of rug.topHolders) {
    const known = rug.knownAccounts[h.owner] || rug.knownAccounts[h.address];
    const isLp = lpAccounts.has(h.address) || (pairAddress && h.owner === pairAddress) || known?.type === 'AMM';
    if (isLp) { lpSeparated = true; continue; }
    holders.push(h);
  }
  const top10 = holders.slice(0, 10);
  return {
    top10Pct: top10.reduce((a, h) => a + (h.pct || 0), 0),
    top1Pct: holders.length ? holders[0].pct : null,
    lpSeparated,
    holders,
  };
}

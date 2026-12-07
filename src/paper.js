// Paper trading play dip token migrasi. Logika murni, tanpa I/O:
// entry dari kandidat screening, exit TP1/runner/breakeven/SL/MC floor/time-stop.
// Fee simulasi per sisi masuk PnL dan kas.

export function entryCostSol(sizeSol, cfg) {
  return sizeSol * (1 + cfg.fee_pct_per_side / 100);
}

// Nilai jual fraksi posisi pada harga kini, setelah fee sisi jual.
export function exitProceedsSol(pos, fraction, price, cfg) {
  const ratio = price / pos.entryPrice;
  return pos.sizeSol * fraction * ratio * (1 - cfg.fee_pct_per_side / 100);
}

// PnL bersih fraksi yang dijual: hasil jual - modal fraksi itu (termasuk fee beli).
export function exitPnlSol(pos, fraction, price, cfg) {
  return exitProceedsSol(pos, fraction, price, cfg) - pos.sizeSol * fraction * (1 + cfg.fee_pct_per_side / 100);
}

// Tentukan aksi exit untuk satu posisi pada harga/MC/waktu kini.
// Mengembalikan daftar aksi {type, fraction} dari sisa posisi (remainingFraction).
export function evaluateExit(pos, price, mcUsd, now, cfg) {
  if (!price || price <= 0) return [];
  const ratio = price / pos.entryPrice;
  const ageDays = (now - pos.entryAt) / 86400e3;
  const rem = pos.remainingFraction;
  if (ageDays >= cfg.time_stop_days) return [{ type: 'time_stop', fraction: rem }];
  if (mcUsd != null && mcUsd < cfg.sl_mc_usd) return [{ type: 'mc_floor', fraction: rem }];
  if (ratio <= 1 - cfg.sl_pct / 100) return [{ type: 'sl', fraction: rem }];
  const actions = [];
  let remaining = rem;
  if (!pos.tp1Done && ratio >= 1 + cfg.tp1_pct / 100) {
    const f = Math.min(0.5, remaining);
    actions.push({ type: 'tp1', fraction: f });
    remaining -= f;
  }
  if (remaining > 0 && (pos.tp1Done || actions.length) && ratio >= 1 + cfg.runner_tp_pct / 100) {
    actions.push({ type: 'runner_tp', fraction: remaining });
    remaining = 0;
  } else if (remaining > 0 && pos.tp1Done && ratio <= 1) {
    actions.push({ type: 'breakeven', fraction: remaining });
    remaining = 0;
  }
  return actions;
}

export function openPosition({ id, token, score, now, cfg }) {
  return {
    id, mint: token.mint, name: token.name, symbol: token.symbol,
    pairAddress: token.pairAddress || null,
    entryAt: now, entryPrice: token.priceUsd, entryMcUsd: token.mcUsd,
    score, sizeSol: cfg.paper_size_sol, remainingFraction: 1,
    tp1Done: false, realizedPnlSol: 0,
    lastPrice: token.priceUsd, lastMcUsd: token.mcUsd, lastSeenAt: now,
  };
}

// Terapkan satu aksi exit ke posisi; mengembalikan catatan exit.
export function applyExit(pos, action, price, mcUsd, now, cfg) {
  const proceeds = exitProceedsSol(pos, action.fraction, price, cfg);
  const pnlSol = exitPnlSol(pos, action.fraction, price, cfg);
  pos.remainingFraction = Math.max(0, +(pos.remainingFraction - action.fraction).toFixed(6));
  if (action.type === 'tp1') pos.tp1Done = true;
  pos.realizedPnlSol += pnlSol;
  pos.lastPrice = price; pos.lastMcUsd = mcUsd; pos.lastSeenAt = now;
  const closed = pos.remainingFraction <= 0;
  return {
    event: 'exit', positionId: pos.id, mint: pos.mint, name: pos.name, symbol: pos.symbol,
    reason: action.type, fraction: action.fraction, price, mcUsd,
    pnlSol, pnlPct: (pnlSol / (pos.sizeSol * action.fraction)) * 100,
    proceedsSol: proceeds, closed,
    totalPnlSol: closed ? pos.realizedPnlSol : null,
    totalPnlPct: closed ? (pos.realizedPnlSol / pos.sizeSol) * 100 : null,
    score: pos.score, at: now,
  };
}

export function equitySol(paper, cfg) {
  let eq = paper.cashSol;
  for (const pos of paper.positions) {
    if (pos.lastPrice) eq += exitProceedsSol(pos, pos.remainingFraction, pos.lastPrice, cfg);
  }
  return eq;
}

// Statistik dari catatan exit yang menutup posisi penuh.
export function paperStats(trades) {
  const closed = trades.filter((t) => t.event === 'exit' && t.closed);
  const wins = closed.filter((t) => t.totalPnlSol > 0).length;
  const totalPnlSol = closed.reduce((s, t) => s + t.totalPnlSol, 0);
  return {
    closed: closed.length, wins,
    winRatePct: closed.length ? (wins / closed.length) * 100 : null,
    expectancyPct: closed.length ? closed.reduce((s, t) => s + t.totalPnlPct, 0) / closed.length : null,
    totalPnlSol,
  };
}

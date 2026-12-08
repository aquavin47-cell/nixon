// Paper trading play dip token migrasi — mode uji DCA. Logika murni, tanpa I/O.
// Rencana DCA: tahap beli di level MC $20K/$10K/$6K (0,03/0,03/0,04 SOL).
// TP1/runner/impas dari rata-rata entry tertimbang tahap terisi;
// SL langsung aktif tiap buy, menyesuaikan persen tahap terakhir terisi:
// tahap $20K -60%, $10K -50%, $6K -25% (isian persis level: SL $8.000/$5.000/$4.500).
// Fee simulasi per sisi tiap tahap dan exit masuk PnL dan kas.

export function entryCostSol(sizeSol, cfg) {
  return sizeSol * (1 + cfg.fee_pct_per_side / 100);
}

export function dcaLevels(cfg) {
  if (cfg.dca_enabled && Array.isArray(cfg.dca_levels) && cfg.dca_levels.length) return cfg.dca_levels;
  return [{ mc: Infinity, size: cfg.paper_size_sol }];
}

function filledStages(pos) {
  return (pos.stages || []).filter((s) => s.filled);
}

// Ukuran terisi saat ini (SOL). Posisi lama tanpa stages: sizeSol penuh.
export function filledSizeSol(pos) {
  if (!pos.stages) return pos.sizeSol;
  return filledStages(pos).reduce((s, x) => s + x.sizeSol, 0);
}

// Rata-rata entry tertimbang ukuran tahap terisi (harga & MC).
export function avgEntry(pos) {
  const f = filledStages(pos);
  if (!f.length) return { price: pos.entryPrice || null, mcUsd: pos.entryMcUsd || null };
  const tot = f.reduce((s, x) => s + x.sizeSol, 0);
  return {
    price: f.reduce((s, x) => s + x.sizeSol * x.fillPrice, 0) / tot,
    mcUsd: f.reduce((s, x) => s + x.sizeSol * x.fillMcUsd, 0) / tot,
  };
}

// Nilai jual fraksi posisi terisi pada harga kini, setelah fee sisi jual.
// PnL eksak per tahap: tiap tahap dinilai dari harga isinya sendiri.
export function exitProceedsSol(pos, fraction, price, cfg) {
  const fee = 1 - cfg.fee_pct_per_side / 100;
  const f = filledStages(pos);
  if (!f.length) return pos.sizeSol * fraction * (price / pos.entryPrice) * fee;
  return f.reduce((s, x) => s + x.sizeSol * fraction * (price / x.fillPrice), 0) * fee;
}

export function exitPnlSol(pos, fraction, price, cfg) {
  return exitProceedsSol(pos, fraction, price, cfg)
    - filledSizeSol(pos) * fraction * (1 + cfg.fee_pct_per_side / 100);
}

// Persen SL tahap: dari stage tersimpan, atau config level yang sama
// (posisi lama sebelum sl_pct per level), fallback sl_pct umum.
export function stageSlPct(pos, stage, cfg) {
  if (stage?.slPct != null) return stage.slPct;
  const lvl = (cfg.dca_levels || []).find((l) => l.mc === stage?.levelMc);
  return lvl?.sl_pct ?? cfg.sl_pct ?? null;
}

// Trigger berikutnya untuk tampilan: TP1, runner, SL, tahap DCA berikut.
export function dcaTriggers(pos, cfg) {
  const avg = avgEntry(pos);
  const f = filledStages(pos);
  const last = f[f.length - 1];
  const slPct = last ? stageSlPct(pos, last, cfg) : null;
  const next = (pos.stages || []).find((s) => !s.filled);
  return {
    avgMcUsd: avg.mcUsd,
    tp1McUsd: avg.mcUsd ? avg.mcUsd * (1 + cfg.tp1_pct / 100) : null,
    tp2McUsd: avg.mcUsd && cfg.tp2_pct ? avg.mcUsd * (1 + cfg.tp2_pct / 100) : null,
    runnerMcUsd: avg.mcUsd ? avg.mcUsd * (1 + cfg.runner_tp_pct / 100) : null,
    peakMcUsd: pos.peakMcUsd || null,
    trailingMcUsd: pos.tp1Done && pos.peakMcUsd && cfg.trailing_pct ? pos.peakMcUsd * (1 - cfg.trailing_pct / 100) : null,
    slMcUsd: last && slPct != null ? last.fillMcUsd * (1 - slPct / 100) : null,
    slPct,
    nextStage: next ? { levelMc: next.levelMc, sizeSol: next.sizeSol } : null,
    filledCount: f.length,
    stageCount: (pos.stages || []).length,
  };
}

// Isi tahap DCA yang levelnya sudah tersentuh MC kini. Mengembalikan daftar
// isian {stageIndex, levelMc, sizeSol, price, mcUsd, costSol}.
export function fillDueStages(pos, price, mcUsd, now, cfg) {
  if (!pos.stages || !price || mcUsd == null) return [];
  const fills = [];
  pos.stages.forEach((s, i) => {
    if (s.filled || mcUsd > s.levelMc) return;
    s.filled = true; s.fillPrice = price; s.fillMcUsd = mcUsd; s.fillAt = now;
    if (!pos.entryAt) pos.entryAt = now;
    fills.push({ stageIndex: i, levelMc: s.levelMc, sizeSol: s.sizeSol, price, mcUsd, costSol: entryCostSol(s.sizeSol, cfg) });
  });
  if (fills.length) {
    const avg = avgEntry(pos);
    pos.entryPrice = avg.price; pos.entryMcUsd = avg.mcUsd;
    pos.sizeSol = filledSizeSol(pos);
  }
  pos.lastPrice = price; pos.lastMcUsd = mcUsd; pos.lastSeenAt = now;
  return fills;
}

// Tentukan aksi exit pada harga/MC/waktu kini.
export function evaluateExit(pos, price, mcUsd, now, cfg) {
  if (!price || price <= 0 || filledSizeSol(pos) <= 0) return [];
  const avg = avgEntry(pos);
  const ratio = price / avg.price;
  const ageDays = pos.entryAt ? (now - pos.entryAt) / 86400e3 : 0;
  const rem = pos.remainingFraction;
  if (ageDays >= cfg.time_stop_days) return [{ type: 'time_stop', fraction: rem }];
  if (cfg.dca_enabled) {
    // SL persen tahap terakhir terisi; lantai MC lama tidak berlaku mode uji.
    const trig = dcaTriggers(pos, cfg);
    if (mcUsd != null && trig.slMcUsd != null && mcUsd <= trig.slMcUsd) {
      return [{ type: 'sl', fraction: rem }];
    }
  } else {
    if (mcUsd != null && mcUsd < cfg.sl_mc_usd) return [{ type: 'mc_floor', fraction: rem }];
    if (ratio <= 1 - cfg.sl_pct / 100) return [{ type: 'sl', fraction: rem }];
  }
  if (pos.tp1Done && mcUsd != null) pos.peakMcUsd = Math.max(pos.peakMcUsd || 0, mcUsd);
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
  } else if (remaining > 0 && (pos.tp1Done || actions.length) && cfg.tp2_pct && ratio >= 1 + cfg.tp2_pct / 100) {
    actions.push({ type: 'tp2', fraction: remaining });
    remaining = 0;
  } else if (remaining > 0 && pos.tp1Done && cfg.trailing_pct && mcUsd != null
      && pos.peakMcUsd && mcUsd <= pos.peakMcUsd * (1 - cfg.trailing_pct / 100)) {
    actions.push({ type: 'trailing_stop', fraction: remaining });
    remaining = 0;
  } else if (remaining > 0 && pos.tp1Done && ratio <= 1) {
    actions.push({ type: 'breakeven', fraction: remaining });
    remaining = 0;
  }
  return actions;
}

// Buat rencana DCA baru (belum ada tahap terisi; fillDueStages mengisinya).
export function openPosition({ id, token, score, now, cfg }) {
  const levels = dcaLevels(cfg);
  return {
    id, mint: token.mint, name: token.name, symbol: token.symbol,
    pairAddress: token.pairAddress || null,
    entryAt: null, entryPrice: null, entryMcUsd: null,
    plannedAt: now, plannedSizeSol: levels.reduce((s, l) => s + l.size, 0),
    stages: levels.map((l) => ({ levelMc: l.mc, sizeSol: l.size, slPct: l.sl_pct ?? null, filled: false, fillPrice: null, fillMcUsd: null, fillAt: null })),
    score, sizeSol: 0, remainingFraction: 1,
    tp1Done: false, peakMcUsd: null, realizedPnlSol: 0,
    lastPrice: token.priceUsd, lastMcUsd: token.mcUsd, lastSeenAt: now,
  };
}

export function applyExit(pos, action, price, mcUsd, now, cfg) {
  const proceeds = exitProceedsSol(pos, action.fraction, price, cfg);
  const pnlSol = exitPnlSol(pos, action.fraction, price, cfg);
  const filled = filledSizeSol(pos);
  pos.remainingFraction = Math.max(0, +(pos.remainingFraction - action.fraction).toFixed(6));
  if (action.type === 'tp1') { pos.tp1Done = true; pos.peakMcUsd = Math.max(pos.peakMcUsd || 0, mcUsd || 0); }
  pos.realizedPnlSol += pnlSol;
  pos.lastPrice = price; pos.lastMcUsd = mcUsd; pos.lastSeenAt = now;
  const closed = pos.remainingFraction <= 0;
  return {
    event: 'exit', positionId: pos.id, mint: pos.mint, name: pos.name, symbol: pos.symbol,
    reason: action.type, fraction: action.fraction, price, mcUsd,
    pnlSol, pnlPct: (pnlSol / (filled * action.fraction)) * 100,
    proceedsSol: proceeds, closed,
    totalPnlSol: closed ? pos.realizedPnlSol : null,
    totalPnlPct: closed ? (pos.realizedPnlSol / filled) * 100 : null,
    score: pos.score, at: now,
  };
}

export function equitySol(paper, cfg) {
  let eq = paper.cashSol;
  for (const pos of paper.positions) {
    if (pos.lastPrice && filledSizeSol(pos) > 0) {
      eq += exitProceedsSol(pos, pos.remainingFraction, pos.lastPrice, cfg);
    }
  }
  return eq;
}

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

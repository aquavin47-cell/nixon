// Gerbang tunggal semua panggilan GeckoTerminal (candle + discovery).
// Diagnosis 2026-12-10: candle gagal 10/24 persisten. Beban lama per
// 5 menit: 24 cek candle (jeda 2,5 dtk, retry 429 sesudah 4 dtk =
// panggilan gagal berlipat) + new_pools 10 halaman tiap 150 dtk
// (jeda 1,5 dtk) + new_pools lagi di discovery siklus. Burst candle
// dan new_pools tumpang tindih tanpa pacing bersama -> 429 massal,
// lalu retry menghantam lagi di jendela yang sama.
//
// Gerbang ini: antrean prioritas (candle > discovery), jeda minimum
// antar dispatch (pullback_gecko_min_gap_ms, default 5000 — smoke
// 2026-12-10 pacing 3 dtk masih 429 di halaman new_pools ke-5), dan
// backoff 429 GLOBAL: satu 429 menahan semua panggilan Gecko sampai
// retry_after / backoff eksponensial lewat. Pemanggil yang tidak mau
// menunggu lama (candle: sinyal kedaluwarsa >7 menit; discovery:
// poll berikut saja) memberi maxBackoffWaitMs — bila sisa backoff
// lebih lama, panggilan ditolak cepat sebagai 429 tanpa dispatch.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createGeckoGate({ fetchImpl = fetch, sleepFn = sleep, nowFn = Date.now } = {}) {
  const queue = [];
  let processing = false;
  let nextDispatchAt = 0;
  let backoffUntil = 0;
  let failures = 0;

  async function process() {
    if (processing) return;
    processing = true;
    try {
      while (queue.length) {
        // Prioritas: 0 = candle (sinyal segar), 1 = discovery.
        queue.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
        const item = queue[0];
        const now = nowFn();
        const backoffWait = backoffUntil - now;
        if (backoffWait > item.maxBackoffWaitMs) {
          queue.shift();
          const e = new Error(`429 gecko backoff global ${Math.ceil(backoffWait / 1000)} dtk`);
          e.status = 429;
          e.retryAfterSec = Math.ceil(backoffWait / 1000);
          item.reject(e);
          continue;
        }
        // Deadline antrean (pelajaran Kaiser): job basi ditolak cepat,
        // satu 429/antrean macet tidak membekukan semua pemanggil.
        if (now - item.enqueuedAt > item.deadlineMs) {
          queue.shift();
          const e = new Error(`queue_deadline gecko ${item.deadlineMs}ms`);
          e.status = 408; e.queueDeadline = true;
          item.reject(e); continue;
        }
        const wait = Math.max(nextDispatchAt, backoffUntil) - now;
        if (wait > item.deadlineMs - (now - item.enqueuedAt)) {
          queue.shift();
          const e = new Error(`queue_deadline gecko ${item.deadlineMs}ms (tunggu ${wait}ms)`);
          e.status = 408; e.queueDeadline = true;
          item.reject(e); continue;
        }
        if (wait > 0) await sleepFn(wait);
        queue.shift();
        nextDispatchAt = nowFn() + item.minGapMs;
        try {
          const r = await fetchImpl(item.url, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(8000),
          });
          if (r.status === 429) {
            failures++;
            const ra = Number(r.headers?.get?.('retry-after'));
            const backoffMs = ra > 0 ? ra * 1000
              : Math.min(120000, item.backoffBaseMs * 2 ** (failures - 1));
            backoffUntil = nowFn() + backoffMs;
            const e = new Error(`429 ${item.url}`);
            e.status = 429;
            e.retryAfterSec = Math.ceil(backoffMs / 1000);
            item.reject(e);
          } else if (!r.ok) {
            const e = new Error(`${r.status} ${item.url}`);
            e.status = r.status;
            item.reject(e);
          } else {
            failures = 0;
            item.resolve(await r.json());
          }
        } catch (e) {
          item.reject(e);
        }
      }
    } finally {
      processing = false;
    }
  }

  let seq = 0;
  function fetchJson(url, { priority = 1, cfg = {}, maxBackoffWaitMs = 0, deadlineMs = null } = {}) {
    return new Promise((resolve, reject) => {
      queue.push({
        url, priority, resolve, reject, seq: seq++, maxBackoffWaitMs,
        enqueuedAt: nowFn(),
        deadlineMs: deadlineMs ?? cfg.pullback_gecko_queue_deadline_ms ?? 45000,
        minGapMs: cfg.pullback_gecko_min_gap_ms ?? 5000,
        backoffBaseMs: cfg.pullback_gecko_backoff_base_ms ?? 30000,
      });
      process();
    });
  }
  return { fetchJson, state: () => ({ queued: queue.length, backoffUntil, failures }) };
}

// Singleton proses: candle dan discovery berbagi pacing + backoff.
const gate = createGeckoGate();
export const geckoFetchJson = (url, opts) => gate.fetchJson(url, opts);
export const geckoGateState = () => gate.state();

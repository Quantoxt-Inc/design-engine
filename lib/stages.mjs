// F15: one stage runner. Every stage gets a timeout, one retry, and a
// recorded outcome; a failed stage never stops later independent stages.
export function withTimeout(promise, ms, name, onTimeout) {
  let t = null;
  const gate = new Promise((_, reject) => {
    t = setTimeout(() => {
      try { onTimeout && onTimeout(); } catch {}
      reject(new Error(`stage timeout: ${name} exceeded ${ms} ms`));
    }, ms);
  });
  return Promise.race([promise, gate]).finally(() => { if (t) clearTimeout(t); });
}

export async function runStage(name, fn, { timeoutMs = 60000, retries = 1 } = {}) {
  const t0 = Date.now();
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    // Fresh cancel token per attempt: a timed-out attempt stops at the next
    // tile boundary instead of writing late files after the report.
    const token = { cancelled: false };
    try {
      const result = await withTimeout(
        Promise.resolve().then(() => fn(token)), timeoutMs, name,
        () => { token.cancelled = true; },
      );
      return { name, ok: true, ms: Date.now() - t0, attempts: attempt + 1, result };
    } catch (e) {
      lastErr = e;
      // F36: retrying against a dead target only burns time; fail fast so
      // the run short-circuits to failed: target closed.
      if (isTargetClosed(e?.message || e)) break;
    }
  }
  return { name, ok: false, ms: Date.now() - t0, attempts: retries + 1, error: String(lastErr?.message || lastErr) };
}

// F36: matcher for "the page or browser is gone". Shared by runStage
// (no retry), the browser helpers (fast fail via page.isClosed), and the
// pipeline short-circuit (every later stage is failed: target closed).
export function isTargetClosed(err) {
  return /target.*closed|session closed|connection closed|no target with given id|cannot find context|browser has been closed/i
    .test(String(err || ''));
}

const LAGOS_TZ = "Africa/Lagos";

const LAST_CODE_KEY = "nysc_last_code";
const PASS_CACHE_KEY = "nysc_today_pass";

export function getLagosDay(date = new Date()) {
  return date.toLocaleDateString("en-CA", { timeZone: LAGOS_TZ });
}

export function getLagosMonth(date = new Date()) {
  return getLagosDay(date).slice(0, 7);
}

export function formatTimeLagos(date, includeSeconds = false) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("en-US", {
    timeZone: LAGOS_TZ,
    hour: "2-digit",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {}),
  });
}

export function formatDateLongLagos(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-GB", {
    timeZone: LAGOS_TZ,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function parseHHMM(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

export function isLateInLagos(date, cutoffHHMM = "08:30") {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: LAGOS_TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value || 0) % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return hour * 60 + minute > parseHHMM(cutoffHHMM);
}

export function ordinal(n) {
  const suffixes = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (suffixes[(v - 20) % 10] || suffixes[v] || suffixes[0]);
}

export function titleCaseName(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/(^|[\s\-'])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
}

/**
 * Strips whitespace (e.g. "LA / 26A / 0123") and validates standard Lagos NYSC state codes
 * across any batch year (e.g. LA/25C/..., LA/26A/..., LA/28B/...).
 */
export function normalizeStateCode(raw) {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^LA\/\d{2}[ABC]\/\d{4,6}$/.test(cleaned)) return null;
  return {
    code: cleaned,
    codeId: cleaned.replace(/\//g, "_"),
  };
}

export function getDeviceId() {
  try {
    let d = localStorage.getItem("deviceId");
    if (!d) {
      d = crypto.randomUUID
        ? crypto.randomUUID()
        : `dev_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      localStorage.setItem("deviceId", d);
    }
    return d;
  } catch {
    return crypto.randomUUID
      ? crypto.randomUUID()
      : `dev_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  }
}

/**
 * Safe private-mode check: only blocks when localStorage writes actually fail.
 * Removes the Chrome < 9.5 GB storage-quota heuristic that falsely locked out low-storage Android phones.
 */
export function isStorageBlocked() {
  try {
    localStorage.setItem("_nysc_test", "1");
    localStorage.removeItem("_nysc_test");
    return false;
  } catch {
    return true;
  }
}

export function getLastCode() {
  try {
    return localStorage.getItem(LAST_CODE_KEY) || "";
  } catch {
    return "";
  }
}

export function saveLastCode(code) {
  try {
    if (code) localStorage.setItem(LAST_CODE_KEY, code);
  } catch {
    // Ignore storage errors
  }
}

export function getCachedPass(day, uid) {
  try {
    const raw = localStorage.getItem(PASS_CACHE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (p && p.day === day && p.uid === uid && p.number) {
      return p;
    }
  } catch {
    // Ignore corrupt cache
  }
  return null;
}

export function saveCachedPass(pass) {
  try {
    localStorage.setItem(PASS_CACHE_KEY, JSON.stringify(pass));
  } catch {
    // Ignore storage errors
  }
}

export function clearCachedPass() {
  try {
    localStorage.removeItem(PASS_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Races a promise against a timeout and clears the timer cleanly on completion (no dangling timers).
 */
export function withTimeout(promise, ms) {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timerId));
}

/**
 * Retries transient Firestore network drops AND rush-hour transaction contention
 * (aborted, failed-precondition, unavailable, deadline-exceeded, resource-exhausted, timeout).
 */
export async function runWithRetry(fn, maxAttempts = 4, onRetry = null) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const code = String(err?.code || "").toLowerCase();
      const isTimeout = err?.message === "timeout";
      const isContention = code === "aborted" || code === "failed-precondition";
      const isNetwork =
        isTimeout ||
        code === "unavailable" ||
        code === "deadline-exceeded" ||
        code === "resource-exhausted";

      if ((!isContention && !isNetwork) || attempt >= maxAttempts) {
        throw err;
      }

      onRetry?.(isContention ? "busy" : "network", attempt, maxAttempts);
      const delayMs = isContention
        ? 180 * attempt + Math.floor(Math.random() * 260)
        : 1000 * attempt + Math.floor(Math.random() * 350);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

export function csvEscapeCell(val) {
  let s = val === null || val === undefined ? "" : String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

export function downloadCsv(filename, headers, rows) {
  const lines = [
    headers.map(csvEscapeCell).join(","),
    ...rows.map((r) => r.map(csvEscapeCell).join(",")),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

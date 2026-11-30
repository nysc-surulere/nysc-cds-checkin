export function haversineMetres(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Evaluates raw (unrounded) GPS accuracy and fresh readings for mock-GPS indicators:
 * acc<2m, no-jitter (3+ identical coordinates), and on-pin (< 2m from exact venue pin).
 */
export function computeSpoofFlags(fix, awayM, freshPoints = []) {
  const flags = [];
  if (!(fix.acc >= 2)) flags.push("acc<2m");
  if (freshPoints.length >= 3 && new Set(freshPoints.map((r) => `${r[0]},${r[1]}`)).size === 1) {
    flags.push("no-jitter");
  }
  if (awayM < 2) flags.push("on-pin");
  return flags;
}

const MAX_STALE_AGE_MS = 15_000;
const IDEAL_ACCURACY_M = 35;
const CONVERGED_ACCURACY_M = 65;
const EARLY_SETTLE_MS = 3_500;
const MID_SETTLE_MS = 9_500;
const HARD_TIMEOUT_MS = 22_000;

/**
 * Real-time watchPosition tracker with scheduled settle timers.
 * Fixes the stationary-device hang where a phone emitting one good GPS fix at t=1s
 * would wait 22s and then fail the freshness check because no second callback arrived.
 */
export class LiveGpsTracker {
  constructor({
    venue,
    maxAccuracyM = 150,
    onUpdate,
    timings = {
      earlySettleMs: EARLY_SETTLE_MS,
      midSettleMs: MID_SETTLE_MS,
      hardTimeoutMs: HARD_TIMEOUT_MS,
    },
  }) {
    this.venue = venue;
    this.maxAccuracyM = maxAccuracyM;
    this.onUpdate = onUpdate;
    this.timings = timings;
    this.watchId = null;
    this.earlyTimer = null;
    this.midTimer = null;
    this.hardTimer = null;
    this.startedAt = 0;
    this.staleIgnored = 0;
    this.sampleCount = 0;
    this.freshPoints = [];
    this.bestFix = null;
    this.lastFreshFix = null;
    this.lastJumpM = Infinity;
    this.locked = false;
  }

  start() {
    this.stop();

    if (typeof navigator === "undefined" || !navigator.geolocation) {
      this.emitError(
        "unsupported",
        "This browser cannot read your location. Open this link in Chrome or Safari."
      );
      return;
    }

    this.startedAt = Date.now();
    this.staleIgnored = 0;
    this.sampleCount = 0;
    this.freshPoints = [];
    this.bestFix = null;
    this.lastFreshFix = null;
    this.lastJumpM = Infinity;
    this.locked = false;

    this.onUpdate({
      phase: "acquiring",
      fix: null,
      freshPoints: [],
      isApproximateSuspected: false,
      errorCode: null,
      message: "Finding your location...",
    });

    // Scheduled settle checks so stationary phones with a good fix resolve promptly
    this.earlyTimer = setTimeout(() => this.trySettle(false), this.timings.earlySettleMs);
    this.midTimer = setTimeout(() => this.trySettle(true), this.timings.midSettleMs);
    this.hardTimer = setTimeout(() => this.handleTimeout(), this.timings.hardTimeoutMs);

    this.watchId = navigator.geolocation.watchPosition(
      (pos) => this.handlePosition(pos),
      (err) => this.handleError(err),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 }
    );
  }

  stop() {
    if (this.watchId !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    this.clearTimers();
  }

  clearTimers() {
    if (this.earlyTimer !== null) {
      clearTimeout(this.earlyTimer);
      this.earlyTimer = null;
    }
    if (this.midTimer !== null) {
      clearTimeout(this.midTimer);
      this.midTimer = null;
    }
    if (this.hardTimer !== null) {
      clearTimeout(this.hardTimer);
      this.hardTimer = null;
    }
  }

  emitError(errorCode, message, isApproximateSuspected = false) {
    this.onUpdate({
      phase: "error",
      fix: this.bestFix,
      freshPoints: this.freshPoints.slice(),
      isApproximateSuspected,
      errorCode,
      message,
    });
  }

  emitLocked(fix) {
    this.locked = true;
    this.clearTimers();
    const ageNow = Math.max(0, Date.now() - fix.timestamp);
    this.onUpdate({
      phase: "locked",
      fix: { ...fix, ageMs: ageNow },
      freshPoints: this.freshPoints.slice(),
      isApproximateSuspected: false,
      errorCode: null,
      message: `${fix.distanceM} m from venue (±${Math.round(fix.acc)} m)`,
    });
  }

  trySettle(allowRelaxed) {
    if (this.locked || !this.bestFix) return;
    const ageNow = Date.now() - this.bestFix.timestamp;
    if (ageNow > 18_000) return;

    const stablePair = this.sampleCount >= 2 && this.lastJumpM <= 45;
    if (
      this.bestFix.acc <= IDEAL_ACCURACY_M ||
      (stablePair && this.bestFix.acc <= CONVERGED_ACCURACY_M) ||
      (allowRelaxed && this.bestFix.acc <= this.maxAccuracyM)
    ) {
      this.emitLocked(this.bestFix);
    }
  }

  handlePosition(pos) {
    const now = Date.now();
    const elapsedMs = now - this.startedAt;
    const acc = pos.coords.accuracy;
    if (typeof acc !== "number" || !Number.isFinite(acc) || acc < 0) return;

    let ageMs = now - pos.timestamp;
    if (ageMs < 0 && ageMs > -5000) ageMs = 0;

    // Ignore stale OS-cached fixes older than 15s or predating this session
    if (ageMs > MAX_STALE_AGE_MS || pos.timestamp < this.startedAt - 10_000) {
      this.staleIgnored += 1;
      const secs = Math.max(1, Math.round(ageMs / 1000));
      const label = secs >= 60 ? `${Math.round(secs / 60)} min old` : `${secs}s old`;
      this.onUpdate({
        phase: "filtering_stale",
        fix: this.bestFix,
        freshPoints: this.freshPoints.slice(),
        isApproximateSuspected: false,
        errorCode: null,
        message: `Refreshing an older saved location (${label}). Waiting for live location...`,
      });
      return;
    }

    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const distanceM = Math.round(haversineMetres(lat, lng, this.venue.lat, this.venue.lng));

    const fix = {
      lat,
      lng,
      acc,
      distanceM,
      timestamp: pos.timestamp,
      ageMs: Math.max(0, Math.round(ageMs)),
    };

    const prev = this.lastFreshFix;
    this.lastFreshFix = fix;
    this.sampleCount += 1;
    this.freshPoints.push([lat, lng]);
    if (this.freshPoints.length > 10) this.freshPoints.shift();

    this.lastJumpM = prev ? haversineMetres(prev.lat, prev.lng, fix.lat, fix.lng) : Infinity;

    if (
      !this.bestFix ||
      now - this.bestFix.timestamp > 8_000 ||
      fix.acc <= this.bestFix.acc + 10 ||
      (this.sampleCount === 2 && this.lastJumpM > 80 && fix.acc <= this.maxAccuracyM)
    ) {
      this.bestFix = fix;
    }

    const best = this.bestFix;
    const stablePair = this.sampleCount >= 2 && this.lastJumpM <= 45;
    const ready =
      (elapsedMs >= this.timings.earlySettleMs &&
        (best.acc <= IDEAL_ACCURACY_M || (stablePair && best.acc <= CONVERGED_ACCURACY_M))) ||
      (this.sampleCount >= 3 && best.acc <= IDEAL_ACCURACY_M) ||
      (elapsedMs >= this.timings.midSettleMs && best.acc <= this.maxAccuracyM);

    if (ready) {
      this.emitLocked(best);
      return;
    }

    const isApprox = elapsedMs >= 5_000 && best.acc > 250;
    this.onUpdate({
      phase: "refining",
      fix: best,
      freshPoints: this.freshPoints.slice(),
      isApproximateSuspected: isApprox,
      errorCode: null,
      message: isApprox
        ? `Your phone is only sharing a rough area (±${Math.round(best.acc)} m). See the steps below to allow accurate location.`
        : `Getting a clearer GPS signal (±${Math.round(best.acc)} m)...`,
    });
  }

  handleTimeout() {
    if (this.locked) return;

    if (this.bestFix && this.bestFix.acc <= this.maxAccuracyM) {
      const ageNow = Date.now() - this.bestFix.timestamp;
      if (ageNow <= 20_000) {
        this.emitLocked(this.bestFix);
        return;
      }
    }

    this.stop();
    if (this.bestFix && this.bestFix.acc > this.maxAccuracyM) {
      const approx = this.bestFix.acc > 250;
      this.emitError(
        "unavailable",
        approx
          ? `Your phone is only sharing a rough area (±${Math.round(this.bestFix.acc)} m). Follow the steps below to turn on Precise location, then tap Refresh.`
          : `GPS signal is still weak (±${Math.round(this.bestFix.acc)} m; needs ±${this.maxAccuracyM} m or better). Step into an open area and tap Refresh.`,
        approx
      );
    } else if (this.staleIgnored > 0 && this.sampleCount === 0) {
      this.emitError(
        "stale_only",
        "Your phone only sent an old saved location. Turn Location off and back on, then tap Refresh."
      );
    } else {
      this.emitError(
        "timeout",
        "Could not get your live location in time. Make sure phone Location is on, step outside, and tap Refresh."
      );
    }
  }

  handleError(err) {
    if (this.locked && err.code === 3) return;
    this.stop();
    if (err.code === 1) {
      this.emitError(
        "permission_denied",
        "Location access is turned off for this site. Allow Location using the steps below, then tap Refresh."
      );
    } else if (err.code === 2) {
      this.emitError(
        "unavailable",
        "Your phone could not find your location. Turn on phone Location, move to an open spot, and tap Refresh."
      );
    } else {
      this.handleTimeout();
    }
  }
}

export function acquireFreshGpsFix({ venue, maxAccuracyM = 150, onProgress }) {
  return new Promise((resolve, reject) => {
    const tracker = new LiveGpsTracker({
      venue,
      maxAccuracyM,
      onUpdate: (state) => {
        onProgress?.(state);
        if (state.phase === "locked" && state.fix) {
          tracker.stop();
          resolve({ fix: state.fix, freshPoints: state.freshPoints });
        } else if (state.phase === "error") {
          tracker.stop();
          reject(new Error(state.message));
        }
      },
    });
    tracker.start();
  });
}

export async function getGeoPermissionState() {
  try {
    if (typeof navigator !== "undefined" && navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: "geolocation" });
      return status.state;
    }
  } catch {
    // Safari may not support permissions.query("geolocation")
  }
  return "unknown";
}

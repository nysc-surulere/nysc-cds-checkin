import {
  doc,
  getDoc,
  runTransaction,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-lite.js";
import {
  BLOCK_PRIVATE,
  MAX_ACCURACY_M,
  RADIUS_M,
  TEST_MODE,
  VENUE,
} from "./config.js";
import { auth, db } from "./firebase.js";
import {
  describeAuthError,
  initAuth,
  renderWebViewBanner,
  signInWithGoogle,
  signOutUser,
} from "./auth.js";
import { startCelebration, stopCelebration } from "./celebrate.js";
import {
  LiveGpsTracker,
  acquireFreshGpsFix,
  computeSpoofFlags,
  getGeoPermissionState,
  haversineMetres,
} from "./gps.js";
import {
  clearCachedPass,
  formatDateLongLagos,
  formatTimeLagos,
  getCachedPass,
  getDeviceId,
  getLagosDay,
  getLastCode,
  isStorageBlocked,
  normalizeStateCode,
  ordinal,
  runWithRetry,
  saveCachedPass,
  saveLastCode,
  titleCaseName,
  withTimeout,
} from "./utils.js";

const $ = (id) => document.getElementById(id);

const deviceId = getDeviceId();
let testCount = 0;
let authEpoch = 0;
let signingIn = false;
let submitting = false;
let currentUser = null;
let showingPass = false;
let gpsState = {
  phase: "idle",
  fix: null,
  freshPoints: [],
  isApproximateSuspected: false,
  errorCode: null,
  message: "",
};

$("testbar").hidden = !TEST_MODE;
renderWebViewBanner($("webview-banner"));

function setBanner(el, msg) {
  el.textContent = msg || "";
  el.hidden = !msg;
}

async function loadMemberName(codeId, epoch) {
  if (!codeId) return;
  try {
    const snap = await getDoc(doc(db, "names", codeId));
    if (epoch !== authEpoch || !showingPass || !snap.exists()) return;
    const parts = String(snap.data()?.n || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length) {
      $("welcome").textContent =
        "Welcome, Corps Member " + titleCaseName(parts.length > 1 ? parts[1] : parts[0]);
    }
  } catch {
    // Member name display is optional; keep generic welcome on error
  }
}

function showPass({ number, date, codeId = "", email = "" }, epoch = authEpoch) {
  showingPass = true;
  tracker.stop();

  $("welcome").textContent = "Welcome, Corps Member";
  $("ord").textContent =
    number === 1
      ? "You're the first to check in today."
      : `You're the ${ordinal(number)} to check in today.`;
  $("num").style.fontSize = number >= 1000 ? "68px" : number >= 100 ? "88px" : "";
  $("time").textContent = formatTimeLagos(date);
  $("date").textContent = formatDateLongLagos(date);
  $("pass-signout").textContent = email ? `Sign out (${email})` : "Sign out";

  $("screen-form").hidden = true;
  $("screen-ok").hidden = false;
  startCelebration($("screen-ok"), $("num"), number);

  if (codeId) void loadMemberName(codeId, epoch);
}

function showForm() {
  showingPass = false;
  stopCelebration($("screen-ok"));
  $("screen-ok").hidden = true;
  $("screen-form").hidden = false;
}

function renderGps(state) {
  gpsState = state;
  const card = $("loc-card");
  const dot = $("loc-dot");
  const title = $("loc-title");
  const detail = $("loc-detail");
  const help = $("loc-help");
  const refresh = $("loc-refresh");

  const fix = state.fix;
  const inRange = fix && fix.distanceM <= RADIUS_M;

  let tone = "neutral";
  if (state.phase === "locked") tone = inRange ? "ok" : "warn";
  else if (state.phase === "error") tone = "error";
  else if (state.isApproximateSuspected) tone = "warn";

  card.className = `loc-row${tone !== "neutral" ? ` loc-row--${tone}` : ""}`;
  dot.className = `dot${tone !== "neutral" ? ` dot--${tone}` : ""}`;
  refresh.disabled = state.phase === "acquiring";
  refresh.textContent = state.phase === "idle" ? "Check now" : "Refresh";

  if (state.phase === "idle") title.textContent = "Location";
  else if (state.phase === "acquiring") title.textContent = "Finding your location...";
  else if (state.phase === "filtering_stale") title.textContent = "Updating your location...";
  else if (state.phase === "refining") title.textContent = "Getting a clearer signal...";
  else if (state.phase === "locked") title.textContent = inRange ? "You are at the venue" : "Too far from the venue";
  else title.textContent = "Location needed";

  if (state.phase === "locked" && fix) {
    const freshText = fix.ageMs < 2000 ? "live" : `${Math.round(fix.ageMs / 1000)}s ago`;
    detail.textContent = `About ${fix.distanceM} m from the venue (within ${RADIUS_M} m allowed) · signal ±${Math.round(fix.acc)} m · ${freshText}`;
    if (!inRange) {
      detail.textContent += `. Move closer to ${VENUE.name} and tap Refresh.`;
    }
  } else {
    detail.textContent = state.message || "We will check that you are at the CDS venue.";
  }

  help.hidden = !(
    state.isApproximateSuspected ||
    state.errorCode === "permission_denied" ||
    state.errorCode === "stale_only"
  );
}

const tracker = new LiveGpsTracker({
  venue: VENUE,
  maxAccuracyM: MAX_ACCURACY_M,
  onUpdate: renderGps,
});

async function tryRecoverTodayPass(user, epoch) {
  if (TEST_MODE) return false;
  const day = getLagosDay();

  try {
    const snap = await withTimeout(getDoc(doc(db, "accounts", `${day}_${user.uid}`)), 7000);
    if (epoch !== authEpoch) return true;
    if (snap.exists()) {
      const data = snap.data();
      const t = data.at ? data.at.toDate() : new Date();
      saveCachedPass({
        day,
        uid: user.uid,
        number: data.number,
        codeId: data.codeId || "",
        timeIso: t.toISOString(),
      });
      showPass(
        {
          number: data.number,
          date: t,
          codeId: data.codeId || "",
          email: user.email || "",
        },
        epoch
      );
      return true;
    }
    clearCachedPass();
  } catch {
    const cached = getCachedPass(day, user.uid);
    if (cached) {
      if (epoch !== authEpoch) return true;
      showPass(
        {
          number: cached.number,
          date: new Date(cached.timeIso),
          codeId: cached.codeId || "",
          email: user.email || "",
        },
        epoch
      );
      return true;
    }
  }
  return false;
}

async function maybeWarmUpGps() {
  if (!currentUser || showingPass) return;
  const perm = await getGeoPermissionState();
  if (perm === "granted" && currentUser && !showingPass) {
    tracker.start();
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    tracker.stop();
  } else {
    void maybeWarmUpGps();
  }
});

initAuth(
  async (user) => {
    const epoch = ++authEpoch;
    currentUser = user;
    signingIn = false;
    $("gsign").disabled = false;
    $("gsign").textContent = "Sign in with Google";

    if (!user) {
      tracker.stop();
      showForm();
      $("auth-loading").hidden = true;
      $("signin").hidden = false;
      $("entry").hidden = true;
      return;
    }

    $("who").textContent = `Signed in as ${user.email}`;
    const last = getLastCode();
    if (last && !$("code").value.trim()) $("code").value = last;

    const recovered = await tryRecoverTodayPass(user, epoch);
    if (epoch !== authEpoch) return;

    $("auth-loading").hidden = true;
    if (!recovered) {
      showForm();
      $("signin").hidden = true;
      $("entry").hidden = false;
      setBanner($("signin-err"), "");
      void maybeWarmUpGps();
    }
  },
  (errMsg) => {
    signingIn = false;
    $("auth-loading").hidden = true;
    $("signin").hidden = false;
    $("entry").hidden = true;
    setBanner($("signin-err"), errMsg);
  }
);

$("gsign").onclick = async () => {
  if (signingIn) return;
  signingIn = true;
  setBanner($("signin-err"), "");
  $("gsign").disabled = true;
  $("gsign").textContent = "Opening Google Sign-In...";
  try {
    await signInWithGoogle();
  } catch (err) {
    setBanner($("signin-err"), describeAuthError(err));
    signingIn = false;
    $("gsign").disabled = false;
    $("gsign").textContent = "Sign in with Google";
  }
};

const handleSignOut = async () => {
  authEpoch += 1;
  tracker.stop();
  setBanner($("form-err"), "");
  setBanner($("signin-err"), "");
  renderGps({
    phase: "idle",
    fix: null,
    freshPoints: [],
    isApproximateSuspected: false,
    errorCode: null,
    message: "",
  });
  showForm();
  await signOutUser();
};

$("signout").onclick = handleSignOut;
$("pass-signout").onclick = handleSignOut;

$("loc-refresh").onclick = () => {
  setBanner($("form-err"), "");
  tracker.start();
};

$("code").addEventListener("input", (e) => {
  e.target.value = e.target.value.toUpperCase();
});

$("entry").onsubmit = async (e) => {
  e.preventDefault();
  if (submitting) return;
  setBanner($("form-err"), "");

  const user = auth.currentUser;
  if (!user) return setBanner($("form-err"), "Please sign in with Google first.");

  const rawCode = $("code").value.trim();
  if (!rawCode) return setBanner($("form-err"), "Enter your NYSC state code to check in.");

  const norm = normalizeStateCode(rawCode);
  if (!norm) {
    return setBanner(
      $("form-err"),
      "That state code does not look right. Use the format LA/26A/0123."
    );
  }
  $("code").value = norm.code;

  if (BLOCK_PRIVATE && isStorageBlocked()) {
    return setBanner(
      $("form-err"),
      "Private or incognito tabs cannot be used to check in. Open this link in a normal Chrome or Safari tab."
    );
  }

  submitting = true;
  const submitEpoch = authEpoch;
  $("go").disabled = true;
  $("go").textContent = "Checking your location...";

  try {
    let fix = gpsState.fix;
    let freshPoints = gpsState.freshPoints || [];
    const ageNow = fix ? Date.now() - fix.timestamp : Infinity;
    const needsFresh =
      gpsState.phase !== "locked" || !fix || ageNow > 15_000 || fix.acc > MAX_ACCURACY_M;

    if (needsFresh) {
      tracker.stop();
      try {
        const acquired = await acquireFreshGpsFix({
          venue: VENUE,
          maxAccuracyM: MAX_ACCURACY_M,
          onProgress: renderGps,
        });
        fix = acquired.fix;
        freshPoints = acquired.freshPoints;
      } catch (gpsErr) {
        if (submitEpoch !== authEpoch) return;
        return setBanner(
          $("form-err"),
          gpsErr?.message || "Could not get your location. Check your GPS and tap Refresh."
        );
      }
      if (submitEpoch !== authEpoch) return;
    }

    if (!fix || fix.acc > MAX_ACCURACY_M) {
      return setBanner(
        $("form-err"),
        `Your phone's location signal is too weak (±${Math.round(fix?.acc || 0)} m). Move to an open area, allow accurate location for this site, and tap Refresh.`
      );
    }

    const away = haversineMetres(fix.lat, fix.lng, VENUE.lat, VENUE.lng);
    if (away > RADIUS_M) {
      return setBanner(
        $("form-err"),
        `You appear to be too far from ${VENUE.name} (about ${Math.round(away)} m away). Move closer to the venue and tap Refresh.`
      );
    }

    const flags = computeSpoofFlags(fix, away, freshPoints);
    if (flags.length >= 2) {
      return setBanner(
        $("form-err"),
        "Your phone's location could not be verified. Turn off any fake-GPS or location-changer app, restart your phone, and try again."
      );
    }

    if (TEST_MODE) {
      saveLastCode(norm.code);
      showPass({ number: ++testCount, date: new Date(), codeId: "", email: user.email || "" }, submitEpoch);
      return;
    }

    $("go").textContent = "Saving check-in...";
    const day = getLagosDay();
    const codeId = norm.codeId;
    const cref = doc(db, "codes", codeId);
    const kref = doc(db, "checkins", `${day}_${codeId}`);
    const dref = doc(db, "devices", `${day}_${deviceId}`);
    const aref = doc(db, "accounts", `${day}_${user.uid}`);
    const lref = doc(db, "claims", codeId);
    const nref = doc(db, "counters", day);

    const res = await runWithRetry(
      () =>
        withTimeout(
          runTransaction(db, async (t) => {
            // Parallel reads cut Firestore transaction lock duration ~6x during rush hour
            const [cs, ks, ds, as, ls, ns] = await Promise.all([
              t.get(cref),
              t.get(kref),
              t.get(dref),
              t.get(aref),
              t.get(lref),
              t.get(nref),
            ]);

            if (!cs.exists()) return { err: "That code is not on the list." };
            if (ks.exists()) {
              const k = ks.data();
              return k.uid === user.uid
                ? { n: k.number, t: k.at ? k.at.toDate() : new Date() }
                : { err: "This code has already been used today." };
            }
            if (ls.exists() && ls.data().uid !== user.uid) {
              return { err: "This code is linked to a different Google account." };
            }
            if (as.exists()) return { err: "This Google account has already checked in today." };
            if (ds.exists()) return { err: "This phone has already been used to check in today." };

            const n = ns.exists() ? ns.data().count + 1 : 1;
            const ts = serverTimestamp();
            t.set(nref, { count: n });
            t.set(kref, {
              day,
              codeId,
              number: n,
              deviceId,
              uid: user.uid,
              email: user.email,
              dist: Math.round(away),
              acc: Math.round(fix.acc),
              flag: flags.join(","),
              at: ts,
            });
            t.set(dref, { day, number: n, at: ts });
            t.set(aref, { day, number: n, codeId, at: ts });
            if (!ls.exists()) t.set(lref, { uid: user.uid, at: ts });
            return { n, t: new Date() };
          }),
          20_000
        ),
      4,
      (kind) => {
        $("go").textContent =
          kind === "busy" ? "Queue is busy, retrying..." : "Weak network, retrying...";
      }
    );

    if (submitEpoch !== authEpoch) return;
    if (res.err) {
      return setBanner($("form-err"), res.err);
    }

    saveLastCode(norm.code);
    saveCachedPass({
      day,
      uid: user.uid,
      number: res.n,
      codeId,
      timeIso: res.t.toISOString(),
    });
    showPass({ number: res.n, date: res.t, codeId, email: user.email || "" }, submitEpoch);
  } catch (err) {
    if (submitEpoch !== authEpoch) return;
    if (err?.code === "permission-denied") {
      setBanner(
        $("form-err"),
        "This state code cannot be used right now. It may have already been checked in today. If it is yours, please see an Exco."
      );
    } else if (!navigator.onLine) {
      setBanner(
        $("form-err"),
        "You appear to be offline. Turn on mobile data or Wi-Fi and try again."
      );
    } else if (err?.message === "timeout") {
      setBanner(
        $("form-err"),
        "Your connection is very slow right now. Move to a spot with better network, or switch to Wi-Fi, then tap Check In again."
      );
    } else {
      setBanner($("form-err"), "Could not complete check-in. Check your connection and try again.");
    }
  } finally {
    submitting = false;
    $("go").disabled = false;
    $("go").textContent = "Check In";
  }
};

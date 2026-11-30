import {
  collection,
  getDocs,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-lite.js";
import { ADMIN_EMAIL, DEFAULT_LATE_AFTER } from "./config.js";
import { db } from "./firebase.js";
import {
  describeAuthError,
  initAuth,
  renderWebViewBanner,
  signInWithGoogle,
  signOutUser,
} from "./auth.js";
import {
  downloadCsv,
  formatTimeLagos,
  getLagosDay,
  getLagosMonth,
  isLateInLagos,
} from "./utils.js";

const $ = (id) => document.getElementById(id);

let signingIn = false;
let dailyData = [];
let namesMap = null;
let monthlyReport = null;
let dailyReqId = 0;
let monthlyReqId = 0;

$("day").value = getLagosDay();
$("month").value = getLagosMonth();
$("late-cutoff").value = DEFAULT_LATE_AFTER;
renderWebViewBanner($("webview-banner"));

function setAuthError(msg) {
  $("auth-err").textContent = msg || "";
  $("auth-err").hidden = !msg;
}

function getMemberName(codeId) {
  return (namesMap && namesMap[codeId]) || "";
}

async function ensureNamesLoaded() {
  if (namesMap) return;
  try {
    const snap = await getDocs(collection(db, "names"));
    const loaded = {};
    snap.forEach((d) => {
      loaded[d.id] = d.data()?.n || "";
    });
    namesMap = loaded;
  } catch {
    // Keep namesMap null so a subsequent retry can try again if transient
  }
}

function isRowLate(r) {
  return r.at ? isLateInLagos(r.at.toDate(), $("late-cutoff").value || DEFAULT_LATE_AFTER) : false;
}

function renderDailyTable() {
  const q = $("search").value.trim().toLowerCase();
  const filter = $("filter").value;

  let onTime = 0;
  let late = 0;
  let flagged = 0;

  const enriched = dailyData.map((r) => {
    const lateFlag = isRowLate(r);
    if (lateFlag) late++;
    else onTime++;
    if (r.flag) flagged++;
    return {
      ...r,
      code: r.codeId.replace(/_/g, "/"),
      name: getMemberName(r.codeId),
      late: lateFlag,
    };
  });

  $("stat-total").textContent = String(enriched.length);
  $("stat-ontime").textContent = String(onTime);
  $("stat-late").textContent = String(late);
  $("stat-flagged").textContent = String(flagged);

  const filtered = enriched.filter((r) => {
    if (filter === "on_time" && r.late) return false;
    if (filter === "late" && !r.late) return false;
    if (filter === "flagged" && !r.flag) return false;
    if (!q) return true;
    return (
      r.code.toLowerCase().includes(q) ||
      r.name.toLowerCase().includes(q) ||
      (r.email || "").toLowerCase().includes(q) ||
      String(r.number) === q
    );
  });

  const tbody = $("rows");
  tbody.textContent = "";

  if (filtered.length === 0) {
    const tr = tbody.insertRow();
    const td = tr.insertCell();
    td.colSpan = 8;
    td.className = "table__empty";
    td.textContent =
      dailyData.length === 0
        ? `No check-ins recorded for ${$("day").value}.`
        : "No matching check-ins.";
  } else {
    const frag = document.createDocumentFragment();
    for (const r of filtered) {
      const tr = document.createElement("tr");

      const cNum = tr.insertCell();
      cNum.className = "num";
      const strong = document.createElement("strong");
      strong.textContent = String(r.number);
      cNum.appendChild(strong);

      const cCode = tr.insertCell();
      cCode.className = "mono";
      cCode.textContent = r.code;

      tr.insertCell().textContent = r.name || "-";

      const cTime = tr.insertCell();
      cTime.className = "num";
      cTime.textContent = r.at ? formatTimeLagos(r.at.toDate(), true) : "-";

      const cStatus = tr.insertCell();
      const statusTag = document.createElement("span");
      statusTag.className = `tag ${r.late ? "tag--warn" : "tag--ok"}`;
      statusTag.textContent = r.late ? "Late" : "On time";
      cStatus.appendChild(statusTag);

      const cDist = tr.insertCell();
      cDist.className = "muted num";
      cDist.textContent =
        r.dist === undefined
          ? "-"
          : `${r.dist} m${r.acc === undefined ? "" : ` (±${r.acc} m)`}`;

      const cFlag = tr.insertCell();
      if (r.flag) {
        const fTag = document.createElement("span");
        fTag.className = "tag tag--err";
        fTag.textContent = r.flag;
        cFlag.appendChild(fTag);
      } else {
        cFlag.textContent = "-";
        cFlag.className = "muted";
      }

      const cEmail = tr.insertCell();
      cEmail.className = "muted";
      cEmail.textContent = r.email || "-";

      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  }

  $("count").textContent = `${dailyData.length} check-in${dailyData.length === 1 ? "" : "s"} on ${$("day").value}`;
  $("csv").hidden = dailyData.length === 0;
}

async function loadDaily() {
  const reqId = ++dailyReqId;
  $("count").textContent = "Loading...";
  try {
    const [snap] = await Promise.all([
      getDocs(query(collection(db, "checkins"), where("day", "==", $("day").value))),
      ensureNamesLoaded(),
    ]);
    if (reqId !== dailyReqId || !currentAdminUser) return;
    dailyData = snap.docs.map((d) => d.data()).sort((a, b) => a.number - b.number);
    renderDailyTable();
  } catch (err) {
    if (reqId !== dailyReqId || !currentAdminUser) return;
    $("count").textContent = `Could not load check-ins: ${err?.message || "check connection"}`;
  }
}

async function loadMonthly() {
  const reqId = ++monthlyReqId;
  const month = $("month").value;
  if (!/^\d{4}-\d{2}$/.test(month)) {
    $("month-status").textContent = "Select a valid month.";
    return;
  }

  $("month-status").textContent = "Generating monthly report...";
  $("month-csv").hidden = true;
  $("month-rows").textContent = "";

  try {
    const [snap] = await Promise.all([
      getDocs(
        query(
          collection(db, "checkins"),
          where("day", ">=", `${month}-01`),
          where("day", "<=", `${month}-31`)
        )
      ),
      ensureNamesLoaded(),
    ]);
    if (reqId !== monthlyReqId || !currentAdminUser) return;

    const activeDaysSet = new Set();
    const byCode = new Map();
    const cutoff = $("late-cutoff").value || DEFAULT_LATE_AFTER;

    snap.forEach((docSnap) => {
      const r = docSnap.data();
      if (!r.day || !r.codeId) return;
      activeDaysSet.add(r.day);

      let entry = byCode.get(r.codeId);
      if (!entry) {
        entry = { codeId: r.codeId, days: {}, onTime: 0, late: 0 };
        byCode.set(r.codeId, entry);
      }

      const d = r.at ? r.at.toDate() : null;
      const late = d ? isLateInLagos(d, cutoff) : false;
      if (late) entry.late++;
      else entry.onTime++;

      entry.days[r.day] = {
        number: r.number,
        status: late ? "Late" : "On Time",
        time: d ? formatTimeLagos(d) : "",
      };
    });

    const activeDays = Array.from(activeDaysSet).sort();
    const totalSessions = activeDays.length;

    const allCodeIds = new Set(byCode.keys());
    if (totalSessions > 0 && namesMap) {
      Object.keys(namesMap).forEach((id) => allCodeIds.add(id));
    }

    const rows =
      totalSessions === 0
        ? []
        : Array.from(allCodeIds)
            .map((codeId) => {
              const entry = byCode.get(codeId);
              const attended = entry ? Object.keys(entry.days).length : 0;
              const pct = Math.round((attended / totalSessions) * 100);
              return {
                codeId,
                code: codeId.replace(/_/g, "/"),
                name: getMemberName(codeId),
                attended,
                onTime: entry?.onTime || 0,
                late: entry?.late || 0,
                totalSessions,
                pct,
                days: entry?.days || {},
              };
            })
            .sort((a, b) => b.attended - a.attended || a.code.localeCompare(b.code));

    monthlyReport = { month, activeDays, totalSessions, rows };

    const tbody = $("month-rows");
    if (rows.length === 0) {
      const tr = tbody.insertRow();
      const td = tr.insertCell();
      td.colSpan = 6;
      td.className = "table__empty";
      td.textContent = `No check-ins found in ${month}.`;
    } else {
      const frag = document.createDocumentFragment();
      for (const r of rows) {
        const tr = document.createElement("tr");

        const cCode = tr.insertCell();
        cCode.className = "mono";
        cCode.textContent = r.code;

        tr.insertCell().textContent = r.name || "-";

        const cAtt = tr.insertCell();
        cAtt.className = "num";
        cAtt.textContent = `${r.attended} / ${r.totalSessions}`;

        const cOn = tr.insertCell();
        cOn.className = "num";
        cOn.textContent = String(r.onTime);

        const cLate = tr.insertCell();
        cLate.className = "num";
        cLate.textContent = String(r.late);

        const cPct = tr.insertCell();
        cPct.className = "num";
        const tag = document.createElement("span");
        tag.className = `tag ${r.pct >= 75 ? "tag--ok" : r.pct >= 50 ? "tag--warn" : "tag--muted"}`;
        tag.textContent = `${r.pct}%`;
        cPct.appendChild(tag);

        frag.appendChild(tr);
      }
      tbody.appendChild(frag);
    }

    $("month-status").textContent =
      `${totalSessions} CDS session${totalSessions === 1 ? "" : "s"} in ${month}` +
      (activeDays.length ? `: ${activeDays.join(", ")}` : "");
    $("month-csv").hidden = rows.length === 0;
  } catch (err) {
    if (reqId !== monthlyReqId || !currentAdminUser) return;
    $("month-status").textContent =
      `Could not load monthly report: ${err?.message || "check connection or Firestore rules"}`;
  }
}

function resetState() {
  dailyReqId++;
  monthlyReqId++;
  dailyData = [];
  namesMap = null;
  monthlyReport = null;
  $("rows").textContent = "";
  $("month-rows").textContent = "";
  $("count").textContent = "";
  $("month-status").textContent = "";
  $("stat-total").textContent = "0";
  $("stat-ontime").textContent = "0";
  $("stat-late").textContent = "0";
  $("stat-flagged").textContent = "0";
  $("csv").hidden = true;
  $("month-csv").hidden = true;
}

function switchTab(tab) {
  const daily = tab === "daily";
  $("tab-daily").classList.toggle("nav-tab--active", daily);
  $("tab-daily").setAttribute("aria-selected", String(daily));
  $("tab-monthly").classList.toggle("nav-tab--active", !daily);
  $("tab-monthly").setAttribute("aria-selected", String(!daily));
  $("view-daily").hidden = !daily;
  $("view-monthly").hidden = daily;
}

initAuth(
  (user) => {
    signingIn = false;
    $("gs").disabled = false;
    $("gs").textContent = "Sign in with Google";
    $("auth-loading").hidden = true;

    const isAdmin = !!user && (user.email || "").toLowerCase() === ADMIN_EMAIL.toLowerCase();

    if (!user) {
      resetState();
      $("admin-shell").hidden = true;
      $("auth-gate").hidden = false;
      $("login-card").hidden = false;
      $("denied-card").hidden = true;
      return;
    }

    if (!isAdmin) {
      resetState();
      $("admin-shell").hidden = true;
      $("auth-gate").hidden = false;
      $("login-card").hidden = true;
      $("denied-card").hidden = false;
      $("denied-msg").textContent = `${user.email} is not the authorized admin account. Sign out and use the admin Google account.`;
      return;
    }

    $("auth-gate").hidden = true;
    $("admin-shell").hidden = false;
    $("who").textContent = `Signed in as ${user.email}`;
    void loadDaily();
  },
  (errMsg) => {
    signingIn = false;
    $("auth-loading").hidden = true;
    $("login-card").hidden = false;
    setAuthError(errMsg);
  }
);

$("gs").onclick = async () => {
  if (signingIn) return;
  signingIn = true;
  setAuthError("");
  $("gs").disabled = true;
  $("gs").textContent = "Opening Google Sign-In...";
  try {
    await signInWithGoogle();
  } catch (err) {
    setAuthError(describeAuthError(err));
    signingIn = false;
    $("gs").disabled = false;
    $("gs").textContent = "Sign in with Google";
  }
};

const handleSignOut = async () => {
  resetState();
  await signOutUser();
};

$("out").onclick = handleSignOut;
$("denied-out").onclick = handleSignOut;

$("tab-daily").onclick = () => switchTab("daily");
$("tab-monthly").onclick = () => switchTab("monthly");

$("load").onclick = () => void loadDaily();
$("day").onchange = () => void loadDaily();
$("search").oninput = renderDailyTable;
$("filter").onchange = renderDailyTable;
$("late-cutoff").onchange = renderDailyTable;

$("csv").onclick = () => {
  downloadCsv(
    `checkins-${$("day").value}.csv`,
    ["Number", "Code", "Name", "Email", "Time", "Date", "Status", "Distance_m", "Accuracy_m", "Flag"],
    dailyData.map((r) => [
      r.number,
      r.codeId.replace(/_/g, "/"),
      getMemberName(r.codeId),
      r.email || "",
      r.at ? formatTimeLagos(r.at.toDate(), true) : "",
      r.day,
      isRowLate(r) ? "Late" : "On Time",
      r.dist === undefined ? "" : r.dist,
      r.acc === undefined ? "" : r.acc,
      r.flag || "",
    ])
  );
};

$("load-month").onclick = () => void loadMonthly();
$("month-csv").onclick = () => {
  if (!monthlyReport) return;
  downloadCsv(
    `nysc-clearance-${monthlyReport.month}.csv`,
    ["Code", "Name", "Attended", "Total_Sessions", "Attendance_Pct", "On_Time", "Late", ...monthlyReport.activeDays],
    monthlyReport.rows.map((r) => [
      r.code,
      r.name,
      r.attended,
      r.totalSessions,
      `${r.pct}%`,
      r.onTime,
      r.late,
      ...monthlyReport.activeDays.map((day) => {
        const d = r.days[day];
        return d ? `#${d.number} (${d.status} ${d.time})` : "Absent";
      }),
    ])
  );
};

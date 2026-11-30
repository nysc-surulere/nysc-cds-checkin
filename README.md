# NYSC Surulere CDS Check-In

Zero-build digital attendance web app for NYSC Surulere CDS, hosted directly on GitHub Pages and backed by Firebase Auth and Firestore (`nysc-cds-checkin`).

Courtesy of NYSC 2026/2027 ICT Excos · Designed by Alozor Kingsley · Sponsored by Seamflux Technologies.

---

## Project Structure

```text
.
├── index.html          # Corps member check-in & digital pass page
├── admin.html          # Exco admin dashboard (Daily attendance + Monthly clearance)
├── css/
│   ├── base.css        # Design tokens, typography, buttons, banners, footer
│   ├── checkin.css     # Mobile check-in shell, live GPS row, celebration pass styles
│   └── admin.css       # Admin topbar, tabs, KPI strip, toolbars, data tables
└── js/
    ├── config.js       # Single source of truth (Firebase config, VENUE, RADIUS_M, ADMIN_EMAIL)
    ├── firebase.js     # Firebase App, Auth persistence, REST-only Firestore Lite client
    ├── auth.js         # Google Sign-In (WebView banner, select_account, smart redirect fallback)
    ├── gps.js          # Real-time watchPosition GPS tracker, Approximate Location, spoof flags
    ├── utils.js        # Africa/Lagos helpers, code validation, retry/timeout, safe CSV
    ├── celebrate.js    # Check-in celebration effects with animation & timer cleanup
    ├── checkin.js      # Check-in controller & instant pass recovery
    └── admin.js        # Admin controller (daily search/KPIs/late cutoff + monthly clearance)
```

---

## Bugs Found & Fixed

1. **Stationary-phone 22-second GPS failure (`index.html`)**: `where()` previously only checked settle conditions inside `watchPosition` callbacks. If a phone stood still and emitted one good fix (e.g. `±12 m`) with no second callback, it waited 22s until timeout and rejected the fix as stale. Scheduled settle checks (`3.5s` and `9.5s`) now lock promptly as soon as a fresh accurate fix arrives.
2. **Sign-in failures & trapped accounts (`index.html` & `admin.html`)**:
   - Added `prompt: "select_account"` so switching Google accounts always lets users choose another Gmail instead of silently reusing the previous one.
   - Added button locking during sign-in to prevent `auth/cancelled-popup-request` errors on double-taps.
   - Added `browserLocalPersistence` and `getRedirectResult` startup handling (preventing `#signin` flash before auth resolves).
   - Added smart popup-to-redirect fallback when popups are blocked (while skipping cross-domain iOS Safari redirects where third-party storage partitioning breaks session state), plus specific per-error messages.
   - Added `GSA/` (iOS Google App) and `LinkedInApp` to the in-app WebView detector, plus a 1-tap **Open in Chrome** (`intent://`) button on Android.
3. **Glo & mobile network hangs (`index.html` & `admin.html`)**:
   - **Root cause**: The standard `firebase-firestore.js` SDK opens persistent bi-directional WebChannel streams (`Listen`/`Write` channels) even for simple one-off reads/transactions. On Glo Nigeria's CGNAT and transparent proxies, those long-lived streams silently drop or stall for 10-30s (`experimentalAutoDetectLongPolling` only falls back after a failed probe, and `admin.html` did not even have it).
   - **Fix**: Switched both `index.html` and `admin.html` to Firebase's official **REST-only Firestore Lite SDK** (`firebase-firestore-lite.js`). Because neither page uses `onSnapshot()` live listeners, every read, query, and `runTransaction` now runs over clean, stateless HTTPS REST calls (zero WebChannel probes/streams) and downloads ~80% less JavaScript on slow mobile data. *(Note: if Glo's DNS/routing itself occasionally throttles `github.io` or `gstatic.com` at the ISP level, no client JS setting can override DNS routing, though the 80% smaller Firestore payload helps pages load reliably.)*
   - Also fixed `<label for="day">` remaining visible to non-admins on `admin.html`, added case-insensitive admin email checks, and cleared stale rows/count/CSV button on sign-out.
4. **False "Private/Incognito" blocks on normal Android phones (`index.html`)**: Replaced the Chrome 147+ `(quota - usage) < 9.5 GB` heuristic that locked out normal low-storage phones with a safe `localStorage` availability check (`isStorageBlocked()`).
5. **Rush-hour transaction contention not retried (`index.html`)**: `retry()` previously skipped Firestore contention codes (`aborted`, `failed-precondition`, `resource-exhausted`). `runWithRetry()` now retries both contention (short jittered backoff) and slow-network timeouts cleanly.
6. **Wrong timezone on check-in pass (`index.html`)**: Clock-in time and date on `#screen-ok` now always format in `Africa/Lagos` instead of relying on the device's local timezone.
7. **Dangling timer & animation leaks (`index.html`)**: `withTimeout()` now clears its `setTimeout` when Firestore responds, and `celebrate.js` cancels any active `requestAnimationFrame` / timers and clears bubble/sparkle nodes when signing out or returning to `#form`.
8. **Async sign-out race & missing pass sign-out (`index.html`)**: Added an `authEpoch` guard so slow `accounts` / `names` lookups cannot overwrite the UI after signing out, and added a **Sign out** action on the `#screen-ok` pass.
9. **Overly strict state code check (`index.html`)**: Strips accidental spaces (`LA / 26A / 0123`) and accepts all valid two-digit batch years (`/^LA\/\d{2}[ABC]\/\d{4,6}$/`) instead of hardcoding `26`/`27`.
10. **CSV download bugs (`admin.html`)**: Added UTF-8 BOM (fixes character encoding in Excel), neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`), and revokes the Blob URL after download.

---

## Performance & Optimization Improvements

- **~80% smaller Firestore payload & zero WebChannel overhead**: Switching to `firebase-firestore-lite.js` removes offline IndexedDB/WebChannel machinery that wasn't used, cutting mobile load time on 3G/Glo.
- **6x faster Firestore transaction reads**: Parallelized the 6 `t.get(...)` calls inside `runTransaction` using `Promise.all(...)`, cutting lock duration and reducing rush-hour contention on `counters/{day}`.
- **Faster startup on mobile data**: Added `<link rel="preconnect">` hints for `www.gstatic.com` and `firestore.googleapis.com` and eliminated duplicated Firebase config/init code across pages.
- **Automatic GPS warm-up & offline-safe pass recovery**: Quietly warms up `LiveGpsTracker` if location permission is already granted (pausing cleanly when backgrounded), and verifies today's pass in Firestore (`accounts/{day}_{uid}`) on load while falling back to a local cache when offline.
- **Smoother celebration rendering**: Batches bubble/sparkle DOM nodes via `DocumentFragment` and waits out the initial 750ms CSS entrance delay with `setTimeout` instead of running idle `requestAnimationFrame` frames.

---

## New Additions

- **Inline live GPS status row (`index.html`)**: Shows real-time distance to venue, GPS accuracy (`±m`), and freshness with a **Refresh** button directly inside the form, plus conditional Android Chrome & iPhone Safari **Precise location** steps whenever coarse/blocked location is detected.
- **Plain-language UX copy & cleaner landing callout (`index.html`, `css/checkin.css`, `js/`)**: Rewrote sign-in, GPS status, retry, and error messages across the check-in flow in everyday non-technical wording, kept **Precise location** instructions hidden unless needed, and replaced the landing notice's thick left stripe with a clean uniform border.
- **Inline error banner & pre-filled code (`index.html`)**: Keeps users on the check-in form when fixing typos or GPS without wiping their typed state code, and pre-fills their last-used code on future CDS days.
- **Upgraded Daily Admin Dashboard (`admin.html`)**: Auto-loads today's check-ins on sign-in and date change, adds a summary strip (**Checked in**, **On time**, **Late**, **Flagged**), configurable `Late after` cutoff (default `08:30` WAT), live search, and status/flagged filter.
- **Monthly Clearance Report (`admin.html`)**: New **Monthly clearance** tab that aggregates all CDS sessions in a chosen month (`YYYY-MM`) and exports a per-member attendance summary CSV.

---

## Configuration & Local Preview

All editable settings (`VENUE`, `RADIUS_M`, `MAX_ACCURACY_M`, `ADMIN_EMAIL`, `DEFAULT_LATE_AFTER`, `TEST_MODE`, `BLOCK_PRIVATE`) live in [js/config.js](js/config.js).

To preview locally with any static HTTP server:

```bash
python3 -m http.server 8080
```

Open `http://localhost:8080/` for check-in or `http://localhost:8080/admin.html` for admin.

> **Optional tip for iOS Safari Auth**: If these static files are ever mirrored to free **Firebase Hosting (Spark tier, zero billing card required)**, `js/firebase.js` automatically switches `authDomain` to same-origin (`nysc-cds-checkin.web.app`), eliminating cross-domain Safari storage partitioning during redirect sign-in.

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-lite.js";
import {
  browserLocalPersistence,
  getAuth,
  setPersistence,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { FIREBASE_CONFIG } from "./config.js";

/**
 * Uses same-origin authDomain automatically if hosted on Firebase Hosting
 * (*.web.app / *.firebaseapp.com); falls back to project authDomain on GitHub Pages.
 */
function resolveAuthDomain() {
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host.endsWith(".web.app") || host.endsWith(".firebaseapp.com")) {
      return host;
    }
  }
  return FIREBASE_CONFIG.authDomain;
}

const resolvedAuthDomain = resolveAuthDomain();
export const isSameOriginAuth =
  typeof window !== "undefined" && window.location.hostname === resolvedAuthDomain;

const app = initializeApp({
  ...FIREBASE_CONFIG,
  authDomain: resolvedAuthDomain,
});

// Use REST-only Firestore Lite (no WebChannel persistent streams that stall on Glo CGNAT/proxies).
export const db = getFirestore(app);

export const auth = getAuth(app);

setPersistence(auth, browserLocalPersistence).catch(() => {
  // Gracefully fall back if storage is restricted.
});

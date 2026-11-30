import {
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { auth, isSameOriginAuth } from "./firebase.js";

/**
 * Detects embedded in-app WebViews (WhatsApp, Instagram, Facebook, Telegram, QR scanner apps,
 * Google App iOS WebView, Android WebView) where Google OAuth blocks sign-in.
 */
export function detectInAppBrowser(
  ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : ""
) {
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);

  const patterns = [
    [/WhatsApp/i, "WhatsApp"],
    [/Instagram/i, "Instagram"],
    [/FBAN|FBAV|FB_IAB/i, "Facebook"],
    [/Telegram/i, "Telegram"],
    [/Snapchat/i, "Snapchat"],
    [/TikTok|BytedanceWebview|musical_ly/i, "TikTok"],
    [/Twitter|LinkedInApp/i, "a social app"],
    [/Line\//i, "LINE"],
    [/MicroMessenger/i, "WeChat"],
    [/GSA\//i, "the Google app"],
  ];

  for (const [re, name] of patterns) {
    if (re.test(ua)) return { isInApp: true, appName: name, isAndroid, isIOS };
  }

  if (isAndroid && /; wv\)/i.test(ua)) {
    return { isInApp: true, appName: "an in-app browser", isAndroid, isIOS };
  }

  if (
    isIOS &&
    /AppleWebKit/i.test(ua) &&
    !/Safari\//i.test(ua) &&
    !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)
  ) {
    return { isInApp: true, appName: "an in-app browser", isAndroid, isIOS };
  }

  return { isInApp: false, appName: null, isAndroid, isIOS };
}

function buildAndroidChromeIntentUrl(url) {
  const cleaned = url.replace(/^https?:\/\//i, "");
  const scheme = url.startsWith("http://") ? "http" : "https";
  return `intent://${cleaned}#Intent;scheme=${scheme};package=com.android.chrome;end`;
}

export function renderWebViewBanner(container) {
  if (!container) return false;
  const info = detectInAppBrowser();
  if (!info.isInApp) {
    container.hidden = true;
    return false;
  }

  const currentUrl = window.location.href;
  const targetBrowser = info.isIOS ? "Safari" : "Chrome";
  const tip = info.isIOS
    ? "Tap the share or menu icon and choose Open in Safari."
    : "Tap the three-dot menu (top right) and choose Open in Chrome.";

  container.textContent = "";

  const title = document.createElement("strong");
  title.textContent = `Open in ${targetBrowser} to continue`;

  const desc = document.createElement("p");
  desc.textContent = `Google sign-in does not work inside ${info.appName || "in-app browsers"}. ${tip}`;

  const actions = document.createElement("div");
  actions.className = "inline-actions";

  if (info.isAndroid) {
    const link = document.createElement("a");
    link.className = "btn btn--sm btn--primary";
    link.href = buildAndroidChromeIntentUrl(currentUrl);
    link.textContent = "Open in Chrome";
    actions.appendChild(link);
  }

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "btn btn--sm btn--secondary";
  copyBtn.textContent = "Copy link";
  copyBtn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl);
      copyBtn.textContent = "Link copied";
      setTimeout(() => {
        copyBtn.textContent = "Copy link";
      }, 2500);
    } catch {
      window.prompt("Copy this link and open it in Chrome or Safari:", currentUrl);
    }
  };
  actions.appendChild(copyBtn);

  container.append(title, desc, actions);
  container.hidden = false;
  return true;
}

export function describeAuthError(err) {
  const code = String(err?.code || "");
  switch (code) {
    case "auth/popup-closed-by-user":
      return "You closed Google sign-in before finishing. Tap Sign in with Google and choose your account.";
    case "auth/cancelled-popup-request":
      return "Sign-in is already opening. Wait a second and tap Sign in with Google once.";
    case "auth/popup-blocked":
      return "Your browser blocked the sign-in pop-up. Allow pop-ups for this site and try again.";
    case "auth/network-request-failed":
      return "Could not reach Google. Check your mobile data or switch to Wi-Fi and try again.";
    case "auth/unauthorized-domain":
      return "Sign-in is not set up for this web address yet. Please tell an ICT Exco.";
    case "auth/web-storage-unsupported":
      return "Cookies or browser storage are turned off. Open this link in a normal Chrome or Safari tab.";
    case "auth/operation-not-supported-in-this-environment":
      return "This browser cannot open Google sign-in. Open this link in Chrome or Safari.";
    default: {
      const msg = String(err?.message || "");
      if (/disallowed_useragent/i.test(msg)) {
        return "Google does not allow sign-in inside this app. Open this page in Chrome or Safari.";
      }
      return "Could not complete Google sign-in. Open this link in Chrome or Safari and try again.";
    }
  }
}

export function initAuth(onUser, onRedirectError) {
  let active = true;
  let unsubscribe = null;

  getRedirectResult(auth)
    .catch((err) => {
      if (active && onRedirectError) onRedirectError(describeAuthError(err));
    })
    .finally(() => {
      if (!active) return;
      unsubscribe = onAuthStateChanged(auth, (u) => {
        if (active) onUser(u);
      });
    });

  return () => {
    active = false;
    if (unsubscribe) unsubscribe();
  };
}

/**
 * Tries popup sign-in with prompt=select_account so users can switch Gmail accounts cleanly.
 * Automatically falls back to signInWithRedirect on popup-blocked except on cross-domain iOS Safari
 * where third-party storage partitioning can drop redirect sessions.
 */
export async function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    const code = String(err?.code || "");
    const isIOS =
      typeof navigator !== "undefined" && /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    const canRedirectSafely = isSameOriginAuth || !isIOS;

    if (
      canRedirectSafely &&
      (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment")
    ) {
      await signInWithRedirect(auth, provider);
      return;
    }
    throw err;
  }
}

export function signOutUser() {
  return signOut(auth);
}

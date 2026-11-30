let activeRafId = 0;
let activeDelayTimer = 0;

/**
 * Cancels any running count-up animation and clears floating bubble/sparkle nodes
 * so leaving the success pass never leaks GPU animations or timers.
 */
export function stopCelebration(okSection) {
  if (activeRafId) {
    cancelAnimationFrame(activeRafId);
    activeRafId = 0;
  }
  if (activeDelayTimer) {
    clearTimeout(activeDelayTimer);
    activeDelayTimer = 0;
  }
  if (!okSection) return;
  okSection.classList.remove("play");
  const bub = okSection.querySelector("#bubbles");
  if (bub) bub.textContent = "";
  okSection.querySelectorAll(".spark").forEach((el) => el.remove());
}

/**
 * Plays the check-in celebration (bubbles, sparkle burst, count-up number, haptic buzz)
 * while respecting prefers-reduced-motion and avoiding idle rAF frames during initial delay.
 */
export function startCelebration(okSection, numEl, n) {
  stopCelebration(okSection);

  const orb = okSection.querySelector(".orb");
  const bub = okSection.querySelector("#bubbles");
  const reduce =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Trigger clean CSS replay
  void okSection.offsetWidth;

  if (!reduce && bub && orb) {
    const bubFrag = document.createDocumentFragment();
    for (let i = 0; i < 14; i++) {
      const b = document.createElement("span");
      const sz = 20 + Math.random() * 68;
      b.className = "bub";
      b.style.cssText =
        `width:${sz}px;height:${sz}px;--x:${Math.random() * 95}%;` +
        `--t:${6 + Math.random() * 6}s;--dl:${Math.random() * 5}s;` +
        `--sx:${(Math.random() - 0.5) * 80}px`;
      bubFrag.appendChild(b);
    }
    bub.appendChild(bubFrag);

    const sparkFrag = document.createDocumentFragment();
    for (let i = 0; i < 12; i++) {
      const sp = document.createElement("i");
      const angle = (i / 12) * 2 * Math.PI + Math.random() * 0.3;
      const radius = 145 + Math.random() * 85;
      sp.className = "spark";
      sp.style.setProperty("--dx", `${Math.cos(angle) * radius}px`);
      sp.style.setProperty("--dy", `${Math.sin(angle) * radius}px`);
      sparkFrag.appendChild(sp);
    }
    orb.appendChild(sparkFrag);
  }

  okSection.classList.add("play");

  if (reduce) {
    numEl.textContent = String(n);
    return;
  }

  numEl.textContent = "0";
  const dur = Math.min(1300, 420 + n * 55);

  // Wait 750ms before starting rAF so we don't burn 45 idle frames painting "0"
  activeDelayTimer = setTimeout(() => {
    activeDelayTimer = 0;
    const start = performance.now();
    const tick = (now) => {
      const p = Math.min(Math.max((now - start) / dur, 0), 1);
      numEl.textContent = String(Math.round(n * (1 - Math.pow(1 - p, 3))));
      if (p < 1) {
        activeRafId = requestAnimationFrame(tick);
      } else {
        numEl.textContent = String(n);
        activeRafId = 0;
      }
    };
    activeRafId = requestAnimationFrame(tick);
  }, 750);

  try {
    if (navigator.vibrate) navigator.vibrate(60);
  } catch {
    // Ignore unsupported vibrate
  }
}

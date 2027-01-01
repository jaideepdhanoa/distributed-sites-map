const listeners = new Set<(key: string) => void>();
let pushed: string | null = null;
let release: (() => void) | null = null;
let listening = false;
let backing = false;

function phoneScreen() {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("popstate", () => {
    if (!pushed) return;
    const key = pushed;
    pushed = null;
    backing = false;
    for (const listener of listeners) listener(key);
    const next = release;
    release = null;
    next?.();
  });
}

export function watchPhoneOverlay(listener: (key: string) => void) {
  listen();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openPhoneOverlay(key: string) {
  if (!phoneScreen()) return;
  listen();
  if (pushed === key) return;
  const current = window.history.state && typeof window.history.state === "object" ? window.history.state : {};
  window.history.pushState({ ...current, phoneOverlay: key }, "", window.location.href);
  pushed = key;
}

export function closePhoneOverlay(key: string) {
  if (pushed !== key || backing) return;
  backing = true;
  window.history.back();
}

export function afterPhoneOverlay(run: () => void) {
  if (typeof window === "undefined" || !pushed) {
    run();
    return;
  }
  release = run;
  if (!backing) {
    backing = true;
    window.history.back();
  }
}

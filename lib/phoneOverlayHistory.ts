const listeners = new Set<(key: string) => void>();
let pushed: string | null = null;
let listening = false;
let replacing = false;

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
    for (const listener of listeners) listener(key);
  });
}

function closeOverlayUi() {
  if (!pushed) return;
  const key = pushed;
  pushed = null;
  for (const listener of listeners) listener(key);
}

export function watchPhoneOverlay(listener: (key: string) => void) {
  listen();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function phoneOverlayOpen() {
  return pushed != null;
}

export function replacingPhoneOverlay() {
  return replacing;
}

export function openPhoneOverlay(key: string) {
  if (!phoneScreen()) return;
  listen();
  if (pushed === key) return;
  if (pushed) closeOverlayUi();
  const current = window.history.state && typeof window.history.state === "object" ? window.history.state : {};
  window.history.pushState({ ...current, phoneOverlay: key }, "", window.location.href);
  pushed = key;
}

export function closePhoneOverlay(key: string) {
  if (pushed !== key) return;
  window.history.back();
}

/** If a phone menu owns the current history entry, the next view replaces it. */
export function afterPhoneOverlay(run: (replace: boolean) => void) {
  if (typeof window === "undefined" || !pushed) {
    run(false);
    return;
  }
  closeOverlayUi();
  replacing = true;
  try {
    run(true);
  } finally {
    replacing = false;
  }
}

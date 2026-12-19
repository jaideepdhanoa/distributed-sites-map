export type FunnelMode = "universe" | "pipeline";

/** Pipeline is the home view. Universe is a mode you switch to. */
export const FUNNEL_DEFAULT: FunnelMode = "pipeline";

export const FUNNEL_STORAGE = "funnel-mode";

/**
 * Older builds saved a view under this version. The map clears those keys
 * on load and does not read them back.
 */
export const FUNNEL_VERSION = "2";

export const FUNNEL_VERSION_KEY = "funnel-mode-version";

export function isFunnelMode(value: string | null | undefined): value is FunnelMode {
  return value === "universe" || value === "pipeline";
}

/**
 * The URL `funnel` wins when it names a mode, including an explicit Universe link.
 * A bare visit opens Pipeline. A saved view is not restored.
 */
export function resolveFunnelMode(urlValue: string | null | undefined): FunnelMode {
  if (isFunnelMode(urlValue)) return urlValue;
  return FUNNEL_DEFAULT;
}

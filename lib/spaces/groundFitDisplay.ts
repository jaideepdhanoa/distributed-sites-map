import type { PipelineFit, ChargingFootprint } from "./pipelineFit";

type GroundFit = NonNullable<PipelineFit["groundFit"]>;

/** These are site totals from compatible alternatives, never additive counts. */
export function groundFitLabel(fit: GroundFit) {
  if (fit.status === "hold") return "Field check needed";
  if (fit.high > fit.low) return fit.low+" supported · up to "+fit.high+" conditional";
  if (fit.status === "conditional" && fit.low === 0) return "No supported count yet";
  return fit.low+" supported "+(fit.low === 1 ? "stall" : "stalls");
}

export function groundFitBasis(fit: GroundFit) {
  if (fit.checks.length) {
    const extra = fit.checks.length - 1;
    return fit.checks[0] + (extra ? " " + extra + (extra === 1 ? " more check in Spaces." : " more checks in Spaces.") : "");
  }
  return fit.status === "verified"
    ? "Geometry, access and operating use supported by the reviewed evidence."
    : "Open the area evidence to check access and operating use.";
}

/** A subset of a conditional mix has no independent price until its costs and parts are assessed. */
export function layoutGroundBasis(layout: Pick<ChargingFootprint,"groundFit"|"stalls"|"accessConflict">) {
  if (layout.accessConflict) return "hold";
  const fit = layout.groundFit;
  if (!fit) return undefined;
  if (fit.status === "hold" || layout.stalls <= 0 || layout.stalls > fit.high) return "hold";
  return fit.status === "verified" && layout.stalls === fit.low ? "supported" : "conditional";
}

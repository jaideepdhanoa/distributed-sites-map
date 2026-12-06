const { isDeepStrictEqual } = require("node:util");

/** Reconcile drawn alternatives separately from the site decision supported by current evidence. */
function mapChargingRangeMatches(assessed, fit, portfolioRow) {
  if (!assessed || !fit || !portfolioRow ||
      !isDeepStrictEqual(fit.groundFit ?? null, portfolioRow.groundFit ?? null)) return false;
  const mixes = (fit.layouts ?? []).filter(layout => layout.system);
  if (mixes.length !== assessed.combinations || mixes.some(layout =>
    !Number.isSafeInteger(layout.stalls) || layout.stalls <= 0 ||
    !layout.parts?.length || layout.parts.reduce((total, part) => total + part.stalls, 0) !== layout.stalls)) return false;
  const drawnMaximum = Math.max(0, ...mixes.map(layout => layout.stalls));
  const supported = fit.groundFit?.low ?? (fit.photoChecks?.length ? fit.count ?? 0 : mixes[0]?.stalls);
  const ceiling = fit.groundFit?.high ?? drawnMaximum;
  return assessed.drawnMaximum === drawnMaximum && assessed.stalls === supported && assessed.maximum === ceiling;
}

exports.mapChargingRangeMatches = mapChargingRangeMatches;

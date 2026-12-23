// This reader accepts only literal data in a known tracker export. No script execution.
const fail = () => { throw Error("Unsupported tracker literal. Inspect this version privately."); };

function literal(source, name) {
  const matches = [...source.matchAll(new RegExp("^[ \\t]*const\\s+" + name + "\\s*=\\s*", "gm"))];
  if (matches.length !== 1) throw Error("Missing or ambiguous " + name);
  let pos = matches[0].index + matches[0][0].length;
  function next(re) {
    re.lastIndex = pos;
    const m = re.exec(source);
    if (m) pos = re.lastIndex;
    return m?.[0];
  }
  function accept(token) {
    next(/\s*/y);
    if (source[pos] !== token) return false;
    pos++;
    return true;
  }
  function quoted() {
    const s = next(/"(?:[^"\\\r\n]|\\.)*"/y);
    if (!s) fail();
    try { return JSON.parse(s); } catch { fail(); }
  }
  function value(depth) {
    if (depth > 12) fail();
    if (accept("[")) {
      const rows = [];
      while (!accept("]")) {
        rows.push(value(depth+1));
        if (!accept(",")) { if (!accept("]")) fail(); break; }
      }
      return rows;
    }
    if (accept("{")) {
      const obj = Object.create(null);
      while (!accept("}")) {
        const k = next(/[a-zA-Z_$][\w$]*/y) ?? quoted();
        if (Object.hasOwn(obj,k) || ["__proto__","constructor","prototype"].includes(k) || !accept(":")) fail();
        obj[k] = value(depth+1);
        if (!accept(",")) { if (!accept("}")) fail(); break; }
      }
      return obj;
    }
    const scalar = next(/(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y);
    if (!scalar) return quoted();
    const v = JSON.parse(scalar);
    if (typeof v === "number" && !Number.isFinite(v)) fail();
    return v;
  }
  const parsed = value(0);
  if (!accept(";")) fail();
  return parsed;
}

export function readTemplate(source) {
  const sites = literal(source, "samples");
  const months = literal(source, "OUTLOOK_MONTHS");
  const defaults = literal(source, "NEED_DEFAULTS");
  const comments = literal(source, "OUTLOOK_COMMENTS");
  const outlook = literal(source, "OUTLOOK_SEED");
  if (!Array.isArray(months) || !months.length || new Set(months).size !== months.length ||
      months.some(m => !/^\d{4}-(0[1-9]|1[0-2])$/.test(m))) fail();
  const needs = {};
  for (const [market, measures] of Object.entries(defaults)) {
    needs[market] = {};
    for (const [measure,values] of Object.entries(measures)) {
      if (!Array.isArray(values) || values.length !== months.length) fail();
      needs[market][measure] = Object.fromEntries(months.map((m,i) => [m,values[i]]));
    }
  }
  return {sites,needs,outlook:outlook.map(row =>
    ({...row, comments:row.comments ?? comments[row.site] ?? ""})),months,comments};
}

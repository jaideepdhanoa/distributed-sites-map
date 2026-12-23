import alertDefaults from "../../config/alerts.json";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function alertEmailMap(): Record<string, string> {
  const raw = process.env.ALERT_EMAILS;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const map: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const id = key.trim().toLowerCase();
      const email = String(value || "").trim().toLowerCase();
      if (id && EMAIL.test(email)) map[id] = email;
    }
    return map;
  } catch {
    return {};
  }
}

export function configuredEmail(id: string): string {
  const table = alertDefaults.emails;
  if (!table || typeof table !== "object") return "";
  return String((table as Record<string, string>)[id] || "").trim().toLowerCase();
}

export function effectiveEmail(user: {u:string; email:string}): string | null {
  const email = alertEmailMap()[user.u] || user.email || configuredEmail(user.u);
  return EMAIL.test(email) ? email : null;
}

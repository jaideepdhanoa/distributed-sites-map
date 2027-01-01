import { sheetsAccessToken } from "@/lib/changes/sheetsAuth";
import { readSheetRanges } from "@/lib/changes/sheetTable";
import { SPREADSHEET_ID } from "@/lib/changes/mirror";

const READ_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";

type BrokerContact = { name: string; email: string; phone: string };

let cached: { at: number; rows: string[] } | null = null;

function contactNear(text: string, name: string): BrokerContact | null {
  const at = text.toLowerCase().indexOf(name.toLowerCase());
  if (at < 0) return null;
  const window = text.slice(at, at + 220);
  const email = window.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || "";
  const phone = window.match(/(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/)?.[0] || "";
  if (!email && !phone) return null;
  return { name, email, phone };
}

/** Signed-in contact from the Brokers sheet. The address stays off the public snapshot. */
export async function brokerContactFromSheet(name: string): Promise<BrokerContact | null> {
  const wanted = name.replace(/\s+/g, " ").trim();
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!wanted || !raw) return null;
  try {
    if (!cached || Date.now() - cached.at > 300_000) {
      const token = await sheetsAccessToken(raw, READ_SCOPE);
      const pages = await readSheetRanges(token, SPREADSHEET_ID, ["'Brokers'!D5:D80"], "formatted");
      cached = { at: Date.now(), rows: (pages[0] || []).map((row) => row[0] || "") };
    }
    for (const row of cached.rows) {
      const found = contactNear(row, wanted);
      if (found) return found;
    }
  } catch {
    console.error(JSON.stringify({ event: "broker_contact_fallback" }));
  }
  return null;
}

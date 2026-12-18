import type { Sql } from "@/lib/actions/db";
import { isExcludedSite } from "@/lib/alerts/excluded";
import { tagCode } from "./vocab";

/** A deliberate package filing. Legacy chips, including the column backfill, stay display-only. */
export const FINANCIAL_PACKAGE = "financial_package";

type PackageTag = { site_id: string; code: string; source_ref: string; since_iso: string };
type Filing = { version: number; status: string; since: string };

export function filedPackageStatus(row: PackageTag): string {
  if (!row.site_id.startsWith("PIPE-") || isExcludedSite(row.site_id)) return "";
  if (row.source_ref !== FINANCIAL_PACKAGE || !row.since_iso) return "";
  return tagCode("package", row.code)?.label || "";
}

/** The package tag has its own version, including when its old code is only a chip. */
export async function readPackageTags(sql: Sql, siteId?: string): Promise<Map<string, Filing>> {
  const packages = new Map<string, Filing>();
  try {
    const { rows } = await sql.query<PackageTag & { version: number | string }>(
      `SELECT site_id, code, source_ref, since_iso, version FROM site_tags
       WHERE family = 'package' AND ($1::text IS NULL OR site_id = $1)`, [siteId ?? null],
    );
    for (const row of rows) {
      if (isExcludedSite(row.site_id)) continue;
      const status = filedPackageStatus(row);
      packages.set(row.site_id, { version: Number(row.version), status, since: status ? row.since_iso : "" });
    }
  } catch (error) {
    // Pre-tag databases use the snapshot. A failed read on a current database must surface.
    if ((error as { code?: string })?.code !== "42P01") throw error;
  }
  return packages;
}

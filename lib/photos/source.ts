import { actionsEnabled, withSql } from "../actions/db";
import { readStoredPhoto } from "./store";
import { indexedPhotoId, readDrivePhoto } from "./drive";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { driveToken } from "../pnl/driveFiles";
import { currentSnapshotMeta, primeSnapshot, readGeneratedOptional } from "../snapshot/read";
import { resolvePhoto } from "./bytes";

async function readLocal(name: string): Promise<Buffer | null> {
  try {
    return await readFile(path.join(process.cwd(), "data", "generated", "photos", name));
  } catch {
    return null;
  }
}

export { indexedPhotoId } from "./drive";

async function readDrive(name: string): Promise<Buffer | null> {
  const account = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!account) return null;
  await primeSnapshot();
  const fileId = indexedPhotoId(name, readGeneratedOptional("photo-sources.json"));
  return fileId ? readDrivePhoto(fileId, await driveToken(account)) : null;
}

async function readDatabase(name: string): Promise<Buffer | null> {
  if (!actionsEnabled()) return null;
  await primeSnapshot();
  const revision = currentSnapshotMeta();
  return revision ? withSql(sql => readStoredPhoto(sql, revision.id, name)) : null;
}

export async function sourcePhoto(name: string, privateOnly = false) {
  const hosted = process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview";
  const stored = await resolvePhoto(name, [readDatabase]);
  if (stored) return { ...stored, source: "database" };
  const direct = await resolvePhoto(name, [readDrive]);
  if (direct) return { ...direct, source: "drive" };
  if (privateOnly) return null;
  const file = await resolvePhoto(name, [readLocal]);
  return file ? { ...file, source: hosted ? "deployment" : "local" } : null;
}

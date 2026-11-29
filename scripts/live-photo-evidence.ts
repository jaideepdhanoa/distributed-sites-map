import { indexedPhotoId } from "../lib/photos/drive";
import { referencedPhotoNames } from "../lib/photos/bytes";
import { signedInReleaseReader } from "./signed-in-release-reader.mjs";

export type LivePhotoEvidence = { names: string[]; sourceIds: Record<string, string> };
export type SignedInRead = (path: string, headers?: Record<string, string>) => Promise<Response>;

export function collectLivePhotoEvidence(views: unknown[]): LivePhotoEvidence {
  const names = referencedPhotoNames(views.map((view, i) => ({ name: "live-" + i + ".json", body: JSON.stringify(view) })));
  const allowed = new Set(names);
  const sourceIds: Record<string, string> = {};
  function visit(value: unknown): void {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const obj = value as Record<string, unknown>;
    if (obj.visibility === "map" && typeof obj.file_id === "string" && typeof obj.view_url === "string") {
      const name = obj.view_url.match(/^\/api\/data\/photos\/([^/?#]+)$/)?.[1];
      if (name && allowed.has(name) && indexedPhotoId(name, { [name]: obj.file_id })) sourceIds[name] = obj.file_id;
    }
    Object.values(obj).forEach(visit);
  }
  views.forEach(visit);
  return { names, sourceIds };
}

export async function readLivePhotoEvidence(read?: SignedInRead): Promise<LivePhotoEvidence> {
  const request = read ?? await signedInReleaseReader("https://distributedsites.com", {
    username: process.env.E2E_USERNAME, password: process.env.E2E_PASSWORD,
  });
  const views = [];
  for (const path of ["/api/data/sites", "/api/data/deals"]) {
    const response = await request(path);
    if (!response.ok) throw new Error("Private photo live views are unavailable.");
    views.push(await response.json());
  }
  return collectLivePhotoEvidence(views);
}

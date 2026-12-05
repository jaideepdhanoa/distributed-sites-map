import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import sharp from "sharp";
import { memorySql } from "../helpers/sql";
import { decideAcquisition, importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { normalizePropertyPhoto, photoInput, savePropertyPhoto } from "../../lib/acquisition/propertyPhotos";
import { savePropertyLink } from "../../lib/acquisition/propertyLink";
import type { PropertyLinkCatalog } from "../../lib/acquisition/propertyLinkCatalog";
import {
  listReusedPhotos, readPhotoReuseState, readReusedPhoto, resolvePhotoPlaceTarget, savePhotoReuse,
} from "../../lib/acquisition/photoReuseStore";

function status(expected: number) {
  return (e: unknown) => Boolean(e && typeof e === "object" && "status" in e && e.status === expected);
}

test("one chosen photo is visible while its release, source revision and reviewed property link are current", async t => {
  const sql = await memorySql(t);
  for (const migration of ["040_acquisition_workspace", "044_acquisition_project_review", "047_acquisition_property_links",
    "049_acquisition_photos", "052_acquisition_photo_reuse"]) {
    await sql.exec(await readFile("db/migrations/" + migration + ".sql", "utf8"));
  }

  const target = { siteId: "PIPE-PHX-9005", name: "Example property", address: "9005 Fixture Road", market: "PHX",
    version: 1, universeId: null, latitude: null, longitude: null };
  const other = { ...target, siteId: "PIPE-PHX-9006", name: "Different example property", address: "9006 Fixture Road" };
  const catalog: PropertyLinkCatalog = {
    targets: new Map([target, other].map(row => [row.siteId, { target: row, anchor: row.siteId, identityDigest: "identity-" + row.siteId }])),
    sites: [], deals: [],
  };
  const original = { sourceSystem: "sheets", sourceKey: "synthetic-row", revision: "one",
    sourceUrl: "https://example.test/synthetic-row", recordKind: "lead", visibility: "workspace",
    observedAt: "2026-01-02T12:00:00Z", sourceUpdatedAt: "2026-01-02T12:00:00Z",
    siteName: "Intake name", market: "Phoenix", address: target.address, sourceText: "Synthetic intake observation" };
  const { sites: [siteId] } = await importAcquisitionRecords(sql, "fixture", "initial", { records: [original] });
  const input = photoInput.parse({ siteId, siteVersion: 1, sourceSystem: "sheets", sourceKey: original.sourceKey, sourceRevision: original.revision,
    category: "Approach", caption: "Original intake caption", attribution: "Original intake credit", observedOn: "2026-01-01" });
  const pixels = await normalizePropertyPhoto(await sharp({ create: { width: 12, height: 9, channels: 3, background: "#576937" } }).png().toBuffer());
  const { id: photoId } = await savePropertyPhoto(sql, "fixture", "first-image", input, pixels, null);
  const { id: otherPhoto } = await savePropertyPhoto(sql, "fixture", "second-image", { ...input, caption: "Other private image" }, pixels, null);
  const before = await readPhotoReuseState(sql, siteId, photoId, catalog);
  assert.equal(before.shared, false);
  assert.equal(before.canShare, false);

  const link = { siteId, siteVersion: 1, expectedRevision: 0, action: "link" as const, distributedSiteId: target.siteId,
    distributedVersion: 1, reason: "Fixture survey confirms the same property." };
  const { placeId } = await savePropertyLink(sql, "fixture", "first-link", link, catalog);
  const list = () => listReusedPhotos(sql, target.siteId, catalog);
  const bytes = () => readReusedPhoto(sql, target.siteId, photoId, catalog);
  const place = () => resolvePhotoPlaceTarget(sql, placeId, catalog);
  const publish = { siteId, photoId, expectedRevision: 0, linkRevision: 1, action: "publish" as const,
    rightsBasis: "permitted" as const, displayCaption: "Visit entrance", displayCredit: "Approved photo credit" };
  assert.deepEqual((await list()).photos, []);
  assert.equal(await place(), null);
  await assert.rejects(bytes, status(404));
  await assert.rejects(() => savePhotoReuse(sql, "fixture", "old-link", { ...publish, linkRevision: 2 }, catalog), status(409));
  const saved = await savePhotoReuse(sql, "fixture", "publish", publish, catalog);
  assert.equal(saved.revision, 1);
  assert.equal((await savePhotoReuse(sql, "fixture", "publish", publish, catalog)).replayed, true);
  assert.equal((await readPhotoReuseState(sql, siteId, photoId, catalog)).shared, true);
  const metadata = { id: photoId, category: "Approach", caption: publish.displayCaption, attribution: publish.displayCredit, observedOn: input.observedOn, width: 12, height: 9 };
  assert.deepEqual(await list(), { photos: [metadata], next: null });
  assert.deepEqual(await bytes(), pixels.bytes);
  assert.equal(await place(), target.siteId);
  assert.equal(await resolvePhotoPlaceTarget(sql, siteId, catalog), null);
  await assert.rejects(() => readReusedPhoto(sql, target.siteId, otherPhoto, catalog), status(404));
  await assert.rejects(() => readReusedPhoto(sql, other.siteId, photoId, catalog), status(404));
  assert.deepEqual((await listReusedPhotos(sql, other.siteId, catalog)).photos, []);

  await savePhotoReuse(sql, "fixture", "withdraw", { siteId, photoId, expectedRevision: 1, linkRevision: 1, action: "withdraw" }, catalog);
  assert.deepEqual((await list()).photos, []);
  await assert.rejects(bytes, status(404));
  assert.equal(await place(), null);
  await savePhotoReuse(sql, "fixture", "publish-again", { ...publish, expectedRevision: 2 }, catalog);
  await savePropertyLink(sql, "fixture", "unlink", { ...link, action: "unlink", expectedRevision: 1 }, catalog);
  await savePropertyLink(sql, "fixture", "link-again", { ...link, expectedRevision: 2 }, catalog);
  assert.deepEqual((await list()).photos, []);
  await assert.rejects(bytes, status(404));
  assert.equal(await place(), null);
  await assert.rejects(() => savePhotoReuse(sql, "fixture", "stale-link", { ...publish, expectedRevision: 3 }, catalog), status(409));
  await savePhotoReuse(sql, "fixture", "current-link", { ...publish, expectedRevision: 3, linkRevision: 3 }, catalog);
  assert.deepEqual(await bytes(), pixels.bytes);

  await importAcquisitionRecords(sql, "fixture", "second-observation", { records: [{ ...original, revision: "two",
    sourceText: "Revised synthetic observation", observedAt: "2026-01-03T12:00:00Z", sourceUpdatedAt: "2026-01-03T12:00:00Z" }] });
  assert.deepEqual((await list()).photos, []);
  await assert.rejects(bytes, status(404));
  assert.equal(await place(), null);
  await assert.rejects(() => savePhotoReuse(sql, "fixture", "stale-source", { ...publish, expectedRevision: 4, linkRevision: 3 }, catalog), status(409));

  // The live spreadsheet can restore earlier content. An old release must stay withdrawn from the destination.
  await importAcquisitionRecords(sql, "fixture", "restore-row", { records: [{ ...original,
    observedAt: "2026-01-04T12:00:00Z", sourceUpdatedAt: "2026-01-04T12:00:00Z" }] }, "queue");
  const binding = await sql.query<{current_revision: string}>("SELECT current_revision FROM acq_sources WHERE site_id=$1", [siteId]);
  assert.equal(binding.rows[0].current_revision, "one");
  assert.deepEqual((await list()).photos, []);
  await assert.rejects(bytes, status(404));
  assert.equal(await place(), null);

  const scope = { workspaceId: "110", projectId: "220" };
  const previousScope = process.env.ACQUISITION_ASANA_PROJECT_REVIEW;
  process.env.ACQUISITION_ASANA_PROJECT_REVIEW = JSON.stringify({ ...scope, reviewers: ["project-fixture"] });
  t.after(() => {
    if (previousScope === undefined) delete process.env.ACQUISITION_ASANA_PROJECT_REVIEW;
    else process.env.ACQUISITION_ASANA_PROJECT_REVIEW = previousScope;
  });
  const projectSource = { ...original, sourceSystem: "asana", sourceKey: "330", address: other.address,
    sourceUrl: "https://app.asana.com/1/110/project/220/task/330" };
  const { sites: [projectSite] } = await importAcquisitionRecords(sql, "fixture", "project-site", { records: [projectSource] });
  const projectPhoto = await savePropertyPhoto(sql, "project-fixture", "scoped-image",
    { ...input, siteId: projectSite, sourceSystem: "asana", sourceKey: projectSource.sourceKey }, pixels, scope);
  const projectLink = await savePropertyLink(sql, "fixture", "project-link", { ...link, siteId: projectSite, distributedSiteId: other.siteId }, catalog);
  await savePhotoReuse(sql, "fixture", "share-scoped-image", { ...publish, siteId: projectSite, photoId: projectPhoto.id }, catalog);
  assert.deepEqual(await readReusedPhoto(sql, other.siteId, projectPhoto.id, catalog), pixels.bytes);
  assert.equal(await resolvePhotoPlaceTarget(sql, projectLink.placeId, catalog), other.siteId);
  // A newly private decision removes the original project grant on this referral.
  await decideAcquisition(sql, "fixture", "private-review", { siteId: projectSite, expectedVersion: 1, decision: "hold",
    reason: "Fixture decision outside the original project scope." });
  assert.deepEqual((await listReusedPhotos(sql, other.siteId, catalog)).photos, []);
  await assert.rejects(() => readReusedPhoto(sql, other.siteId, projectPhoto.id, catalog), status(404));
  assert.equal(await resolvePhotoPlaceTarget(sql, projectLink.placeId, catalog), null);
});

import alertDefaults from "../config/alerts.json";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  canSeeGmailLinks,
  commsBody,
  commsForViewer,
  commsStamp,
  compareLines,
  directionKind,
  linesForSites,
  mergeActivity,
  siteTokens,
  sortStamp,
  summaryText,
  toCommsLine,
  type CommsLine,
  type CommsRecord,
  type CommsSnapshot,
  type MergedLine,
} from "../lib/comms.ts";

import { snapshotFiles } from "./fixtures/site-fixture.mjs";

const snapshot = snapshotFiles()["generated/comms.json"] as CommsSnapshot;
const route = readFileSync("lib/api/handlers/data/comms.ts", "utf8");
const ui = readFileSync("components/timeline/Timeline.tsx", "utf8");

function row(partial: Partial<CommsRecord>): CommsRecord {
  return {
    comms_id: "CM-9000",
    site_ids: "PIPE-PHX-0001",
    thread_id: "",
    link: "",
    at: "2026-11-01",
    direction: "in",
    person: "",
    firm: "",
    channel: "Gmail",
    summary: "",
    asks_made: "",
    asks_answered: "",
    attachments: "",
    state_changes: "",
    source: "",
    message_id: "",
    subject: "",
    ...partial,
  };
}

function newestFirst(lines: MergedLine[]): boolean {
  for (let index = 1; index < lines.length; index += 1) {
    const previous = sortStamp(lines[index - 1].at);
    const next = sortStamp(lines[index].at);
    if (!previous && next) continue;
    if (previous && !next) return false;
    if (previous < next) return false;
    if (previous === next) {
      const left = lines[index - 1].commsId || lines[index - 1].eventId;
      const right = lines[index].commsId || lines[index].eventId;
      if (left < right) return false;
    }
  }
  return true;
}

test("the snapshot is keyed by site id and keeps internal rows", () => {
  const snapshot = JSON.parse(readFileSync("data/generated/comms.json", "utf8")) as CommsSnapshot;
  assert.equal(snapshot.source, "workbook");
  assert.match(snapshot.label, /Comms Log/);
  const byId = new Map(snapshot.rows.map((item) => [item.comms_id, item]));
  assert.equal(byId.size, snapshot.rows.length);
  assert.ok(snapshot.rows.length > 0);
  assert.ok([...byId.keys()].every((id) => /^CM-\d+$/.test(id)));
  const internal = snapshot.rows.find((item) => directionKind(item.direction) === "internal");
  assert.ok(internal);
  assert.equal(byId.get(internal.comms_id)?.direction, "internal");
  for (const [site, ids] of Object.entries(snapshot.sites)) {
    assert.match(site, /^(PIPE|LAND)-[A-Z]{2,4}-\d{4}$/);
    for (const id of ids) {
      const item = byId.get(id);
      assert.ok(item);
      assert.ok(siteTokens(item.site_ids).includes(site));
    }
  }
  const internalRows = snapshot.rows.filter((item) => directionKind(item.direction) === "internal");
  assert.ok(internalRows.length > 0);
  assert.equal(snapshot.rows.some((item) => item.summary.length > 300), false);
  assert.deepEqual(snapshot.unexpected_directions, []);
});

test("internal rows stay out of the default timeline", () => {
  const internal = snapshot.rows.find((item) => directionKind(item.direction) === "internal" && item.summary.trim());
  assert.ok(internal);
  const sites = siteTokens(internal.site_ids);
  assert.ok(sites.length > 0);
  const body = commsBody("reviewer", snapshot, sites);
  assert.equal("error" in body, false);
  if ("error" in body) return;
  assert.equal(JSON.stringify(body.rows).includes(internal.summary), false);
  assert.equal(body.rows.some((line) => directionKind(line.direction) === "internal"), false);
  assert.ok(body.internal.some((line) => line.commsId === internal.comms_id));
  const hidden = mergeActivity([], [...body.rows, ...body.internal], { includeInternal: false });
  assert.equal(hidden.some((line) => line.commsId === internal.comms_id), false);
  const shown = mergeActivity([], [...body.rows, ...body.internal], { includeInternal: true });
  assert.ok(shown.some((line) => line.commsId === internal.comms_id && line.direction === "internal"));
});

test("signed-out and unauthorized responses contain no comms content", () => {
  const source = snapshot.rows.find((item) => item.summary.trim() && item.firm.trim());
  assert.ok(source);
  const summary = source.summary;
  const firm = source.firm;
  for (const role of ["guest", ""]) {
    const denied = commsBody(role, snapshot, ["PIPE-MIA-0082", "PIPE-PHX-0001", "LAND-PHX-0059"]);
    const text = JSON.stringify(denied);
    assert.equal(text.includes(summary), false);
    assert.equal(text.includes(firm), false);
    assert.equal(text.includes("mail.google.com"), false);
    assert.equal(text.includes("counterparty"), false);
    assert.deepEqual(denied, { error: "You do not have permission for that." });
  }
  assert.match(route, /requireUser\(/);
  assert.match(route, /ndaQueueAllowed\(session\.actionRole\)/);
  assert.equal(route.includes("asks_made"), false);
  assert.equal(route.includes("subject"), false);
});

test("an authorized merge is newest first and includes an in or out summary", () => {
  const body = commsBody("viewer", snapshot, ["PIPE-MIA-0082"]);
  assert.equal("error" in body, false);
  if ("error" in body) return;
  const activity = [{ date: "2026-11-06", type: "stage", summary: "Stage set to Dropped", eventId: "A-000271" }];
  const merged = mergeActivity(activity, body.rows, { includeInternal: false });
  assert.equal(newestFirst(merged), true);
  assert.ok(merged.some((line) => line.kind === "comms" && (line.direction === "in" || line.direction === "out") && line.summary.trim()));
  const sameDay = merged.filter((line) => line.at.startsWith("2026-11-06"));
  const sorted = [...sameDay].sort(compareLines);
  assert.deepEqual(sameDay.map((line) => line.commsId || line.eventId), sorted.map((line) => line.commsId || line.eventId));
});

test("a comms row that cites an activity event already on the card is one line", () => {
  const source = snapshot.rows.find((item) => item.comms_id === "CM-0001");
  assert.ok(source);
  const line = toCommsLine(source);
  assert.deepEqual(line.citedEventIds, ["A-000088"]);
  const activity = [{ date: "2026-10-19", type: "doc", summary: "Document on file", eventId: "A-000088" }];
  const merged = mergeActivity(activity, [line], { includeInternal: false });
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.kind, "comms");
  assert.equal(merged[0]?.summary, source.summary);
  const sparse = toCommsLine({ ...source, summary: "", link: "", thread_id: "", message_id: "" });
  const kept = mergeActivity(activity, [sparse], { includeInternal: false });
  assert.equal(kept.length, 1);
  assert.equal(kept[0]?.kind, "activity");
  const linked = mergeActivity(
    [{ ...activity[0], sourceLink: "https://mail.google.com/mail/u/0/#inbox/abcdef0123456789" }],
    [toCommsLine({ ...source, source: "", summary: "A later note", link: "", message_id: "abcdef0123456789" })],
    { includeInternal: false },
  );
  assert.equal(linked.length, 1);
  assert.equal(linked[0]?.kind, "comms");
  assert.equal(linked[0]?.href, "https://mail.google.com/mail/u/0/#inbox/abcdef0123456789");
});

test("a blank summary still appears, without a fabricated body or a gmail link", () => {
  const seed = snapshot.rows.find((item) => item.comms_id === "CM-0016");
  assert.ok(seed);
  const line = linesForSites(snapshot, ["LAND-PHX-0049"]).find((item) => item.commsId === "CM-0016");
  assert.ok(line);
  assert.equal(line.summary, "");
  assert.equal(line.href, "");
  assert.equal(summaryText(line.summary), "No summary recorded");
  const merged = mergeActivity([], [line], { includeInternal: false });
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.summary, "");
  assert.equal(merged[0]?.href, "");
  assert.equal(seed.summary, "");
});

test("no mailbox or raw body is added beyond the summary and counterparty columns", () => {
  const line = toCommsLine(row({
    summary: "Called the listing broker.",
    person: "Example Broker",
    firm: "Example Realty",
    source: "note hidden.person@example.com Activity A-000001",
    asks_made: "send the file to other.person@example.com",
    subject: "Mailbox other.person@example.com",
    link: "https://mail.google.com/mail/u/0/#inbox/abcdef0123456789?authuser=hidden.person@example.com",
    message_id: "abcdef0123456789",
  }));
  const text = JSON.stringify(line);
  assert.equal(text.includes("hidden.person@example.com"), false);
  assert.equal(text.includes("other.person@example.com"), false);
  assert.equal(text.includes("authuser"), false);
  assert.equal(line.href, "https://mail.google.com/mail/u/0/#inbox/abcdef0123456789");
  assert.equal("source" in line, false);
  assert.equal("subject" in line, false);
  assert.equal("asks_made" in line, false);
  assert.equal("body" in line, false);
  const kept = toCommsLine(row({ summary: "Reply to broker@example.com" }));
  assert.match(kept.summary, /broker@example.com/);
  const shared = linesForSites(snapshot, ["LAND-PHX-0059"]).find((item) => item.commsId === "CM-0377");
  assert.equal(shared?.href, `https://mail.google.com/mail/u/0/#inbox/${"f".repeat(16)}`);
  assert.equal(shared?.href.includes("@"), false);
  const other = toCommsLine(row({ direction: "Broker", summary: "Unexpected direction" }));
  assert.equal(mergeActivity([], [other], { includeInternal: false }).length, 0);
  assert.equal(mergeActivity([], [other], { includeInternal: true }).length, 0);
});

test("the gmail link is only returned for the allowlisted account", () => {
  const previous = process.env.GMAIL_LINK_VIEWERS;
  delete process.env.GMAIL_LINK_VIEWERS;
  try {
    assert.equal(canSeeGmailLinks("jaideep"), true);
    assert.equal(canSeeGmailLinks("cindel"), false);
    const owner = commsForViewer("reviewer", "jaideep", snapshot, ["LAND-PHX-0059"]);
    const teammate = commsForViewer("contributor", "cindel", snapshot, ["LAND-PHX-0059"]);
    assert.equal("error" in owner, false);
    assert.equal("error" in teammate, false);
    if ("error" in owner || "error" in teammate) return;
    const linked = owner.rows.find((line) => line.commsId === "CM-0377");
    const hidden = teammate.rows.find((line) => line.commsId === "CM-0377");
    assert.ok(linked);
    assert.ok(hidden);
    assert.equal(linked.href, `https://mail.google.com/mail/u/0/#inbox/${"f".repeat(16)}`);
    assert.equal(hidden.summary, linked.summary);
    assert.equal(hidden.direction, linked.direction);
    assert.equal(hidden.firm, linked.firm);
    assert.equal("href" in hidden, false);
    assert.equal(JSON.stringify(teammate).includes("mail.google.com"), false);
    process.env.GMAIL_LINK_VIEWERS = "reviewer@example.org";
    assert.equal(canSeeGmailLinks("jaideep"), false);
    process.env.GMAIL_LINK_VIEWERS = alertDefaults.emails.jaideep;
    assert.equal(canSeeGmailLinks("jaideep"), true);
    assert.equal(commsForViewer("reviewer", "jaideep", snapshot, ["LAND-PHX-0059"]).rows.find((line) => line.commsId === "CM-0377")?.href, linked.href);
    process.env.GMAIL_LINK_VIEWERS = "cindel";
    const moved = commsForViewer("reviewer", "jaideep", snapshot, ["LAND-PHX-0059"]);
    const granted = commsForViewer("reviewer", "cindel", snapshot, ["LAND-PHX-0059"]);
    assert.equal("href" in (moved.rows.find((line) => line.commsId === "CM-0377") || {}), false);
    assert.equal(granted.rows.find((line) => line.commsId === "CM-0377")?.href, linked.href);
  } finally {
    if (previous === undefined) delete process.env.GMAIL_LINK_VIEWERS;
    else process.env.GMAIL_LINK_VIEWERS = previous;
  }
  assert.match(route, /commsForViewer\(session\.actionRole, session\.u/);
});

test("a blank parsed clock keeps the stored stamp, and an approximate flag is labeled", () => {
  const iso = "2026-11-13T19:43:00-08:00";
  const fromIso = commsStamp({ at: "", at_iso: iso, at_approximate: true });
  assert.equal(fromIso.at, "2026-11-13 19:43");
  assert.equal(fromIso.approximate, true);
  const fromText = commsStamp({ at: "", at_text: "2026-11-13 ~18:20-18:40 PT" });
  assert.equal(fromText.at, "2026-11-13");
  const line = toCommsLine(row({ at: "", at_iso: iso, at_approximate: true, direction: "out", channel: "Gmail", summary: "Noted the visit." }));
  assert.equal(line.at, "2026-11-13 19:43");
  assert.equal(line.approximate, true);
  const borrowed = mergeActivity(
    [{ date: "2026-11-11", type: "doc", summary: "Filed", eventId: "A-1", approximate: true }],
    [toCommsLine(row({ at: "", direction: "out", channel: "Gmail", summary: "Filed", source: "A-1" }))],
    { includeInternal: false },
  );
  assert.equal(borrowed[0]?.at, "2026-11-11");
  assert.equal(borrowed[0]?.approximate, true);
});

test("the activity screen keeps the heading and hides internal rows until asked", () => {
  assert.match(ui, /data-testid="activity"/);
  assert.match(ui, /<h3>Activity<\/h3>/);
  assert.match(ui, /Show internal/);
  assert.match(ui, /useState\(false\)/);
  assert.match(ui, /tl-internal/);
  assert.equal(ui.includes("377"), false);
  const lines = linesForSites(snapshot, ["PIPE-MIA-0082"]) as CommsLine[];
  assert.ok(lines.length >= 4);
});

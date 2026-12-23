import type { SessionUser } from "../session";
import { verifiedLinkedTargets } from "../acquisition/propertyLink";
import { loadPropertyLinkCatalog } from "../acquisition/propertyLinkCatalog";
import { acquisitionConnectionHeaders } from "../acquisition/serverRead";
import { canReviewAcquisition } from "../acquisition/serverMembership";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { withAcquisitionReceipt } from "../acquisition/serverStore";
import { privateSiteFields } from "./model";
import { connectionHint } from "./connectionHint";
import type { ConnectionOption, ConnectionReview } from "./connectionTypes";
import type { Fields, HistoryEntry, Kind, Role, Row, Snapshot } from "./types";
import { validateRow, validateSave } from "./validate";

export type TrackerUser = { username: string; reviewer: boolean; defaultRole: Role; trackerEditor?: true };
export function trackerUser(session: SessionUser): TrackerUser {
  if (session.trackerEditor || session.platformReview) return {username:session.u,reviewer:false,defaultRole:"editor",trackerEditor:true};
  return {username:session.u,reviewer:canReviewAcquisition(session),
    defaultRole: session.role === "admin" ? "admin" : session.actionRole === "viewer" ? "viewer" : "editor"};
}
type Access = Omit<Snapshot,"rows">;
type Change = { row: Row; before: Fields; after: Fields };
type Changes = ReturnType<typeof validateSave>;

const denied = () => new InputError("Access to the site tracker is required.", 403);
const privateFields = new Set<string>(privateSiteFields);
const linkFields = new Set(["referralId", "caseId"]);

async function access(sql: Sql, user: TrackerUser, write: boolean): Promise<Access> {
  // A single write lock orders even different users' disjoint commits. Grant
  // and mode changes also advance this revision. Reads see a pinned snapshot.
  if (write) await sql.query("SELECT id FROM acq_tracker_settings WHERE id=1 FOR UPDATE");
  const {rows} = await sql.query<{role: Role | "denied"; revision: number; readOnly: boolean}>(
    'SELECT COALESCE(g.role,$2::text) AS role,s.revision,s.read_only AS "readOnly" FROM acq_tracker_settings s ' +
    'LEFT JOIN acq_tracker_grants g ON g.username=$1 WHERE s.id=1 AND s.enabled', [user.username,user.defaultRole]);
  const grant = rows[0];
  if (!grant || grant.role === "denied" || (write && grant.role === "viewer")) throw denied();
  if (write && grant.readOnly) throw new InputError("The tracker is temporarily read-only.", 403);
  const role = user.trackerEditor && grant.role === "admin" ? "editor" : grant.role;
  return {...grant, role, canLink: role === "admin" && user.reviewer};
}

function visible(kind: Kind, field: string, auth: Access): boolean {
  if (linkFields.has(field)) return !!auth.canLink;
  if (auth.role !== "viewer") return true;
  return !(kind === "site" && privateFields.has(field)) && !(kind === "group" && field === "comments");
}
function project<T>(kind: Kind, data: Record<string,T>, auth: Access) {
  return Object.fromEntries(Object.entries(data).filter(([key]) => visible(kind,key,auth)));
}

async function readRows(sql: Sql) {
  return (await sql.query<Row>(
    `SELECT id,kind,fields,versions,updated_at AS "updatedAt" FROM acq_tracker_rows ORDER BY kind,id`)).rows;
}

async function consistentRead<T>(sql: Sql, fn: () => Promise<T>) {
  await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const result = await fn();
    await sql.exec("COMMIT");
    return result;
  } catch (e) {
    await sql.exec("ROLLBACK");
    throw e;
  }
}

export function trackerSnapshot(sql: Sql, user: TrackerUser, since?: number) {
  return consistentRead(sql, async (): Promise<Snapshot | (Access & {unchanged: true})> => {
    const auth = await access(sql,user,false);
    if (auth.revision === since) return {...auth, unchanged:true};
    const rows = (await readRows(sql)).filter(row => auth.role !== "viewer" || !row.fields.archived)
      .map(row => ({...row,fields:project(row.kind,row.fields,auth),versions:project(row.kind,row.versions,auth)}));
    return {...auth,rows};
  });
}

// Source and property reviews change independently of the tracker revision.
// Resolve from saved sites on each request, never from client-supplied addresses or ids.
export function trackerConnections(sql: Sql, user: TrackerUser, loadCatalog=loadPropertyLinkCatalog) {
  return consistentRead(sql, async (): Promise<ConnectionReview> => {
    const auth = await access(sql,user,false);
    if (!auth.canLink) throw denied();
    const {rows:sites} = await sql.query<{id:string; address:string; market:string; referralId:string|null}>(`
      SELECT id,fields->>'address' AS address,fields->>'market' AS market,fields->>'referralId' AS "referralId"
      FROM acq_tracker_rows WHERE kind='site' AND fields->>'archived' IS DISTINCT FROM 'true' ORDER BY id`);
    const referrals = sites.length ? await acquisitionConnectionHeaders(sql) : [];
    const matched = new Set<string>();
    const rows = sites.map(site=>{
      const options:ConnectionOption[] = [];
      for (const referral of referrals) {
        const linked = site.referralId===referral.id;
        const hint = referral.eligible ? connectionHint(site,referral) : null;
        if (!linked && !hint) continue;
        const {id,name,market,address,sourceStatus,sourceUpdatedAt,decision} = referral;
        if (hint) matched.add(id);
        options.push({id,name,market,address,sourceStatus,sourceUpdatedAt,decision,linked,hint,distributed:null});
      }
      options.sort((a,b)=>Number(b.linked)-Number(a.linked) || a.name.localeCompare(b.name));
      return {id:site.id,options};
    });
    // A stale saved link remains visible for review. It cannot supply a map handoff.
    const targets = await verifiedLinkedTargets(sql,[...matched],()=>loadCatalog().catch(()=>null));
    for (const row of rows) for (const option of row.options) {
      const target = option.hint && targets.get(option.id);
      if (target) option.distributed = {siteId:target.siteId,market:target.market,name:target.name};
    }
    return {revision:auth.revision,rows};
  });
}

export function trackerHistory(sql: Sql, user: TrackerUser, id: string) {
  return consistentRead(sql, async () => {
    const auth = await access(sql,user,false);
    if (auth.role === "viewer") throw denied();
    const {rows} = await sql.query<HistoryEntry & {kind:Kind}>(`
      SELECT e.revision,e.actor,e.recorded_at AS at,e.before_fields AS "before",e.after_fields AS "after",
        e.reason,r.kind FROM acq_tracker_events e JOIN acq_tracker_rows r ON r.id=e.row_id
      WHERE e.row_id=$1 ORDER BY e.revision DESC LIMIT 200`,[id]);
    const entries: HistoryEntry[] = [];
    for (const {kind,before,after,...event} of rows) {
      const allowed = project(kind,after,auth);
      if (!Object.keys(allowed).length) continue;
      entries.push({...event,reason:auth.role === "admin" ? event.reason ?? undefined : undefined,
        before:project(kind,before,auth),after:allowed});
    }
    return {entries};
  });
}

function authorize(body: Changes, auth: Access) {
  if (body.importHash && auth.role !== "admin") throw denied();
  if (auth.role !== "admin" && body.patches.filter(p => p.kind === "site").length > 1) throw denied();
  for (const patch of body.patches) {
    if (Object.hasOwn(patch.changes,"archived") && patch.changes.archived && auth.role !== "admin") throw denied();
    if (!auth.canLink && Object.keys(patch.changes).some(k => linkFields.has(k))) throw denied();
  }
}

function prepare(body: Changes, auth: Access, existing: Map<string,Row>) {
  const changes: Change[] = [];
  let creates = 0;
  for (const {id,kind,changes:patch,expected} of body.patches) {
    const prior = existing.get(id);
    if (prior && prior.kind !== kind) throw new InputError("This row ID is already in use.",409);
    if (!prior && kind !== "demand" && ++creates > 1 && !body.importHash) {
      throw new InputError("Use a reviewed import to add multiple sites or groups.",403);
    }
    if (prior?.fields.archived && (auth.role !== "admin" || patch.archived !== false)) {
      throw new InputError("Restore this row before editing.",409);
    }
    const row: Row = {id,kind,fields:{...prior?.fields},versions:{...prior?.versions},updatedAt:""};
    const before: Fields = {}, after: Fields = {};
    for (const [field,value] of Object.entries(patch)) {
      if (row.fields[field] === value) continue;
      if ((row.versions[field] ?? 0) !== (expected[field] ?? 0)) {
        throw new InputError("Another edit was saved. Review the latest values before trying again.",409);
      }
      if (Object.hasOwn(row.fields,field)) before[field] = row.fields[field];
      after[field] = value;
      row.fields[field] = value;
      row.versions[field] = auth.revision + 1;
    }
    if (!Object.keys(after).length) continue;
    validateRow(id,kind,row.fields);
    existing.set(id,row);
    changes.push({row,before,after});
  }
  // Verify the final graph so a batch may include parent and child in either order.
  for (const row of existing.values()) {
    if (row.kind !== "group" || !row.fields.siteId || row.fields.archived) continue;
    const site = existing.get(String(row.fields.siteId));
    if (site?.kind !== "site" || site.fields.archived || site.fields.market !== row.fields.market) {
      throw new InputError("Link groups to active sites in the same market. Unlink or archive groups before moving a site.",409);
    }
  }
  return changes;
}

async function verifyLinks(sql: Sql, changes: Change[]) {
  for (const {row,after} of changes) {
    if (!Object.keys(after).some(k => linkFields.has(k))) continue;
    const {referralId, caseId} = row.fields;
    if (!referralId && !caseId) continue;
    if (!referralId) throw new InputError("Choose a referral before linking a pursuit.");
    const result = await sql.query(`
      SELECT 1 FROM acq_sites s WHERE s.id=$1::uuid AND
        ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM acq_cases c WHERE c.id=$2::uuid AND c.site_id=s.id))`,
      [referralId,caseId || null]);
    if (!result.rows.length) throw new InputError("The referral or pursuit link is no longer valid.",409);
  }
}

async function commit(sql: Sql, user: TrackerUser, auth: Access, body: Changes) {
  if (body.importHash) {
    const prior = await sql.query<{revision:number}>("SELECT revision FROM acq_tracker_imports WHERE batch_hash=$1",[body.importHash]);
    if (prior.rows.length) return {revision:prior.rows[0].revision,changed:0,alreadyImported:true};
  }
  const existing = new Map((await readRows(sql)).map(row => [row.id,row]));
  const changes = prepare(body,auth,existing);
  await verifyLinks(sql,changes);
  if (!changes.length && !body.importHash) return {revision:auth.revision,changed:0};
  const revision = auth.revision+1;
  await sql.query("UPDATE acq_tracker_settings SET revision=$1 WHERE id=1",[revision]);
  if (body.importHash) {
    await sql.query("INSERT INTO acq_tracker_imports(batch_hash,revision,actor) VALUES ($1,$2,$3)",
      [body.importHash,revision,user.username]);
  }
  if (changes.length) {
    // Two bounded bulk writes avoid a round trip per field or schedule.
    await sql.query(`
      INSERT INTO acq_tracker_rows(id,kind,fields,versions)
      SELECT id,kind,fields,versions FROM jsonb_to_recordset($1::jsonb) AS x(id text,kind text,fields jsonb,versions jsonb)
      ON CONFLICT(id) DO UPDATE SET fields=excluded.fields,versions=excluded.versions,updated_at=now()`,
      [JSON.stringify(changes.map(c => c.row))]);
    await sql.query(`
      INSERT INTO acq_tracker_events(row_id,revision,actor,before_fields,after_fields,reason,batch_hash)
      SELECT id,$2,$3,old_values,new_values,$4,$5 FROM jsonb_to_recordset($1::jsonb)
        AS x(id text,old_values jsonb,new_values jsonb)`,
      [JSON.stringify(changes.map(c => ({id:c.row.id,old_values:c.before,new_values:c.after}))),
        revision,user.username,body.reason ?? null,body.importHash ?? null]);
  }
  return {revision,changed:changes.length};
}

export function saveTracker(sql: Sql, user: TrackerUser, key: string | null, raw: unknown) {
  const body = validateSave(raw);
  let auth: Access;
  return withAcquisitionReceipt(sql,user.username,"tracker-save",key,body,
    tx => commit(tx,user,auth,body),async tx => {
      auth = await access(tx,user,true);
      authorize(body,auth);
    });
}

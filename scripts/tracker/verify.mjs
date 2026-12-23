// Compare a first-load batch with the signed-in admin backup, without displaying private values.
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";

function check(entries,hash) {
  if (!Array.isArray(entries) || !entries.length ||
    createHash("sha256").update(JSON.stringify(entries)).digest("hex") !== hash ||
    new Set(entries.map(r=>r.id)).size !== entries.length) {
    throw Error("Invalid batch or backup, duplicate row, or hash changed.");
  }
}

export function verify(batch,backup) {
  if (backup.format!=="site-tracker-backup-v1") throw Error("Expected an administrator backup.");
  const saved = backup.rows.map(({id,kind,fields})=>({id,kind,changes:fields,expected:{}}));
  check(batch.patches,batch.importHash);
  check(saved,backup.importHash);
  const live = new Map(saved.map(r=>[r.id,r]));
  let missing=0,changed=0,changedFields=0,checkedFields=0;
  for (const {id,kind,changes} of batch.patches) {
    const row = live.get(id);
    if (!row) { missing++; continue; }
    live.delete(id);
    const fields = Object.keys({...changes,...row.changes});
    const different = fields.filter(k=>!Object.hasOwn(changes,k) ||
      !Object.hasOwn(row.changes,k) || changes[k]!==row.changes[k]);
    checkedFields += fields.length;
    changedFields += different.length;
    if (row.kind!==kind || different.length) changed++;
  }
  return {exact:!missing && !changed && !live.size, expectedRows:batch.patches.length,
    savedRows:saved.length,missing,extra:live.size,changed,changedFields,checkedFields};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const [batch,backup] = process.argv.slice(2).map(path=>JSON.parse(readFileSync(path,"utf8")));
    const result = verify(batch,backup);
    console.log(JSON.stringify(result));
    if (!result.exact) process.exitCode = 1;
  } catch {
    console.error("Check the reviewed batch, administrator backup and their hashes.");
    process.exitCode = 2;
  }
}

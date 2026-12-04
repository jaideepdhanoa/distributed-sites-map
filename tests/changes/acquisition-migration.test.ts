import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync } from "node:fs";
import { migrate, migrationDir } from "../../lib/actions/migrate";
import { memorySql } from "../helpers/sql";

test("an independent photo release stays pending across an explicitly scoped acquisition migration",async t=>{
  const sql=await memorySql(t);
  const photo="039_private_snapshot_photos.sql";
  const acquisition="040_acquisition_workspace.sql";
  const files=readdirSync(migrationDir()).filter(f=>f.endsWith(".sql"));
  await sql.exec("CREATE TABLE schema_migrations(id text PRIMARY KEY)");
  for(const file of files.filter(f=>f!==photo && f!==acquisition)) await sql.query("INSERT INTO schema_migrations VALUES($1)",[file]);
  await assert.rejects(migrate(sql,{onlyPending:acquisition}),/Pending migrations differ/);
  await assert.rejects(migrate(sql,{deferPhotoStorage:true}),/exact acquisition filenames/);
  await assert.rejects(migrate(sql,{onlyPending:photo,deferPhotoStorage:true}),/Only named acquisition/);
  await sql.query("DELETE FROM schema_migrations WHERE id=$1",["038_agent_feed_cutover.sql"]);
  await assert.rejects(migrate(sql,{onlyPending:acquisition,deferPhotoStorage:true}),/Pending migrations differ/);
  await sql.query("INSERT INTO schema_migrations VALUES($1)",["038_agent_feed_cutover.sql"]);
  assert.deepEqual(await migrate(sql,{onlyPending:acquisition,deferPhotoStorage:true}),[acquisition]);
  assert.deepEqual(await migrate(sql,{onlyPending:acquisition,deferPhotoStorage:true}),[]);
  const result=await sql.query("SELECT (SELECT count(*)::int FROM schema_migrations WHERE id=$1) AS photo, to_regclass('snapshot_photo_blobs') AS table",[photo]);
  assert.deepEqual(result.rows[0],{photo:0,table:null});
});

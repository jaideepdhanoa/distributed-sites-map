import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Sql } from "../../lib/actions/db";

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const marker = "acquisition-private-local-rehearsal-v1\n";
const ownedByProcess = (uid: number) => typeof process.getuid !== "function" || uid === process.getuid();

async function isPrivate(name: string, directory: boolean) {
  const attrs = await lstat(name);
  if (attrs.isSymbolicLink() || (directory ? !attrs.isDirectory() : !attrs.isFile()) ||
      !ownedByProcess(attrs.uid) || (attrs.mode & 0o077) !== 0) {
    throw new Error("The local database storage must be privately owned, without symlinks.");
  }
}

export async function validatePrivateTree(folder: string) {
  await isPrivate(folder,true);
  for (const entry of await readdir(folder,{withFileTypes:true})) {
    const name=path.join(folder,entry.name);
    if (entry.isDirectory()) await validatePrivateTree(name);
    else await isPrivate(name,false);
  }
}

export async function localStore(repo: string, suppliedRoot: string, name: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(name)) throw new Error("Use one directory name for the private database.");
  const root=path.resolve(suppliedRoot);
  if (await realpath(root) !== root || root === repo || root.startsWith(repo+path.sep)) {
    throw new Error("The private database root must be outside the repository at a real path.");
  }
  await isPrivate(root,true);
  const folder=path.join(root,name);
  let fresh=false;
  try { await mkdir(folder,{mode:0o700}); fresh=true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code!=="EEXIST") throw error; }
  await validatePrivateTree(folder);
  const stamp=path.join(folder,"STAGING_DATABASE");
  if (fresh) await writeFile(stamp,marker,{flag:"wx",mode:0o600});
  const file=await open(stamp,constants.O_RDONLY | constants.O_NOFOLLOW);
  try { if (await file.readFile("utf8")!==marker) throw new Error("Unrecognized local database."); }
  finally { await file.close(); }
  return {root,folder,data:path.join(folder,"pgdata")};
}

export async function localMigrations(sql: Sql,repo: string) {
  await sql.exec("CREATE TABLE IF NOT EXISTS acq_local_migrations (name text PRIMARY KEY, checksum text NOT NULL)");
  const migrations=path.join(repo,"db/migrations");
  const names=(await readdir(migrations)).filter(n=>/^\d{3}_acquisition_.*\.sql$/.test(n)).sort();
  for (const name of names) {
    const body=await readFile(path.join(migrations,name),"utf8"), hash=sha(body);
    const existing=(await sql.query<{checksum:string}>("SELECT checksum FROM acq_local_migrations WHERE name=$1",[name])).rows[0];
    if (existing) {
      if(existing.checksum!==hash) throw new Error("The local database has different migration contents.");
      continue;
    }
    await sql.exec("BEGIN");
    try {
      await sql.exec(body);
      await sql.query("INSERT INTO acq_local_migrations(name,checksum) VALUES ($1,$2)",[name,hash]);
      await sql.exec("COMMIT");
    } catch(error){ await sql.exec("ROLLBACK"); throw error; }
  }
}

export async function writeReport(folder: string, report: object) {
  await mkdir(path.join(folder,"reports"),{mode:0o700,recursive:true});
  const text=JSON.stringify(report,null,2)+"\n";
  const name=path.join(folder,"reports",new Date().toISOString().replace(/:/g,"-")+"-"+randomUUID()+".json");
  await writeFile(name,text,{flag:"wx",mode:0o600});
  const temp=path.join(folder,randomUUID()+".tmp");
  await writeFile(temp,text,{flag:"wx",mode:0o600});
  await rename(temp,path.join(folder,"last-rehearsal.json"));
}

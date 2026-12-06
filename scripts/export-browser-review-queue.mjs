// Writes the signed-in site inventory to a private local file. Never print addresses or viewer links.
import { link, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { signedInReleaseReader } from "./signed-in-release-reader.mjs";

export async function collectBrowserWork(read) {
  const startedAt=new Date().toISOString(), rows=[], seen=new Set(), visited=new Set();
  let cursor=null, inventoryFingerprint, totalRecords;
  const counts={ready:0,revisit:0,waiting:0,current:0,held:0};
  do {
    const params=new URLSearchParams({view:"browser-queue",scope:"all",limit:"100"});
    if(cursor) params.set("cursor",cursor);
    const response=await read("/api/data/space-options?"+params);
    if(!response.ok) throw Error("The signed-in browser queue could not be read.");
    const page=await response.json();
    if(!Array.isArray(page.rows) || page.rows.length>100 || !Number.isSafeInteger(page.totalRecords) ||
        page.totalRecords<0 || !/^[a-f0-9]{64}$/.test(page.inventoryFingerprint)) throw Error("Incomplete browser inventory response.");
    inventoryFingerprint ??= page.inventoryFingerprint;
    totalRecords ??= page.totalRecords;
    if(page.inventoryChanged || page.inventoryFingerprint!==inventoryFingerprint || page.totalRecords!==totalRecords)
      throw Error("The site inventory changed during export. Run it again to obtain one revision.");
    for(const row of page.rows) {
      if(typeof row.id!=="string" || seen.has(row.id) || !Object.hasOwn(counts,row.state) ||
        (row.state==="held" && (row.address || row.point || row.viewerUrl))) throw Error("Invalid browser work row.");
      seen.add(row.id); counts[row.state]++; rows.push(row);
    }
    cursor=page.nextCursor;
    if(cursor && (typeof cursor!=="string" || visited.has(cursor) || !page.rows.length)) throw Error("Browser queue cursor failed to advance.");
    if(cursor) visited.add(cursor);
  } while(cursor);
  if(rows.length!==totalRecords) throw Error("Some sites are missing from the export.");
  return {version:1,startedAt,exportedAt:new Date().toISOString(),inventoryFingerprint,totalRecords,counts,rows};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if(process.argv.length!==3) throw Error("Pass one destination filename for this private export.");
  const destination=resolve(process.argv[2]);
  const read=await signedInReleaseReader("https://distributedsites.com",{username:process.env.E2E_USERNAME,password:process.env.E2E_PASSWORD});
  const result=await collectBrowserWork(read);
  const temporary=destination+"."+randomUUID()+".tmp";
  await writeFile(temporary,JSON.stringify(result)+"\n",{flag:"wx",mode:0o600});
  try {await link(temporary,destination);} finally {await unlink(temporary);}
  console.info("Exported "+result.totalRecords+" canonical site records.");
}

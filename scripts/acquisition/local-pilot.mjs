import { existsSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";
import next from "next";

process.umask(0o077);
const [privateDir, portText] = process.argv.slice(2);
const port = Number(portText), host = "127.0.0.1", authority = host + ":" + port;
if(realpathSync(process.cwd())!==realpathSync(join(privateDir,"application")) ||
   readFileSync("data/.synthetic-ci","utf8").trim()!=="node-fixtures-v1") throw Error("Dedicated synthetic application copy required.");
// Use the acquisition pages and real authorization/data handlers. The local shell has system fonts
// so a disconnected browser and the private pilot compiler need no third-party assets.
writeFileSync("app/layout.tsx", `import "./globals.css";
export const metadata={title:"Moove · Acquisition pilot",robots:{index:false,follow:false}};
export default function Layout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>;}
`);
writeFileSync("app/api/[...route]/route.ts", `import * as workspace from "@/lib/api/handlers/acquisition/workspace";
import * as history from "@/lib/api/handlers/acquisition/history";
import * as report from "@/lib/api/handlers/acquisition/report";
import * as login from "@/lib/api/handlers/login";
import * as logout from "@/lib/api/handlers/logout";
import * as me from "@/lib/api/handlers/me";
import type { NextRequest } from "next/server";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export function GET(r:NextRequest){
  switch(r.nextUrl.pathname){
    case "/api/acquisition":return workspace.GET(r);
    case "/api/acquisition/detail":return workspace.detail(r);
    case "/api/acquisition/history":return history.GET(r);
    case "/api/acquisition/report":return report.GET(r);
    case "/api/me":return me.GET();
    default:return new Response(null,{status:403});}
}
export function POST(r:NextRequest){
  if(r.nextUrl.pathname==="/api/login")return login.POST(r);
  if(r.nextUrl.pathname==="/api/logout")return logout.POST();
  return new Response(null,{status:403});
}
`);
const password = /^Password (\S+)$/m.exec(readFileSync(join(privateDir,"Pilot-Login.txt"),"utf8"))?.[1];
if (!password) throw Error("Missing private local viewer credentials.");
// This private application copy reuses the production acquisition queries and serves them
// through one in-process read-only database instance. No PostgreSQL listener is opened.
const db = new PGlite(join(privateDir,"pgdata"));
await db.waitReady;
await db.exec("SET default_transaction_read_only=on");
const readonly=await db.query("SHOW default_transaction_read_only");
if(readonly.rows[0].default_transaction_read_only!=="on")throw Error("Expected a read-only SQL session.");
globalThis[Symbol.for("moove.localPilot.readDB")] = db;
writeFileSync("lib/actions/db.ts", `import type {QueryResultRow} from "pg";
export type Sql={afterCommit?:(effect:()=>Promise<void>)=>void;query<T extends QueryResultRow=QueryResultRow>(text:string,params?:unknown[]):Promise<{rows:T[]}>;exec(text:string):Promise<void>};
type Reader={query(text:string,params?:unknown[]):Promise<{rows:QueryResultRow[]}>};
export const databaseUrl=()=>null;
export const actionsEnabled=()=>true;
export function getPool():never{throw Error("Dedicated read-only pilot");}
export async function closePool(){}
export async function withConnectionString():Promise<never>{throw Error("Dedicated read-only pilot");}
export async function withSql<T>(fn:(sql:Sql)=>Promise<T>):Promise<T>{
 const db=(globalThis as unknown as Record<symbol,Reader>)[Symbol.for("moove.localPilot.readDB")];
 if(!db)throw Error("Read-only database unavailable in this process.");
 const sql:Sql={query:async<T extends QueryResultRow>(text:string,params:unknown[]=[])=>{
   if(!/^\\s*(SELECT|WITH)\\b/i.test(text))throw Error("Read queries only.");
   return await db.query(text,params) as {rows:T[]};
 },exec:async()=>{throw Error("Read queries only.");}};
 return fn(sql);
}
`);
Object.assign(process.env, {
  AUTH_SECRET:randomBytes(48).toString("hex"), AUTH_USERS: JSON.stringify([{u:"pilot-reader",h:bcrypt.hashSync(password,10),role:"user",actionRole:"viewer",acquisitionOnly:true}]),
  ACQUISITION_VIEWERS:"pilot-reader",ACQUISITION_PRIVATE_VIEWERS:"pilot-reader",
});
let server;
let stopping=false;
const app = next({dev:true,webpack:true,dir:process.cwd(),hostname:host,port});
const timer=setInterval(()=>{if(existsSync(join(privateDir,"stop-request")))void stop();},1000);
await app.prepare();
const handle = app.getRequestHandler();
const reads = new Set(["/acquisition","/login","/api/me","/api/acquisition","/api/acquisition/detail","/api/acquisition/history",
  "/api/acquisition/report","/favicon.ico","/icon.svg","/icon-192.png","/icon-512.png","/apple-icon.png","/manifest.webmanifest"]);
server = createServer((req,res)=>{
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'self'");
  const deny = (code) => {res.writeHead(code, {"Cache-Control":"no-store"});res.end();};
  if(req.headers.host !== authority || !req.url?.startsWith("/") || req.url.startsWith("//")) return deny(403);
  const address = new URL(req.url,"http://"+authority);
  if(address.origin !== "http://"+authority || (req.headers.origin && req.headers.origin !== address.origin)) return deny(403);
  if(req.headers["sec-fetch-site"]==="cross-site" && (req.method==="POST" || address.pathname.startsWith("/api/"))) return deny(403);
  if(address.pathname==="/" && req.method==="GET"){res.writeHead(302,{location:"/acquisition"});res.end();return;}
  const allowedRead=(req.method==="GET" || req.method==="HEAD") && (reads.has(address.pathname) || address.pathname.startsWith("/_next/static/"));
  const authPost=req.method==="POST" && ["/api/login","/api/logout"].includes(address.pathname);
  if(!allowedRead && !authPost) return deny(403);
  // The request came directly from the loopback listener. Ignore claimed proxy or rewrite metadata.
  for(const key of Object.keys(req.headers)) if(key.startsWith("x-forwarded-") || key.startsWith("x-middleware-") || key.startsWith("x-invoke-") || key.startsWith("x-nextjs-") || key==="forwarded") delete req.headers[key];
  handle(req,res).catch(()=>{ if(!res.headersSent)res.writeHead(503);res.end();});
});
await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(port,host,resolve);});
console.log("Read-only acquisition pilot listening on loopback.");
async function stop(){
  if(stopping)return;
  stopping=true;
  clearInterval(timer);server?.close();server?.closeAllConnections();
  await app.close();await db.close();process.exit(0);
}
process.on("SIGINT",stop);process.on("SIGTERM",stop);

import { spawn, type ChildProcess } from "node:child_process";
import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const port = Number(process.env.E2E_SERVER_PORT || 3456);
const databasePort = Number(process.env.E2E_DATABASE_PORT || 55433);
const password = process.env.E2E_PASSWORD || "e2e-pass-actions";
const hash = bcrypt.hashSync(password, 8);
const users = [
  { u: "sharedreviewer", h: hash, role: "user", actionRole: "reviewer", name: "Shared property reviewer" },
  { u: "acqreviewer", h: hash, role: "user", actionRole: "reviewer", name: "Acquisition reviewer" },
  { u: "projectreviewer", h: hash, role: "user", actionRole: "contributor", name: "Project reviewer" },
  { u: "acqsourceviewer", h: hash, role: "user", actionRole: "viewer", name: "Private source reader" },
  { u: "acqreader", h: hash, role: "acquisition", actionRole: "viewer", name: "Acquisition reader" },
  { u: "viewer", h: hash, role: "user", actionRole: "viewer", name: "Viewer" },
  { u: "contributor", h: hash, role: "user", actionRole: "contributor", name: "Contributor" },
  { u: "reviewer", h: hash, role: "admin", actionRole: "reviewer", name: "Reviewer" },
];

async function main() {
  const hostedService = process.env.E2E_POSTGRES_SERVICE === "1";
  if (hostedService && (process.env.GITHUB_ACTIONS !== "true" || databasePort !== 55433)) {
    throw new Error("The Actions PostgreSQL service is restricted to the job's loopback port 55433.");
  }
  // A real PostgreSQL service gives concurrent browser requests separate SQL sessions in CI.
  // Local Playwright runs continue to own and clean up their disposable in-memory database.
  const database = hostedService ? null : new PGLiteSocketServer({
    db: new PGlite(), host: "127.0.0.1", port: databasePort, maxConnections: 10,
  });
  await database?.start();

  const child: ChildProcess = spawn("npx", ["next", "dev", ...(process.env.E2E_WEBPACK === "1" ? ["--webpack"] : []), "-H", "127.0.0.1", "-p", String(port)], {
    stdio: "inherit",
    env: {
      ...process.env,
      AUTH_SECRET: "e2e-auth-secret-not-for-production",
      CRON_SECRET: "e2e-snapshot-secret-not-for-production",
      AUTH_USERS: JSON.stringify(users),
      ACQUISITION_REVIEWERS: "acqreviewer,sharedreviewer",
      ACQUISITION_PRIVATE_VIEWERS: "acqreviewer,sharedreviewer,acqsourceviewer",
      NEXT_PUBLIC_DISTRIBUTED_OPERATING_REVIEW: "1",
      ACQUISITION_ASANA_PROJECT_REVIEW: JSON.stringify({workspaceId:"10001",projectId:"20002",reviewers:["projectreviewer"]}),
      ACQUISITION_IMPORT_TOKEN: "e2e-acquisition-import",
      ACQUISITION_GMAIL_TOKEN_SHA256: createHash("sha256").update("e2e-survey-relay").digest("hex"),
      ACQUISITION_INTAKE_SCOPE: JSON.stringify({sheets:[],asanaWorkspace:"10001",asanaProject:"20002",mailbox:"survey@example.test"}),
      DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:" + databasePort + "/postgres",
      DATABASE_SSL: "disable",
      ACTION_ROLE_MAP: JSON.stringify({ admin: "reviewer", user: "contributor" }),
      RESEND_API_KEY: "",
      RESEND_EMAIL_DOMAIN: "",
      SMTP_USER: "",
      SMTP_PASS: "",
      ALERT_FROM: "",
      ALERT_BATCH_MS: "0",
      ALERT_EMAILS: JSON.stringify({ reviewer: "reviewer@example.com" }),
    },
  });

  async function shutdown() {
    child.kill("SIGTERM");
    await database?.stop();
  }

  process.on("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.on("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  child.on("exit", () => {
    void Promise.resolve(database?.stop()).finally(() => process.exit(0));
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "e2e server failed");
  process.exit(1);
});

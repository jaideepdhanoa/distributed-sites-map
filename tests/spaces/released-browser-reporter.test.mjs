import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { publicBrowserStatus } from "../../scripts/released-browser-reporter.mjs";

const require = createRequire(import.meta.url);
const wrapper = fileURLToPath(new URL("../../scripts/private_sync_step.sh", import.meta.url));
const reporter = fileURLToPath(new URL("../../scripts/released-browser-reporter.mjs", import.meta.url));

test("the public release diagnostic rejects an entire receipt containing any unknown value", () => {
  const good = ["visit-records","mobile","assertion","failed"];
  const fallback = ["run browser startup unavailable"];
  assert.deepEqual(publicBrowserStatus(JSON.stringify([good,good])),[good.join(" ")]);
  for (const i of good.keys()) {
    const bad = [...good];
    bad[i] = "unexpected value";
    assert.deepEqual(publicBrowserStatus(JSON.stringify([good,bad])),fallback);
  }
  for (const raw of [undefined,"", "{}", "[]", "invalid", JSON.stringify([[...good,"extra"]])]) {
    assert.deepEqual(publicBrowserStatus(raw),fallback);
  }
});

test("the wrapped Playwright run keeps test output private and preserves failed and passed exits", () => {
  const directory = mkdtempSync(join(tmpdir(),"released-browser-test-"));
  const receipt = join(directory,"status.json");
  const env = {PATH:process.env.PATH, RELEASE_BROWSER_STATUS_FILE:receipt};
  try {
    const config = join(directory,"playwright.config.cjs");
    writeFileSync(config, `module.exports = ${JSON.stringify({testDir:directory,workers:1,retries:0,
      projects:[{name:"desktop"}],reporter:[[reporter]],outputDir:join(directory,"results")})};`);
    const spec = join(directory,"synthetic.spec.cjs");
    const preamble = `const {test,expect} = require(${JSON.stringify(require.resolve("@playwright/test"))});\n`;
    const visit = "released visit shortlist matches native ranked recommendations and authenticated visit records";
    const cost = "released small-layout outliers reconcile to their annual costs and completed charges";
    const cases = [
      {title:visit, step:"private example", expected:"visit-records desktop assertion failed"},
      {title:cost, step:"Reconcile small-layout source cost", expected:"charging-outliers desktop source-cost failed"},
      {title:cost, step:"Reconcile small-layout annual ledger", expected:"charging-outliers desktop annual-ledger failed"},
      {title:cost, step:"Reconcile small-layout headline", expected:"charging-outliers desktop layout-headline failed"},
      {title:cost, step:"private example", expected:"charging-outliers desktop assertion failed"},
      {title:visit, step:"private example", expected:"run browser completion passed"},
    ];
    for (const {title,step,expected} of cases) {
      const fail=expected.endsWith(" failed");
      writeFileSync(spec, preamble+`test(${JSON.stringify(title)}, async () => {
        console.log("unapproved output");
        await test.step(${JSON.stringify(step)}, () => {
          expect("private example").toBe(${JSON.stringify(fail ? "different example" : "private example")});
        });
      });`);
      const run = spawnSync("bash",[wrapper,process.execPath,require.resolve("@playwright/test/cli"),
        "test","--config",config], {cwd:directory,env,encoding:"utf8"});
      assert.equal(run.status,fail ? 1 : 0);
      assert.equal(run.stdout + run.stderr,"");
      const printed = spawnSync(process.execPath,[reporter],{env,encoding:"utf8"});
      assert.equal(printed.status,fail ? 1 : 0);
      assert.equal(printed.stderr,"");
      assert.equal(printed.stdout,expected+"\n");
      assert.doesNotMatch(readFileSync(receipt,"utf8"),/private example|unapproved output|different example/);
    }
  } finally { rmSync(directory,{recursive:true,force:true}); }
});

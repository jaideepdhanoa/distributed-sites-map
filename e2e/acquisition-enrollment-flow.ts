import { test, expect } from "@playwright/test";

const path = "/acquisition/document-enrollment";
const api = "**/api/acquisition/depot-document-enrollment";
const manifest = { version: 2, worksheets: ["synthetic private worksheet"], references: ["synthetic private reference"] };
const release = "a".repeat(40);
const digest = "b".repeat(64);
const counts = { worksheets: 1, ordinaryLinks: 2, nativeLinks: 3 };

for (const width of [1360, 390]) {
  test("custodian previews and applies the selected enrollment and checks the receipt at " + width + "px", async ({page}) => {
    await page.setViewportSize({width, height: 830});
    const login = await page.request.post("/api/login", {data: { username: "acqreviewer", password: process.env.E2E_PASSWORD || "e2e-pass-actions" }});
    expect(login.status()).toBe(200);
    let status: "ready" | "previewed" | "completed" = "ready";
    const calls: string[] = [];
    await page.route(api, route => {
      const req = route.request();
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        expect(body).toEqual({...manifest, release, action: body.action});
        if (body.action === "apply") expect(status).toBe("previewed");
        status = body.action === "preview" ? "previewed" : "completed";
        calls.push(body.action);
      } else calls.push("get");
      return route.fulfill({json: {status, release, digest, counts,
        ...(status === "completed" ? {
          receipt: { actor: "example custodian", when: "2030-01-01T12:30:00Z", appliedRelease: release },
          batch: {current:4,held:1,superseded:1,statuses:{queued:3,needs_review:1}},
          workspace: {status:"ready", counts:{eligibleReferrals:10,referralsWithReferences:7,referralsWithMatchedPages:4}}
        } : {})}});
    });
    await page.goto(path);
    const uploader = page.getByLabel("Approved manifest file");
    const preview = page.getByRole("button", {name: "Preview manifest"});
    const apply = page.getByRole("button", {name: "Apply approved manifest"});
    await expect(preview).toBeDisabled();
    const file = {name:"example.json", mimeType:"application/json", buffer:Buffer.from(JSON.stringify(manifest))};
    await uploader.setInputFiles(file);
    await expect(preview).toBeEnabled();
    // Development Strict Mode may repeat the initial status read.
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(action => action === "get")).toBe(true);
    const beforePreview = calls.length;
    await preview.click();
    await expect(apply).toBeEnabled();
    await uploader.setInputFiles({ ...file, name: "replacement.json" });
    await expect(apply).toHaveCount(0);
    await preview.click();
    await apply.click();
    await expect(page.getByRole("heading", {name:"Enrollment confirmed"})).toBeVisible();
    await expect(page.getByText("example custodian", {exact:false})).toBeVisible();
    await expect(page.getByText("synthetic private reference")).toHaveCount(0);
    await expect(uploader).toHaveCount(0);
    await expect(page.getByText("4 current · 1 held · 1 superseded")).toBeVisible();
    await expect(page.getByText(/Of 10 eligible referrals, 7 have document references and 4 have matched pages/)).toBeVisible();
    expect(calls.slice(beforePreview)).toEqual(["preview","preview","apply","get"]);
  });
}

test("project reviewers and source readers cannot reach the enrollment form", async ({page}) => {
  let called = false;
  await page.route(api, route => { called = true; return route.fulfill({status: 403}); });
  for (const username of ["projectreviewer", "acqsourceviewer"]) {
    const login = await page.request.post("/api/login", {data: {username, password:process.env.E2E_PASSWORD || "e2e-pass-actions"}});
    expect(login.status()).toBe(200);
    await page.goto(path);
    await expect(page.getByRole("heading", {name:"Document enrollment"})).toHaveCount(0);
    await expect(page.getByLabel("Approved manifest file")).toHaveCount(0);
    expect(called).toBe(false);
  }
});

test("the enrollment API requires a custodian session and a production release", async ({request}) => {
  const endpoint = "/api/acquisition/depot-document-enrollment";
  async function checkGate(expected: number, reason: RegExp, headers?: Record<string,string>) {
    for (const method of ["GET", "POST"]) {
      const result = await request.fetch(endpoint, {method, headers});
      expect(result.status()).toBe(expected);
      const body = await result.json();
      expect(Object.keys(body)).toEqual(["error"]);
      expect(body.error).toMatch(reason);
    }
  }

  await checkGate(401, /unauthorized/i);
  await checkGate(401, /unauthorized/i, {Authorization: "Bearer e2e-acquisition-import"});
  for (const username of ["projectreviewer", "acqsourceviewer", "acqreviewer"]) {
    const signIn = await request.post("/api/login", {data: {username, password:process.env.E2E_PASSWORD || "e2e-pass-actions"}});
    expect(signIn.status()).toBe(200);
    await checkGate(403, username === "acqreviewer" ? /production release/i : /source custodian/i);
  }
});

for (const width of [1360,390]) {
  test("open offer source review preserves market, stage and source access at "+width+"px",async({page})=>{
    const market="Example source review "+width;
    const name="Example open facility "+width;
    await page.setViewportSize({width,height:820});
    const created=await page.request.post("/api/acquisition/import",{headers:{"Authorization":"Bearer e2e-acquisition-import",
      "Idempotency-Key":"example-source-review-"+width},data:{records:[{
        sourceSystem:"sheets",sourceKey:"example-source-review-"+width,sourceUrl:"https://example.org/source",
        revision:"r1",recordKind:"lead",visibility:"restricted",siteName:name,market,observedAt:"2030-01-02T00:00:00Z",
        facts:{Status:"LOI Pursuit","Flyer / Links":"Example facility floor plan"}
      }]}});
    expect(created.status()).toBe(200);
    const login=async(username:string)=>expect((await page.request.post("/api/login",{data:{username,password:process.env.E2E_PASSWORD||"e2e-pass-actions"}})).status()).toBe(200);
    await login("acqsourceviewer");
    await page.goto("/acquisition?view=list&market="+encodeURIComponent(market));
    await page.getByRole("link",{name:"Flyer review",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Flyer review"})).toBeVisible();
    await expect(page.getByLabel("Market",{exact:true})).toHaveValue(market);
    const item=page.getByRole("listitem").filter({has:page.getByRole("link",{name,exact:true})});
    await expect(item.getByText(/LOI Pursuit/)).toBeVisible();
    await expect(page.getByText(/1 additional offer in LOI or lease pursuit/)).toBeVisible();
    await expect(item.getByText("Referral owner · Unassigned")).toBeVisible();
    await expect(item.getByText("Review date · Unset")).toBeVisible();
    await expect(item.getByRole("link",{name:"Open first review"})).toHaveAttribute("href",/section=review/);
    await expect(item.getByRole("link",{name:"Open source referral"})).toHaveAttribute("href","https://example.org/source");
    await page.getByLabel("Source status").selectOption("missing");
    await page.getByRole("button",{name:"Apply filters"}).click();
    await expect(page.getByText("No matching source items.")).toBeVisible();
    await page.goto("/acquisition?view=source-review&cohort=enrolled");
    await expect(page.getByRole("heading",{name:"Flyer review"})).toHaveCount(0);
    await login("acqreader");
    await page.goto("/acquisition?view=source-review");
    await expect(page.getByRole("heading",{name:"Flyer review"})).toHaveCount(0);
    await expect(page.getByText(name)).toHaveCount(0);
  });
}

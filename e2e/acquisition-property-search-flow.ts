import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("a summary reader searches both workflows and opens the approved referral",async({page})=>{
  const fingerprint=randomUUID().slice(0,8);
  const name="Source property "+fingerprint;
  const imported=await page.request.post("/api/acquisition/import",{headers:{Authorization:"Bearer e2e-acquisition-import","Idempotency-Key":randomUUID()},
    data:{records:[{sourceSystem:"sheets",sourceKey:"search:"+fingerprint,revision:"a",sourceUrl:"https://example.test/approved",
      siteName:name,recordKind:"lead",market:"Synthetic",sourceText:"Synthetic private details",visibility:"workspace",observedAt:"2026-01-10T10:00:00Z"}]}});
  expect(imported.ok()).toBeTruthy();
  const {sites:[id]}=await imported.json();
  const signIn=await page.request.post("/api/login",{data:{username:"acqreader",password:process.env.E2E_PASSWORD || "e2e-pass-actions"}});
  expect(signIn.ok()).toBeTruthy();
  await page.goto("/acquisition");
  await page.getByRole("button",{name:"Search properties"}).click();
  const dialog=page.getByRole("dialog",{name:"Search everything"});
  const distributed = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === "/api/search" && url.searchParams.get("q") === fingerprint && url.searchParams.get("scope") === "property";
  });
  await dialog.getByRole("textbox").fill(fingerprint);
  expect((await distributed).status()).toBe(200);
  await dialog.getByRole("button",{name:new RegExp(name)}).click();
  await expect(page.getByRole("heading",{name,exact:true})).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/properties/"+id);
  await expect(page.getByText("Synthetic private details", {exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Property evidence",exact:true})).toHaveCount(0);
});

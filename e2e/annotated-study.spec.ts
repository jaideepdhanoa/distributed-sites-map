import {expect,test} from "@playwright/test";

test("inspect an approach and switch layouts without mixing paths",async({page},info)=>{
  const id="PIPE-PHX-9999";
  const frame={id:"abcd1234567890ef",source:"Illustrative parcel plan",kind:"site-plan",date:"",width:100,height:100,metersPerPixel:.3048};
  const lot={kind:"parking",label:"North court",points:[[4,4],[76,4],[76,49],[4,49]],edited:false};
  const site={id,name:"Example parcel",market:"PHX",cohort:"active",revision:"abcdef123456",frame,center:null,zones:[lot]};
  const row={area:lot.label,edge:0,angle:90,count:6};
  const one={name:"North row",condition:"Check the approach and peak use.",rows:[row]};
  const two={...one,name:"Short row",rows:[{...row,count:4}]};
  const source='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="silver"/></svg>';
  const route={status:"partial",note:"Entry only",approach:[[92,36],[70,36],[28,36]],
    checks:[{p:[82,36],title:"East gate",text:"Verify the return."}],labels:[{p:[71,60],text:"Queue"}]};
  const cases=[one,two].map((drawing,i)=>({id:"option"+i,title:drawing.name,test:drawing.condition,
    drawing,route:i?undefined:route,links:{},rights:0,supported:null,checks:[]}));
  const visitAnalysis={cases,native:[lot],frameId:frame.id,revision:site.revision,views:[],unlinked:[],warnings:[],canPrice:false};
  await page.route("**/api/data/space-options?view=map",r=>r.fulfill({json:{sites:[site],reviewsAvailable:true}}));
  await page.route("**/api/data/space-options?site=*",r=>r.fulfill({json:{assessment:{row:{...site,status:"reviewed",image:{...frame,src:source},parcelCases:[one]}},visitAnalysis}}));
  await page.goto("/?spaces=1&spaceSite="+id);
  const review=page.getByTestId("map-spaces-workspace").getByTestId("area-review");
  await review.getByRole("button",{name:"Full annotated view"}).click();
  const modal=page.getByRole("dialog",{name:"Annotated site study"});
  await expect(modal).toBeVisible();
  await expect(modal.getByText("Partial route",{exact:true})).toBeVisible();
  const art=modal.locator("svg[role=group]");
  await expect(art.locator("polyline")).toHaveCount(2);
  await modal.getByRole("button",{name:/A · East gate/}).click();
  await modal.getByRole("button",{name:"Whole site"}).click();
  expect(await modal.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(2);
  await modal.screenshot({path:"review-shots/"+info.project.name+"-annotated-study.png",animations:"disabled"});
  await modal.getByRole("button",{name:"Current use"}).click();
  await expect(art.locator("polyline")).toHaveCount(0);
  await modal.getByRole("button",{name:/4 · Short row/}).click();
  await expect(modal.getByText("Path needed",{exact:true})).toBeVisible();
  await expect(art.locator("polyline")).toHaveCount(0);
  await modal.getByRole("button",{name:"Close",exact:true}).click();
  await expect(review).toContainText("4 drawn");
  await expect(review).toContainText("Operating count unknown");
});

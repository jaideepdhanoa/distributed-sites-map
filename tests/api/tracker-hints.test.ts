import assert from "node:assert/strict";
import {test} from "node:test";
import {connectionHint} from "../../lib/tracker/connectionHint";

const hint=(a:string,b:string,market="PHX")=>connectionHint({address:a,market:"Phoenix"},{address:b,name:"Sample",market});

test("tracker comparison finds address variants and marks weak evidence",()=>{
  assert.match(hint("Depot, 765 South 19th Street","765 S 19 St, Example")!,/numbered street/);
  assert.match(hint("54 James Ave","54-68 James Avenue")!,/range/);
  assert.match(hint("80 W Test Lane","80 Test Ln")!,/direction/);
  assert.match(hint("50 Mock Drive","50 Mock St")!,/type/);
  assert.match(hint("124 W Sample Rd, Building B","124 West Sample Road")!,/building/);
  assert.match(hint("Testville expansion (Suite 235)","12 Testville Road, Unit 235")!,/name only/);
  assert.match(hint("New: West Example Road & Sample Blvd","65 W Example Rd")!,/name only/);
});

test("tracker suggestions reject incompatible addresses, scopes and unit substitutions",()=>{
  const addr="765 S Sample Street";
  for(const bad of ["765 N Sample St","675 S Sample St","765 S Example St","89-200 S Sample St","767 Sample St"])assert.equal(hint(addr,bad),null);
  assert.equal(hint(addr,addr,"Las Vegas"),null);
  assert.equal(hint("Test Road & Sample Blvd, Fictional","45 Fictional Road"),null);
  assert.equal(hint("Placeholder TBD","123 Placeholder Road"),null);
  assert.equal(hint("Testville (Suite 102)","100 Testville Rd, Unit 103"),null);
  assert.equal(hint("100 Testville Rd Bldg B","100 Testville Rd Building C"),null);
  assert.equal(hint("35 SE 50th Ter","35 SW 50th Ter"),null);
  assert.equal(hint("20 E Commerce Way","20 E 151st St"),null);
});

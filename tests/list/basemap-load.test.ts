import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { watchFirstBasemapTile } from "../../lib/basemapLoad";

function monitor(events: EventEmitter, visible: () => boolean, failed: () => void) {
  return watchFirstBasemapTile(events as unknown as Parameters<typeof watchFirstBasemapTile>[0], {version:8, sources:{base:{type:"raster",tiles:["tiles"]}}, layers:[]}, visible, failed);
}
test("a real base tile clears the initial watchdog, while unrelated map data does not", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const map = new EventEmitter();
  let failures = 0;
  monitor(map, () => true, () => failures++);
  map.emit("sourcedata", {sourceId:"sites",tile:{state:"loaded"}});
  t.mock.timers.tick(14999);
  map.emit("sourcedata", {sourceId:"base",tile:{state:"loaded"}});
  t.mock.timers.tick(50000);
  assert.equal(failures,0);
  assert.equal(map.listenerCount("sourcedata"),0);
});
test("failed or stalled basemap tiles show the fallback once the map is visible", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const map = new EventEmitter();
  let visible = false, failures = 0;
  monitor(map, () => visible, () => failures++);
  for(let i=0;i<3;i++) map.emit("error", {sourceId:"base"});
  t.mock.timers.tick(3000);
  assert.equal(failures,0);
  visible = true;
  t.mock.timers.tick(15000);
  assert.equal(failures,1);
  assert.equal(map.listenerCount("sourcedata"),0);
});

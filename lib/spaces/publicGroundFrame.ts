export type Location = { lat: number; lng: number };

export function distanceAndBearing(camera: Location, site: Location) {
  const radians = Math.PI / 180;
  const from = camera.lat * radians, to = site.lat * radians, lon = (site.lng-camera.lng) * radians;
  const a = Math.sin((to-from)/2)**2 + Math.cos(from)*Math.cos(to)*Math.sin(lon/2)**2;
  const y = Math.sin(lon)*Math.cos(to);
  const x = Math.cos(from)*Math.sin(to) - Math.sin(from)*Math.cos(to)*Math.cos(lon);
  return {distance:12742000*Math.asin(Math.sqrt(Math.min(1,a))), bearing:(Math.atan2(y,x)/radians+360)%360};
}

export async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw Error("Street imagery source unavailable.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const {done,value} = await reader.read();
    if (done) return Buffer.concat(chunks,length);
    length += value.byteLength;
    if (length > limit) { await reader.cancel(); throw Error("Street imagery exceeds size limit."); }
    chunks.push(value);
  }
}

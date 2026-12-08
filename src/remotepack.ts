/** 계정 저장소에 올릴 도안 줄이기·풀기 (문서 하나 256KiB 한도) */
import type { Pattern } from "./types";

export const MAX_DOC = 240_000; // 문서 하나 256KiB 한도보다 조금 작게

/* 큰 도안: 단 목록을 gzip으로 줄여(rowsZ) 올리고, 받을 때 푼다. 그래도 크면 사진은 이 기기에만 */
const b64 = (u: Uint8Array) => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function gz(text: string): Promise<string> {
  const cs = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return b64(new Uint8Array(await new Response(cs).arrayBuffer()));
}
async function gunz(data: string): Promise<string> {
  const ds = new Blob([unb64(data)]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(ds).text();
}
export async function packForRemote(p: Pattern): Promise<any | null> {
  const body: any = JSON.parse(JSON.stringify(p));
  if (JSON.stringify(body).length <= MAX_DOC) return body;
  if (typeof CompressionStream === "undefined") return null;
  body.rowsZ = await gz(JSON.stringify(body.rows));
  body.rows = [];
  if (body.draw && JSON.stringify(body.draw).length > 2000) { body.drawZ = await gz(JSON.stringify(body.draw)); body.draw = {}; }
  if (JSON.stringify(body).length > MAX_DOC && body.photo) { body.photo = undefined; body.photoLocal = true; }
  return JSON.stringify(body).length <= MAX_DOC ? body : null;
}
/** 저장소에서 받은 도안: 줄여 올린 단 목록·배색 그림을 푼다 */
export async function unpackRemote(v: any): Promise<any> {
  const o = JSON.parse(JSON.stringify(v));
  if (typeof o.rowsZ === "string") { o.rows = JSON.parse(await gunz(o.rowsZ)); delete o.rowsZ; }
  if (typeof o.drawZ === "string") { o.draw = JSON.parse(await gunz(o.drawZ)); delete o.drawZ; }
  return o;
}

/** 계정 저장소에 올릴 도안 줄이기·풀기 (문서 하나 256KiB 한도) */
import type { Pattern } from "./types";

export const MAX_DOC = 240_000; // 문서 하나 256KiB(UTF-8 바이트) 한도보다 조금 작게
const enc = new TextEncoder();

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
  const size = (o: any) => enc.encode(JSON.stringify(o)).length; // 한글은 글자당 3바이트
  const body: any = JSON.parse(JSON.stringify(p));
  if (size(body) <= MAX_DOC) return body;
  if (typeof CompressionStream === "undefined") return null;
  // 1) 단 목록·배색 그림만 줄이기
  body.rowsZ = await gz(JSON.stringify(body.rows));
  body.rows = [];
  if (body.draw && size(body.draw) > 2000) { body.drawZ = await gz(JSON.stringify(body.draw)); body.draw = {}; }
  if (size(body) <= MAX_DOC) return body;
  // 2) 도안 전체를 한 덩어리로 줄이기 (이름·버전·시각만 밖에)
  const whole = async (o: any) => ({ id: o.id, name: o.name, rev: o.rev, updatedAt: o.updatedAt, rows: [], allZ: await gz(JSON.stringify(o)) });
  const all = JSON.parse(JSON.stringify(p));
  let z = await whole(all);
  if (size(z) <= MAX_DOC) return z;
  // 3) 그래도 크면 사진은 이 기기에만
  if (all.photo) { delete all.photo; all.photoLocal = true; z = await whole(all); if (size(z) <= MAX_DOC) return z; }
  return null;
}
/** 저장소에서 받은 도안: 줄여 올린 단 목록·배색 그림을 푼다 */
export async function unpackRemote(v: any): Promise<any> {
  let o = JSON.parse(JSON.stringify(v));
  if (typeof o.allZ === "string") o = { ...JSON.parse(await gunz(o.allZ)), id: o.id ?? v.id };
  if (typeof o.rowsZ === "string") { o.rows = JSON.parse(await gunz(o.rowsZ)); delete o.rowsZ; }
  if (typeof o.drawZ === "string") { o.draw = JSON.parse(await gunz(o.drawZ)); delete o.drawZ; }
  return o;
}

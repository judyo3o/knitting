/** 차트에서 누른 칸의 기호 → 기법 이름 (기기에서) */
import { cellKeyColor, keyRowCells, keyRowRange, NO_STITCH, type Bitmap } from "./chart";
import { renderPage, renderRegion, textItems, type Pdf } from "./pdf";
import { rowH, rowY, stitchAxes, stitchAxis, type Chart } from "./pdfgeom";
import { rowText, type RowStitch } from "./symbols";
export { rowText };
import { boundaries, gridLattice, symbolScore, legendEntries, matchToken, textAt, unreadable, type Box, type LegendEntry } from "./symbols";
import type { Pattern } from "./types";

/** 시작 화살표로 쓰는 글자 (→ ˃ › ▶ …) — 코가 아님 */
const ARROW = /^[\s\-–—=]*[→←⟵⟶➜➔➝▶◀►◄▷◁˃˂›‹»«<>⇒⇐][\s\-–—=]*$/;

export type SymHit = {
  sym: string;
  name: string;
  guess: boolean; // 그림 비교로 추정
  rect: Box | null; // 기호 칸 (pt)
  n: number; // 단
  st: number | null; // 오른쪽에서 몇 번째 칸
  fromRight: number | null; // 기호의 오른쪽 끝 칸이 오른쪽에서 몇 번째
  fromLeft: number | null; // 기호의 왼쪽 끝 칸이 왼쪽에서 몇 번째
  entry: LegendEntry | null;
  img: HTMLCanvasElement | null; // 기호표의 그 줄 (기호 + 이름 그대로)
};

type Tmpl = { entry: LegendEntry; canvas: HTMLCanvasElement | null };
type LegendData = { entries: LegendEntry[]; tmpls: Tmpl[]; page: HTMLCanvasElement | null; lg: Box | null; sc?: number };
const legendCache = new Map<string, Promise<LegendData>>();
const T_SCALE = 3;

function legendData(p: Pattern, pdf: Pdf): Promise<LegendData> {
  const lg = p.legend && "page" in p.legend ? p.legend : null;
  const key = p.id + ":" + (lg ? [lg.page, lg.x0, lg.y0, lg.x1, lg.y1].join(",") : "none");
  let c = legendCache.get(key);
  if (!c) {
    c = (async () => {
      if (!lg) return { entries: [], tmpls: [], page: null, lg: null, sc: T_SCALE };
      const t = await textItems(pdf, lg.page);
      const entries = legendEntries(t.items, lg);
      const page = await renderPage(pdf, lg.page, T_SCALE); // 크면 renderPage가 알아서 줄임
      const ctx = page.getContext("2d", { willReadFrequently: true })!;
      const sc = page.width / (await pdf.getPage(lg.page)).getViewport({ scale: 1 }).width;
      const tmpls = entries.map((entry) => ({ entry, canvas: entry.abbr ? null : tightCrop(ctx, entry.area, sc) })); // 약어표 항목은 그림 기호가 아님
      return { entries, tmpls, page, lg, sc };
    })();
    legendCache.set(key, c);
  }
  return c;
}

/** 기호표의 한 줄(기호 + 이름)을 그림으로 */
function lineImage(L: LegendData, e: LegendEntry | null): HTMLCanvasElement | null {
  if (!e || !L.page || !L.lg) return null;
  // 기호 + 이름이 있는 부분만 꼭 맞게 (+ 여백)
  const ctx = L.page.getContext("2d", { willReadFrequently: true })!;
  // 기호와 이름 사이 빈 공간은 빼고 [기호] [이름]으로 붙인다
  const sym = tightCrop(ctx, { x0: L.lg.x0, x1: e.area.x1, y0: e.area.y0, y1: e.area.y1 }, L.sc || T_SCALE);
  const name = tightCrop(ctx, { x0: e.area.x1, x1: L.lg.x1, y0: e.area.y0, y1: e.area.y1 }, L.sc || T_SCALE);
  const parts = [sym, name].filter(Boolean) as HTMLCanvasElement[];
  if (!parts.length) return null;
  const pad = 6, gap = 16;
  const out = document.createElement("canvas");
  out.width = parts.reduce((w, c) => w + c.width, 0) + gap * (parts.length - 1) + pad * 2;
  out.height = Math.max(...parts.map((c) => c.height)) + pad * 2;
  const g = out.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, out.width, out.height);
  let x = pad;
  for (const c of parts) {
    g.drawImage(c, x, (out.height - c.height) / 2);
    x += c.width + gap;
  }
  return out;
}

/** 영역 안에서 흰색이 아닌 부분만 잘라낸다 (기호 그림) */
function tightCrop(ctx: CanvasRenderingContext2D, a: Box, s: number): HTMLCanvasElement | null {
  const x0 = Math.max(0, Math.floor(a.x0 * s)), y0 = Math.max(0, Math.floor(a.y0 * s));
  const w = Math.max(1, Math.floor((a.x1 - a.x0) * s)), h = Math.max(1, Math.floor((a.y1 - a.y0) * s));
  const d = ctx.getImageData(x0, y0, w, h).data;
  const ink = (x: number, y: number) => { const i = (y * w + x) * 4; return d[i] + d[i + 1] + d[i + 2] < 3 * 235; };
  // 기호표 줄 사이 구분선(가로로 길게 이어진 점선·실선)은 기호가 아니다: 폭 절반 넘게 칠해진 가로줄은 건너뛴다
  const rule = new Uint8Array(h);
  for (let y = 0; y < h; y++) {
    let n = 0, a = -1, b = -1;
    for (let x = 0; x < w; x++) if (ink(x, y)) { n++; if (a < 0) a = x; b = x; }
    // 자른 영역 오른쪽 끝(이름 칸 쪽)까지 길게 이어진 줄: 기호 상자는 이름 칸에 닿지 않는다
    rule[y] = w > 40 && b >= w - 3 && b - a > w * 0.25 && n > (b - a) * 0.25 ? 1 : 0;
  }
  // 구분선은 얇다: 여러 줄 넘게 이어지면(넓은 교차뜨기 기호 상자) 구분선이 아니다
  for (let y = 0; y < h; ) {
    if (!rule[y]) { y++; continue; }
    let e = y;
    while (e < h && rule[e]) e++;
    if (e - y > Math.max(4, s * 1.5)) for (let k = y; k < e; k++) rule[k] = 0;
    y = e;
  }
  // 구분선 바로 옆 흐린 줄(안티앨리어싱)도
  for (let y = 0; y < h; y++) if (!rule[y] && ((y > 0 && rule[y - 1] === 1) || (y < h - 1 && rule[y + 1] === 1))) {
    let n = 0;
    for (let x = 0; x < w; x++) if (ink(x, y)) n++;
    if (n > w * 0.1) rule[y] = 2;
  }
  let mx = w, my = h, Mx = -1, My = -1;
  for (let y = 0; y < h; y++)
    if (!rule[y]) for (let x = 0; x < w; x++) {
      if (ink(x, y)) { if (x < mx) mx = x; if (x > Mx) Mx = x; if (y < my) my = y; if (y > My) My = y; }
    }
  if (Mx < 0) return null;
  const out = document.createElement("canvas");
  out.width = Mx - mx + 1;
  out.height = My - my + 1;
  out.getContext("2d")!.drawImage(ctx.canvas, x0 + mx, y0 + my, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

const stripCache = new Map<string, Promise<HTMLCanvasElement>>();
function stripOf(pdf: Pdf, page: number, scale: number, y0: number, y1: number) {
  const k = `${page}:${Math.round(y0)}:${Math.round(y1)}`;
  let p = stripCache.get(k);
  if (!p) {
    if (stripCache.size > 6) stripCache.clear(); // 메모리 아끼기
    p = renderRegion(pdf, page, scale, y0, y1);
    stripCache.set(k, p);
    p.catch(() => stripCache.delete(k));
  }
  return p;
}

const pixCache = new WeakMap<HTMLCanvasElement, ImageData>();
function pixels(c: HTMLCanvasElement) {
  let d = pixCache.get(c);
  if (!d) pixCache.set(c, (d = c.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height)));
  return d;
}

/**
 * 영역을 W×H 칸으로 줄인 특징: 칸마다 가장 진한 밝기(가는 획도 살아남게) + 평균 색.
 * 결과는 RGBA 배열 모양 [진하기, 평균R, 평균G, 평균B] (imageDiff에 그대로 씀)
 */
function features(img: ImageData, sx: number, sy: number, sw: number, sh: number, W: number, H: number, inner = false): Uint8ClampedArray {
  if (inner) {
    const IN = 0.16;
    sx = img.width * IN; sy = img.height * IN; sw = img.width * (1 - 2 * IN); sh = img.height * (1 - 2 * IN);
  }
  const out = new Uint8ClampedArray(W * H * 4);
  // 바탕 밝기: 칸에 색을 칠한 차트(하늘색·노란색 바탕)도 바탕은 획이 아니다 → 가장 밝은 쪽(상위 10%) 기준으로 진한 것만 획
  const Ls: number[] = [];
  for (let y = Math.floor(sy); y < sy + sh; y += Math.max(1, Math.floor(sh / 40)))
    for (let x = Math.floor(sx); x < sx + sw; x += Math.max(1, Math.floor(sw / 40))) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
      const k = (y * img.width + x) * 4;
      Ls.push((img.data[k] + img.data[k + 1] + img.data[k + 2]) / 3);
    }
  Ls.sort((a, b) => a - b);
  const bgL = Ls.length ? Ls[Math.floor(Ls.length * 0.9)] : 255;
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const x0 = Math.floor(sx + (i * sw) / W), x1 = Math.max(x0 + 1, Math.floor(sx + ((i + 1) * sw) / W));
      const y0 = Math.floor(sy + (j * sh) / H), y1 = Math.max(y0 + 1, Math.floor(sy + ((j + 1) * sh) / H));
      let minL = 255, r = 0, g = 0, b = 0, n = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
          const k = (y * img.width + x) * 4;
          const L = (img.data[k] + img.data[k + 1] + img.data[k + 2]) / 3;
          if (L < minL) minL = L;
          r += img.data[k]; g += img.data[k + 1]; b += img.data[k + 2]; n++;
        }
      const o = (j * W + i) * 4;
      n = n || 1;
      out[o] = bgL - minL > 35 ? 255 : 0; // 획이 있나 없나 (진하기 차이는 무시)
      out[o + 1] = r / n; out[o + 2] = g / n; out[o + 3] = b / n;
    }
  return out;
}
/**
 * 교차뜨기 방향: 가운데 둘레에서 '\\' 쪽(왼위·오른아래) 잉크와 '/' 쪽(오른위·왼아래) 잉크의 차이.
 * 위로 지나가는 선은 가운데에서 끊기지 않아 그쪽이 많다. 둘 다 비슷하면(교차가 아님) null
 */
function crossDir(m: Uint8ClampedArray, W: number, H: number): number | null {
  const ink = (x: number, y: number) => {
    const xx = Math.round(x), yy = Math.round(y);
    return xx >= 0 && yy >= 0 && xx < W && yy < H && !!m[(yy * W + xx) * 4];
  };
  // 한 방향 사선들 중 잉크가 끊기지 않고 이어지는 가장 긴 길이 (가로 길이 기준, 0~1)
  // 위로 지나가는 선은 교차점에서 끊기지 않아 길고, 아래로 지나가는 선은 반쯤에서 끊긴다
  const run = (sign: number) => {
    let best = 0;
    for (const f of [0.6, 0.8, 1, 1.25, 1.5, 2, 3]) {
      const k = (sign * f * H) / W;
      for (let c = -H; c <= 2 * H; c += 1) {
        let cur = 0, mx = 0;
        for (let x = 0; x < W; x += 0.5) {
          const y = (sign > 0 ? 0 : H) + c + k * x;
          if (ink(x, y) || ink(x, y - 1) || ink(x, y + 1)) { cur += 0.5; if (cur > mx) mx = cur; } else cur = 0;
        }
        if (mx > best) best = mx;
      }
    }
    return best / W;
  };
  const back = run(1), slash = run(-1); // y가 아래로 커지므로 +기울기가 '\\'
  if (Math.max(back, slash) < 0.3 || Math.abs(back - slash) < 0.1) return null;
  return back - slash;
}

/**
 * 안뜨기 교차(PC)의 짧은 가로줄을 원본 픽셀에서: 수평으로 곧고(위아래 한 줄도 같은 자리) 위아래가 비어 있는
 * 폭 9~45%의 가로 획. 비스듬한 교차선 끝부분은 한 줄 위아래에서 옆으로 밀려서 걸러진다.
 */
function dashRaw(img: ImageData, X0: number, Y0: number, X1: number, Y1: number): boolean {
  const w = X1 - X0, hh = Y1 - Y0;
  if (w < 6 || hh < 6) return false;
  const ink = (x: number, y: number) => {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= img.width || y >= img.height) return false;
    const i = (y * img.width + x) * 4;
    return img.data[i] + img.data[i + 1] + img.data[i + 2] < 3 * 150;
  };
  const off = Math.max(2, Math.round(hh * 0.12));
  const minL = Math.max(4, w * 0.09), maxL = w * 0.45;
  const xa = Math.round(X0 + w * 0.03), xb = Math.round(X1 - w * 0.03);
  const runAt = (y: number, x: number): [number, number] | null => {
    if (!ink(x, y)) return null;
    let a = x, b = x;
    while (a > xa && ink(a - 1, y)) a--;
    while (b < xb && ink(b + 1, y)) b++;
    return [a, b];
  };
  for (let y = Math.round(Y0 + hh * 0.1); y <= Y1 - hh * 0.1; y++) {
    for (let x = xa; x <= xb; ) {
      if (!ink(x, y)) { x++; continue; }
      const [a, b] = runAt(y, x)!;
      x = b + 1;
      const L = b - a + 1;
      if (L < minL || L > maxL) continue;
      let up = 0, dn = 0;
      for (let k = a; k <= b; k++) { if (ink(k, y - off)) up++; if (ink(k, y + off)) dn++; }
      if (up / L > 0.25 || dn / L > 0.25) continue;
      // 곧은 가로줄: 바로 위·아래 줄의 획은 없거나 같은 자리
      const mid = (a + b) / 2;
      const straight = [y - 1, y + 1].every((yy) => { const r = runAt(yy, mid); return !r || (Math.abs(r[0] - a) <= 2 && Math.abs(r[1] - b) <= 2); });
      if (straight) return true;
    }
  }
  return false;
}

/** 교차뜨기 칸 수: 이름의 "2/1"처럼 a/b면 a+b칸 (기호표 상자 크기는 칸 수에 비례하지 않을 때가 많다) */
function spanOf(e: LegendEntry): number | null {
  const m = (e.sym + " " + e.name).match(/(?<![\d/])(\d)\s*\/\s*(\d)(?![\d/])/);
  return m ? +m[1] + +m[2] : null;
}

/** 글자 하나를 칸 모양 그림으로 (가운데, 칸 높이의 60%) */
function glyphCell(token: string, cellRatio: number): ImageData {
  const H = 60, W = Math.round(H * cellRatio);
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
  g.fillStyle = "#333"; g.textAlign = "center"; g.textBaseline = "middle";
  g.font = `${Math.round(H * 0.6)}px sans-serif`;
  g.fillText(token, W / 2, H / 2);
  return g.getImageData(0, 0, W, H);
}

const tmplPix = new WeakMap<HTMLCanvasElement, ImageData>();
/** 기호표 그림의 교차 방향·가로줄 (칸 수별) */
const tmplDir = new WeakMap<HTMLCanvasElement, Record<string, { dir: number | null; dash: boolean }>>();
/** 회색으로 칠한 칸 바탕 (감아코 칸 등) */
function greyFillC(c: number[]): boolean {
  const sat = Math.max(...c) - Math.min(...c), l = (c[0] + c[1] + c[2]) / 3;
  return sat < 20 && l < 235 && l > 60;
}
const tmplBgs = new WeakMap<HTMLCanvasElement, number[]>();
/** 기호표 칸의 바탕색 (안쪽 모서리 근처) */
function tmplBg(c: HTMLCanvasElement): number[] {
  let v = tmplBgs.get(c);
  if (!v) {
    const d = tpix(c), i = (Math.round(c.height * 0.2) * c.width + Math.round(c.width * 0.2)) * 4;
    tmplBgs.set(c, (v = [d.data[i], d.data[i + 1], d.data[i + 2]]));
  }
  return v;
}
function tpix(c: HTMLCanvasElement) {
  let d = tmplPix.get(c);
  if (!d) tmplPix.set(c, (d = c.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height)));
  return d;
}

type RowCtx = {
  h: number; yTop: number; S: number; OY: number; img: ImageData;
  dark: (x: number, y: number) => boolean;
  lat: { w: number; off: number; xs: number[] } | null; B: number[]; M: number;
};
const ctxCache = new Map<string, Promise<RowCtx>>();
/** 한 단 둘레를 높은 배율로 그리고 격자선(칸 경계)을 찾는다. 같은 단이면 다시 계산하지 않음 */
function rowCtx(pdf: Pdf, page: number, bmp: Bitmap, c: Chart, n: number): Promise<RowCtx> {
  const key = `${page}:${c.a}:${c.b}:${n}`;
  let pr = ctxCache.get(key);
  if (pr) return pr;
  if (ctxCache.size > 12) ctxCache.clear();
  pr = (async () => {
    const h = rowH(c);
    const yTop = rowY(c, n) - h / 2;
    // 이 단 위아래 몇 단만 높은 배율로 따로 그린다 (화면용 차트 그림은 휴대폰 때문에 작게 그려서 가는 선이 사라짐)
    // 번호 없는 끝 단(맨 아래 1단 등)을 누르면 그 단까지 들어가게
    const ry0 = Math.max(0, Math.min(rowY(c, Math.min(c.nMax, n + 6)), rowY(c, n)) - h);
    const ry1 = Math.min(bmp.h, Math.max(rowY(c, Math.max(c.nMin, n - 6)), rowY(c, n)) + h);
    const strip = await stripOf(pdf, page, Math.max(bmp.scale, 26 / h), ry0, ry1);
    const S = strip.width / bmp.w;
    const OY = ry0 * S;
    const img = pixels(strip);
    const dark = (px: number, py: number) => {
      const i = (Math.round(py - OY) * img.width + Math.round(px)) * 4;
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2]; return r + g + b < 3 * 236 && Math.max(r, g, b) - Math.min(r, g, b) < 14; // 회색·검정 선만 (색칠된 칸 바탕은 아님)
    };
    // 격자: 이 단 위아래 몇 단에 걸쳐 찾는다
    const yA = Math.max(rowY(c, Math.min(c.nMax, n + 6)) - h / 2, rowY(c, c.nMax) - h / 2) * S;
    const yB = Math.min(rowY(c, Math.max(c.nMin, n - 6)) + h / 2, rowY(c, c.nMin) + h / 2) * S;
    // 격자선은 가는 선: 좌우 몇 점보다 확실히 진해야 한다 (배색 차트의 넓은 진한 칸 바탕을 선으로 보지 않게)
    const lum = (px: number, py: number) => { const i = (Math.round(py - OY) * img.width + Math.round(px)) * 4; return img.data[i] + img.data[i + 1] + img.data[i + 2]; };
    const gap = Math.max(2, Math.round(S * 0.9));
    const thinLine = (px: number, py: number) => dark(px, py) && lum(px, py) < Math.min(lum(px - gap, py), lum(px + gap, py)) - 20;
    // 코 번호 축이 있으면 칸 너비·경계를 알려 준다 (칸 안 '|' 기호를 격자선으로 착각하지 않게)
    const ax = stitchAxis((await textItems(pdf, page)).items, c, n);
    const lat = gridLattice(thinLine, c.x0 * S, c.x1 * S, yA, yB, ax ? { w: Math.abs(ax.b) * S, edge: (ax.a + ax.b * 0.5) * S } : null);
    // 칸 경계는 실제로 찾은 격자선 위치로 (너비×번호로 계산하면 칸이 많을 때 오차가 쌓인다)
    const B = lat ? boundaries(lat.xs, lat.w) : [];
    // 코 번호 축의 첫·끝 코까지 격자선을 못 찾았으면(굵은 바깥 테두리) 칸 너비만큼 이어 붙인다
    if (lat && ax && B.length >= 2) {
      const e0 = Math.min(ax.a + ax.b * 0.5, ax.a + ax.b * (ax.max + 0.5)) * S, e1 = Math.max(ax.a + ax.b * 0.5, ax.a + ax.b * (ax.max + 0.5)) * S;
      while (B[0] - lat.w * 0.5 > e0 && B[0] - lat.w >= c.x0 * S) B.unshift(B[0] - lat.w);
      while (B[B.length - 1] + lat.w * 0.5 < e1 && B[B.length - 1] + lat.w <= c.x1 * S) B.push(B[B.length - 1] + lat.w);
    }
    // 이 단에서만 바깥으로 넓어진 칸(늘림 단 끝 코): 위아래 단이 좁아 격자선 찾기에서 빠진다
    // → 칸 너비만큼 바깥에 이 단 높이 내내 이어지는 세로선과 위·아래 가로선이 있으면 칸을 붙인다
    if (lat && B.length >= 2) {
      const tol = Math.max(1, Math.round(lat.w * 0.12));
      const ya = Math.round((yTop + h * 0.15) * S), yb = Math.round((yTop + h * 0.85) * S);
      const cdiff = (pa: number, pb: number, py: number) => {
        const i = (Math.round(py - OY) * img.width + Math.round(pa)) * 4, j = (Math.round(py - OY) * img.width + Math.round(pb)) * 4;
        return Math.abs(img.data[i] - img.data[j]) + Math.abs(img.data[i + 1] - img.data[j + 1]) + Math.abs(img.data[i + 2] - img.data[j + 2]);
      };
      const vline = (xc: number) => {
        let best = -1, bx = xc;
        for (let d = -tol; d <= tol; d++) {
          let n2 = 0;
          // 색칸 옆 선은 색이 섞여 회색 판정에서 빠진다 → 양옆보다 확실히 진하면 선
          // 주황 감아코 칸처럼 선보다 칸이 더 진하면 밝기로는 못 찾는다 → 양옆 색과 확실히 다르면 선
          for (let yy = ya; yy < yb; yy++) { const px = Math.round(xc) + d; if (dark(px, yy) || lum(px, yy) < Math.min(lum(px - gap, yy), lum(px + gap, yy)) - 30 || (cdiff(px, px - gap, yy) > 90 && cdiff(px, px + gap, yy) > 90)) n2++; }
          // 선으로 볼 만한 곳 중 칸 너비로 짐작한 자리에 가장 가까운 것 (칸 안 기호 획에 끌려가지 않게)
          const ok = n2 / Math.max(1, yb - ya) > 0.85;
          if (ok && (best < 0 || Math.abs(d) < Math.abs(bx - Math.round(xc)) || (Math.abs(d) === Math.abs(bx - Math.round(xc)) && n2 > best))) { best = n2; bx = Math.round(xc) + d; }
        }
        return best >= 0 ? bx : null;
      };
      // 색칠된 칸(늘림 M1L 연두 칸 등)의 테두리는 색이 섞여 회색 판정에서 빠진다 → 흰 바탕이 아니면 선으로
      const inked = (px: number, py: number) => {
        const i = (Math.round(py - OY) * img.width + Math.round(px)) * 4;
        const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
        return r !== undefined && r + g + b < 3 * 235;
      };
      const hline = (xa: number, xb: number, yy: number) => {
        let n2 = 0, m2 = 0;
        for (let x = Math.round(xa + (xb - xa) * 0.2); x <= xa + (xb - xa) * 0.8; x++) { m2++; for (let d = -2; d <= 2; d++) if (dark(x, yy + d) || inked(x, yy + d)) { n2++; break; } }
        return m2 > 0 && n2 / m2 > 0.7;
      };
      const top = Math.round(yTop * S), bot = Math.round((yTop + h) * S);
      const cellAt = (xa: number, xb: number) => hline(xa, xb, top) && hline(xa, xb, bot);
      // 감아코처럼 단 끝에 여러 칸이 한꺼번에 붙는 단도 있다 (앞판 목선 감아코 12코·21코)
      for (let i = 0; i < 30; i++) {
        const x = vline(B[0] - (B.length >= 2 ? Math.max(lat.w * 0.9, Math.min(lat.w * 1.1, B[1] - B[0])) : lat.w)); // 바로 옆 칸 너비로 짐작 (칸이 조금씩 넓어도 밀리지 않게)
        if (x == null || x < c.x0 * S - 1 || !cellAt(x, B[0])) break;
        B.unshift(x);
      }
      for (let i = 0; i < 30; i++) {
        const x = vline(B[B.length - 1] + (B.length >= 2 ? Math.max(lat.w * 0.9, Math.min(lat.w * 1.1, B[B.length - 1] - B[B.length - 2])) : lat.w));
        if (x == null || x > c.x1 * S + 1 || !cellAt(B[B.length - 1], x)) break;
        B.push(x);
      }
    }
    return { h, yTop, S, OY, img, dark, lat, B, M: B.length - 1 };
  })();
  ctxCache.set(key, pr);
  pr.catch(() => ctxCache.delete(key));
  return pr;
}

/** 칸 안에 글자 기호가 있나 (화살표·숫자 제외) — 코 번호 밖의 감아코 같은 칸 */
function cellHasMark(R: RowCtx, k: number, items: { str: string; x: number; y: number; w: number; h: number }[], axes: number[] = []): boolean {
  const { B, S, h, yTop, dark } = R;
  const x0 = B[k] / S, x1 = B[k + 1] / S;
  if (axes.some((a) => a > x0 - (x1 - x0) * 0.3 && a < x1 + (x1 - x0) * 0.3)) return false; // 단 번호 칸
  if (items.some((i) => i.str.trim() && !/^\s*\d{1,3}\s*$/.test(i.str) && !ARROW.test(i.str) && i.x + i.w / 2 > x0 && i.x + i.w / 2 < x1 && i.y - i.h / 2 > yTop && i.y - i.h / 2 < yTop + h)) return true;
  void dark;
  return false;
}

/** 칸이 있나: 위·아래 테두리에 모두 선이 있으면 (경사뜨기로 안 뜨는 곳·모양 낸 가장자리 바깥은 아래 단의 윗선만 있다) */
function cellExists(R: RowCtx, k: number): boolean {
  const { B, S, h, yTop, dark, img, OY } = R;
  const edge = (yy: number, x: number) => { for (let d = -2; d <= 2; d++) if (dark(x, yy + d)) return true; return false; };
  // 색칠된 칸(Rp·R·감아코 등)이 맞닿으면 그 경계의 회색 선이 색에 덮여 안 보인다 → 경계 바로 안팎이 색칸이면 선이 있는 것으로
  const colored = (px: number, py: number) => {
    const i = (Math.round(py - OY) * img.width + Math.round(px)) * 4;
    const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
    return r !== undefined && Math.max(r, g, b) - Math.min(r, g, b) >= 22 && r + g + b < 3 * 250;
  };
  const m = Math.max(2, Math.round(S * 0.6));
  const xs = [0.3, 0.5, 0.7].map((f) => B[k] + (B[k + 1] - B[k]) * f);
  const top = Math.round(yTop * S), bot = Math.round((yTop + h) * S);
  const topOk = (x: number) => edge(top, x) || colored(x, top - m) || colored(x, top + m);
  const botOk = (x: number) => edge(bot, x) || colored(x, bot + m) || colored(x, bot - m);
  const tb = xs.map((x) => [topOk(Math.round(x)), botOk(Math.round(x))]);
  if (tb.filter(([t, b]) => t && b).length >= 2) return true;
  // 두 단에 걸쳐 그린 기호(1단 WS·2단 RS를 한 V로 그린 걸러뜨기 등): 두 단 사이 가로선이 없다
  // → 위나 아래 한쪽 선이 있고, 양옆 세로선이 이 단 높이 내내 이어지면 칸이 있는 것
  if (tb.filter(([t]) => t).length < 2 && tb.filter(([, b]) => b).length < 2) return false;
  const tol = Math.max(1, Math.round((B[k + 1] - B[k]) * 0.08));
  const side = (xb: number) => {
    const ya = Math.round((yTop + h * 0.1) * S), yb = Math.round((yTop + h * 0.9) * S);
    let n = 0;
    for (let yy = ya; yy < yb; yy++) for (let d = -tol; d <= tol; d++) if (dark(Math.round(xb) + d, yy)) { n++; break; }
    return n / Math.max(1, yb - ya) > 0.85;
  };
  return side(B[k]) && side(B[k + 1]);
}

/**
 * 한 단 전체를 기기에서 읽는다: 뜨기 시작하는 쪽부터 칸마다 기호 → 이름.
 * 이 단에 없는 칸(모양 낸 가장자리·경사뜨기로 안 뜨는 곳 — 위아래 격자선이 없음)은 건너뛴다.
 * 결과는 차트(겉면) 기호 그대로. 안면 뜨기 변환은 rowText에서.
 */
export async function readRow(p: Pattern, pdf: Pdf, page: number, bmp: Bitmap, n: number, fromLeft: boolean, range: [number, number] | null = null, key: { code: string; rgb: [number, number, number] }[] = []): Promise<RowStitch[] | null> {
  const c = bmp.charts.find((ch) => n >= ch.nMin - 1 && n <= ch.nMax + 1);
  if (!c) return null;
  // 배색 차트 + 내 사이즈 범위: 칸은 정사각형이라(단 높이 = 칸 너비) 범위를 단 높이로 나눠 칸을 정한다
  // (진한 색 칸 바탕 때문에 격자선 찾기가 흔들려서)
  // 사이즈 선이 없는 배색 차트(한 쪽에 한 사이즈)는 실 색 칸이 이어진 범위를 그 단의 범위로
  const auto = key.length && !range ? keyRowRange(bmp, c, n, key) : null;
  const rg = range || auto;
  if (key.length && rg) {
    const hh = rowH(c), yT = rowY(c, n) - hh / 2;
    const cnt = auto ? keyRowCells(bmp, c, n, rg, key) : Math.round((rg[1] - rg[0]) / hh);
    if (cnt >= 1) {
      const cw = (rg[1] - rg[0]) / cnt;
      const order = [...Array(cnt).keys()];
      if (!fromLeft) order.reverse();
      // 범위를 스스로 찾았으면 실 색과 먼 칸(코 없음 회색 등)은 코가 아니다
      const cells = order.map((i) => ({ name: cellKeyColor(bmp, { x0: rg[0] + i * cw, x1: rg[0] + (i + 1) * cw, y0: yT, y1: yT + hh }, key, auto ? 70 : Infinity) || (auto ? "" : "?"), sym: "", cells: 1, yarn: true, x0: rg[0] + i * cw, x1: rg[0] + (i + 1) * cw }));
      return cells.filter((x) => x.name !== NO_STITCH && (!auto || x.name));
    }
  }
  const R = await rowCtx(pdf, page, bmp, c, n);
  if (!R.lat || R.M < 2) return null;
  const { B, M, S, h, yTop, dark } = R;
  // 칸이 있나: 위·아래 테두리에 모두 선이 있으면 (안 뜨는 곳은 아래 단의 윗선만 있다)
  const exists = (k: number) => cellExists(R, k);
  const yMid = rowY(c, n);
  const items = (await textItems(pdf, page)).items;
  // 코 번호 축(차트 아래·위의 "38 … 5 1")이 있으면 그 사이 칸만 코다 — 바깥 칸은 시작 화살표(→ ←) 같은 표시용
  const ax = stitchAxis(items, c, n);
  const axs = stitchAxes(items, c, n);
  const span: [number, number] | null = axs.length ? [Math.min(...axs.map((a) => a.x0)), Math.max(...axs.map((a) => a.x1))] : null;
  const cw = (B[M] - B[0]) / M / S;
  const inSpan = (k: number) => {
    const cx = (B[k] + B[k + 1]) / 2 / S;
    if (range) return cx >= range[0] && cx <= range[1]; // 내 사이즈 범위
    if (!span) return true;
    return cx >= span[0] - cw * 0.6 && cx <= span[1] + cw * 0.6;
  };
  const arrowIn = (k: number) => items.some((i) => ARROW.test(i.str) && i.x + i.w / 2 > B[k] / S && i.x + i.w / 2 < B[k + 1] / S && i.y - i.h / 2 > yTop - 1 && i.y - i.h / 2 < yTop + h + 1);
  // 코 번호 밖(목·소매 늘림으로 넓어진 곳): 표시(|·Rp·+)가 있는 가장 바깥 칸까지는 빈칸(안뜨기)도 코다
  // 코 번호 칸에서 바깥으로 격자가 끊기지 않고 이어지는 칸까지 (단 번호 칸·시작 화살표 칸은 제외)
  const inSpanK = [...Array(M).keys()].filter((k) => inSpan(k));
  const spanL = inSpanK.length ? inSpanK[0] : Infinity, spanR = inSpanK.length ? inSpanK[inSpanK.length - 1] : -Infinity;
  const nearAxis = (k: number) => { const x0 = B[k] / S, x1 = B[k + 1] / S; return c.axes.some((a) => a > x0 - (x1 - x0) * 0.3 && a < x1 + (x1 - x0) * 0.3); };
  const ok = (k: number) => exists(k) && !arrowIn(k) && !nearAxis(k);
  let markL = spanL, markR = spanR;
  if (span && !range && inSpanK.length) {
    while (markL - 1 >= 0 && ok(markL - 1)) markL--;
    while (markR + 1 < M && ok(markR + 1)) markR++;
    // 가장 바깥 표시 칸(| · Rp · + …)까지: 한 단 안에 빈 코 자리는 없으니, 그 사이 칸은 격자선이 흐려도(색칸 옆) 코
    for (let k = 0; k < spanL; k++) if (!arrowIn(k) && !nearAxis(k) && cellHasMark(R, k, items, c.axes)) { markL = Math.min(markL, k); break; }
    for (let k = M - 1; k > spanR; k--) if (!arrowIn(k) && !nearAxis(k) && cellHasMark(R, k, items, c.axes)) { markR = Math.max(markR, k); break; }
  }
  const between = (k: number) => (k < spanL && k >= markL) || (k > spanR && k <= markR);
  const outerOk = (k: number) => cellHasMark(R, k, items, c.axes) || between(k);
  const out: RowStitch[] = [];
  const order = [...Array(M).keys()];
  if (!fromLeft) order.reverse();
  const seen = new Set<number>();
  for (const k of order) {
    if (seen.has(k)) continue;
    if ((!inSpan(k) && (range || !outerOk(k))) || arrowIn(k) || (!exists(k) && !(!range && between(k)))) { seen.add(k); continue; } // 코 번호 밖이라도 감아코처럼 표시가 있으면 읽는다
    // 배색 차트(색 KEY가 있음): 칸 색 → 실 기호
    if (key.length) {
      seen.add(k);
      const code = cellKeyColor(bmp, { x0: B[k] / S, x1: B[k + 1] / S, y0: yTop, y1: yTop + h }, key);
      if (code) { out.push({ name: code, sym: code, cells: 1, yarn: true, x0: B[k] / S, x1: B[k + 1] / S }); continue; }
    }
    const hit = await identify(p, pdf, page, bmp, (B[k] + B[k + 1]) / 2 / S, yMid, range, !range && !inSpan(k));
    let cells = 1, xa = B[k] / S, xb = B[k + 1] / S;
    // 한 칸짜리 기호(감아코 +, 늘림 R·L·Rp·Lp)는 옆 칸까지 묶지 않는다 (색칸 옆 빈칸을 한 기호로 먹어 코가 하나 빠지던 것)
    let oneCell = !!hit && (/감아코|늘림|^\+$/.test(hit.name) || /^(?:\+|R|L|Rp|Lp)$/.test(hit.sym || ""));
    // 옆 칸의 한 칸짜리 기호를 잡은 경우(기호 상자가 이 칸 가운데를 덮지 않음): 이 칸은 빈칸(안뜨기)
    const cxk = (B[k] + B[k + 1]) / 2 / S;
    if (oneCell && hit?.rect && (cxk < hit.rect.x0 || cxk > hit.rect.x1)) { out.push({ name: "안뜨기", sym: "", cells: 1, x0: B[k] / S, x1: B[k + 1] / S }); seen.add(k); continue; }
    if (hit?.rect && !oneCell) {
      const near = (v: number) => B.reduce((bi, bv, i) => (Math.abs(bv - v * S) < Math.abs(B[bi] - v * S) ? i : bi), 0);
      const a = Math.min(k, near(hit.rect.x0)), b = Math.max(k, near(hit.rect.x1) - 1);
      for (let j = a; j <= b; j++) seen.add(j);
      cells = Math.max(1, b - a + 1);
      xa = B[a] / S; xb = B[b + 1] / S;
    } else seen.add(k);
    out.push({ name: hit?.name || "", sym: hit?.sym || "", cells, x0: xa, x1: xb });
  }
  return out;
}


/** 누른 점 (차트 쪽 pt 좌표) → 기호 */
/** 점검용 */
export async function debugTemplates(p: Pattern, pdf: Pdf) {
  const L = await legendData(p, pdf);
  return L.tmpls.map((t) => (t.canvas ? t.canvas.toDataURL("image/png") : ""));
}

export async function identify(p: Pattern, pdf: Pdf, page: number, bmp: Bitmap, x: number, y: number, range: [number, number] | null = null, outer = false): Promise<SymHit | null> {
  const c: Chart | undefined = bmp.charts.find((ch) => {
    const n = (y - ch.a) / ch.b;
    return n >= ch.nMin - 1.6 && n <= ch.nMax + 1.6 && x >= ch.x0 && x <= ch.x1; // 번호가 없는 끝 단(예: 코잡기 1단)까지
  });
  if (!c) return null;
  const n = Math.round((y - c.a) / c.b);
  const R = await rowCtx(pdf, page, bmp, c, n);
  const { h, yTop, S, OY, img, dark, lat, B, M } = R;
  let rect: Box | null = null, st: number | null = null, k = 0;
  if (lat) {
    const X = x * S;
    if (M < 1 || X < B[0] - 1 || X > B[M] + 1) return null; // 격자 밖
    k = 0;
    while (k < M - 1 && X >= B[k + 1]) k++;
    rect = { x0: B[k] / S, x1: B[k + 1] / S, y0: yTop, y1: yTop + h };
    st = M - k;
  }
  const items = (await textItems(pdf, page)).items;
  // 코 번호 축이 있으면 그 번호로 센다. 번호 밖 칸(단 번호 상자·시작 화살표 칸)은 코가 아님
  const ax = stitchAxis(items, c, n);
  const vAt = (px: number) => (ax ? Math.round((px - ax.a) / ax.b) : 0);
  if (range && rect) {
    const cx = (rect.x0 + rect.x1) / 2;
    if (cx < range[0] || cx > range[1]) return null; // 내 사이즈 범위 밖
  } else if (ax && rect) {
    // 코 번호 밖 칸: 단 번호 상자·시작 화살표 같은 빈 칸은 코가 아니다. 다만 글자나 그림 기호가 있으면(가장자리 감아코 등) 읽는다
    // 아래·위 번호 줄 중 어느 쪽 안에라도 들면 코 (위로 넓어지는 차트의 중간 단)
    const cxm = (rect.x0 + rect.x1) / 2;
    const outAll = stitchAxes(items, c, n).every((a) => { const v = Math.round((cxm - a.a) / a.b); return v < 1 || v > a.max; });
    if (outAll && !outer && !cellHasMark(R, k, items, c.axes)) return null; // outer: 단 읽기에서 늘린 코 자리로 확인한 칸
  }
  if (lat && rect && !cellExists(R, k)) return null; // 이 단에 없는 칸 (경사뜨기로 안 뜨는 곳 등)
  const L = await legendData(p, pdf);
  const { entries, tmpls } = L;
  // 기호 칸 범위 → 오른쪽/왼쪽에서 몇 번째 (뜨기 시작하는 쪽에서 세려고 둘 다)
  const idx = (r: Box | null) => {
    if (!lat || !r) return { fromRight: st, fromLeft: null };
    const near = (v: number) => B.reduce((bi, bv, i) => (Math.abs(bv - v * S) < Math.abs(B[bi] - v * S) ? i : bi), 0);
    const a = near(r.x0), b = near(r.x1) - 1;
    if (range) {
      // 내 사이즈 범위 안에서 센다
      const ins = B.slice(0, -1).map((bv, i) => (bv + B[i + 1]) / 2 / S).map((cx, i) => (cx >= range[0] && cx <= range[1] ? i : -1)).filter((i) => i >= 0);
      const kL = ins[0], kR = ins[ins.length - 1];
      return { fromRight: kR - b + 1, fromLeft: a - kL + 1 };
    }
    if (ax) {
      const cw = Math.abs(ax.b);
      const vl = vAt(r.x0 + cw / 2), vr = vAt(r.x1 - cw / 2); // 기호의 왼쪽 끝 칸, 오른쪽 끝 칸 번호
      return ax.b < 0 ? { fromRight: vr, fromLeft: ax.max - vl + 1 } : { fromLeft: vl, fromRight: ax.max - vr + 1 };
    }
    return { fromRight: M - b, fromLeft: a + 1 };
  };
  const out = (sym: string, e: LegendEntry | null, guess: boolean, r: Box | null): SymHit => ({
    sym, name: e ? (unreadable(e.name) ? "" : e.name) : "", guess, rect: r, n, st, ...idx(r), entry: e, img: e && unreadable(e.name) ? lineImage(L, e) : null,
  });
  // 1) 글자 기호
  const t = textAt(items, x, y);
  const raw = t ? t.str.trim() : "";
  if (t) {
    const e = matchToken(raw, entries);
    if (e) return out(raw, e, false, rect);
  }
  // 글꼴이 깨져 기호 글자가 문장부호로 나온 것(차트의 'DS'가 '!"'로): 글자로 보지 않고 그림으로 비교
  const garbled = raw.length >= 2 && /^[!-/:-@[-`{-~]+$/.test(raw) && !/^[|\-/\\+]+$/.test(raw);
  if (garbled) {
    // 글자 수가 같은 글자 기호가 기호표에 하나뿐이면 그것 (RS·WS는 편물 면 표시라 칸 기호가 아님). 칸 색이 기호표와 달라도(하늘색 DS 등)
    const same = entries.filter((e) => /^[A-Za-z]+$/.test(e.sym) && e.sym.length === raw.length && !/^(?:RS|WS)$/i.test(e.sym));
    if (same.length === 1) return out(same[0].sym, same[0], true, rect);
  }
  const token = garbled ? "" : raw;
  if (!lat || !rect) return { ...out(token, null, true, null), name: token ? "기호표에서 찾지 못했어요" : "칸을 찾지 못했어요" };
  // 2) 그림 기호: 기호표 그림과 비교 (기호가 여러 칸이면 누른 칸을 포함하는 자리마다)
  const cellRatio = lat.w / (h * S);
  // 기호 폭: 이 단에서 칸 사이 격자선이 끊긴 만큼(교차뜨기처럼 여러 칸에 걸친 기호)
  const lineAt = (xb: number) => {
    const ya = Math.round((yTop + h * 0.25) * S), yb = Math.round((yTop + h * 0.75) * S);
    // 경계 위치가 실제 선과 1px 넘게 어긋날 수 있어 칸 폭 8%까지 본다 (세로로 끊김 없는 선만이라 기호 획은 안 걸린다)
    const tol = Math.max(1, Math.round(lat!.w * 0.08));
    let n2 = 0;
    // 색칠된 칸(교차뜨기 칸 바탕 등) 옆 선은 흐리게 그리면 색이 섞여 회색 판정(dark)에서 빠진다 → 조금 덜 엄격하게
    const lineish = (px: number, py: number) => {
      const i = (Math.round(py - OY) * img.width + Math.round(px)) * 4;
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
      return r !== undefined && r + g + b < 3 * 212 && Math.max(r, g, b) - Math.min(r, g, b) < 40;
    };
    // 흰 칸과 주황 감아코 칸 사이처럼 선이 옅으면 양옆 색과 확실히 다른지로
    const g2 = Math.max(2, Math.round(lat!.w * 0.25));
    const cd = (pa: number, pb: number, py: number) => {
      const i = (Math.round(py - OY) * img.width + Math.round(pa)) * 4, j = (Math.round(py - OY) * img.width + Math.round(pb)) * 4;
      return Math.abs(img.data[i] - img.data[j]) + Math.abs(img.data[i + 1] - img.data[j + 1]) + Math.abs(img.data[i + 2] - img.data[j + 2]);
    };
    for (let yy = ya; yy < yb; yy++) { for (let d = -tol; d <= tol; d++) if (dark(xb + d, yy) || lineish(xb + d, yy) || (cd(xb + d, xb + d - g2, yy) > 90 && cd(xb + d, xb + d + g2, yy) > 90)) { n2++; break; } }
    return n2 / Math.max(1, yb - ya) > 0.85; // 진짜 격자선은 끊김이 없다 (교차뜨기 사선이 경계를 지나면 30~70%)
  };
  let cL = k, cR = k;
  // 글자가 든 칸은 한 칸짜리 기호
  if (!token) {
    while (cL > 0 && cL > k - 8 && !lineAt(B[cL])) cL--;
    while (cR < M - 1 && cR < k + 8 && !lineAt(B[cR + 1])) cR++;
  }
  // 교차뜨기도 6칸(3/3)이 가장 넓다: 더 넓게 이어지면 격자선을 못 찾은 것 → 누른 칸 하나로
  if (cR - cL + 1 > 8) { cL = k; cR = k; }
  // 붙어 있는 두 교차뜨기(2/1 RPC + 2/1 LC): 가운데 선이 단 높이 대부분에 걸쳐 있으면 거기서 나눈다
  // (교차선 끝이 경계에 닿아 가운데만 보면 끊겨 보인다. 한 기호 안의 경계는 사선이 잠깐 지날 뿐)
  if (!token && cR - cL + 1 >= 4) {
    const fullLine = (xb: number) => {
      const ya = Math.round((yTop + h * 0.05) * S), yb = Math.round((yTop + h * 0.95) * S);
      let n2 = 0;
      for (let yy = ya; yy < yb; yy++) if (dark(xb - 1, yy) || dark(xb, yy) || dark(xb + 1, yy)) n2++;
      return n2 / Math.max(1, yb - ya) > 0.6;
    };
    for (let j = cL + 1; j <= cR; j++) if (fullLine(B[j])) { if (j <= k) cL = j; else { cR = j - 1; break; } }
  }
  // 여러 칸 기호 안에 글자(SSK, k2tog…)가 있으면 그 글자로 (누른 자리가 글자 옆이어도)
  if (!token) {
    const bx0 = B[cL] / S, bx1 = B[cR + 1] / S;
    const inBox = items.filter((i) => i.str.trim() && !/^\s*\d{1,3}\s*$/.test(i.str) && i.x + i.w / 2 > bx0 && i.x + i.w / 2 < bx1 && i.y - i.h / 2 > yTop - 1 && i.y - i.h / 2 < yTop + h + 1);
    for (const it of inBox) {
      const e = matchToken(it.str.trim(), entries);
      if (e) return out(it.str.trim(), e, false, { x0: bx0, x1: bx1, y0: yTop, y1: yTop + h });
    }
  }
  // 글자 칸인데 글자 기호표에 없으면(예: '|') 그림 기호 중에서만 고른다
  const cands = token ? tmpls.filter((tm) => !tm.entry.sym && tm.canvas && tm.canvas.width / tm.canvas.height / cellRatio < 1.5) : tmpls;
  const IN = 0.16; // 테두리·격자선을 빼고 안쪽만 비교
  // 단 전체를 한 색으로 칠한 경우(무늬 단 강조): 그 색은 기호 뜻이 아니다 → 흰 바탕 칸으로 보고 비교 (분홍 칸 = M1R 같은 기호표와 헷갈리지 않게)
  const bgAt = (kk: number) => {
    const px = Math.round(B[kk] + (B[kk + 1] - B[kk]) * 0.14), py = Math.round((yTop + h * 0.14) * S - OY);
    const i = (py * img.width + px) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2]];
  };
  const myBg = bgAt(k);
  const tinted = Math.max(...myBg) - Math.min(...myBg) >= 8 && myBg[0] + myBg[1] + myBg[2] < 3 * 253;
  let rowBand = false;
  if (tinted && M >= 6) {
    let same = 0;
    for (let kk = 0; kk < M; kk++) { const c2 = bgAt(kk); if (Math.abs(c2[0] - myBg[0]) + Math.abs(c2[1] - myBg[1]) + Math.abs(c2[2] - myBg[2]) < 24) same++; }
    rowBand = same >= M * 0.8;
  }
  const plainBg = (f: Uint8ClampedArray) => {
    if (rowBand) for (let i = 0; i < f.length; i += 4) {
      // 바탕색에 가까운 칸만 흰색으로 (기호 획이 섞인 칸은 그 진하기만큼 남긴다)
      const d = Math.abs(f[i + 1] - myBg[0]) + Math.abs(f[i + 2] - myBg[1]) + Math.abs(f[i + 3] - myBg[2]);
      if (d < 30) { f[i + 1] = 255; f[i + 2] = 255; f[i + 3] = 255; }
    }
    return f;
  };
  /** 칸 cL..cR을 한 기호로 보고 기호표에서 가장 닮은 것 (빈 칸이면 undefined) */
  const match = (cL: number, cR: number): { e: LegendEntry; d: number; start: number; cells: number } | null | undefined => {
    const cells = cR - cL + 1;
    const W = 12 * cells, H = 12;
    const sx = B[cL], cw = B[cR + 1] - B[cL], chh = h * S;
    // 글자 칸(기호표엔 그림으로만 있는 '|' 등)은 그 글자를 칸 가운데에 그려서 비교 — 칸 안 위치와 상관없게
    const b = token ? features(glyphCell(token, cellRatio), 0, 0, 0, 0, W, H, true) : features(img, sx + lat.w * IN, yTop * S - OY + chh * IN, cw - 2 * lat.w * IN, chh * (1 - 2 * IN), W, H);
    // 한 칸 기호는 칸 안에서 조금 옆으로 그려진 것도 있다(줄 끝 칸 등): 좌우로 조금 옮긴 그림과도 비교해 가장 닮은 것
    plainBg(b);
    const bs = token || cells > 1 ? [b] : [b, ...[-0.1, 0.1].map((f) => plainBg(features(img, sx + lat.w * (IN + f), yTop * S - OY + chh * IN, cw - 2 * lat.w * IN, chh * (1 - 2 * IN), W, H)))];
    const score = (a2: Uint8ClampedArray) => Math.min(...bs.map((bb, j) => symbolScore(a2, bb, W, H) + 0.35 * symbolScore(a2, bb, W, H, 0) + (j ? 0.03 : 0)));
    // 격자선도 획도 없는 넓은 빈 곳(모양 낸 가장자리 바깥)은 칸이 아니다
    if (!token && cells > 1 && !b.some((v, i) => i % 4 === 0 && v > 0)) return undefined;
    // 교차뜨기 방향: 칸 가운데를 끊기지 않고 지나가는 선이 \\ 인가 / 인가
    const bigB = token ? null : features(img, sx + lat.w * IN, yTop * S - OY + chh * IN, cw - 2 * lat.w * IN, chh * (1 - 2 * IN), W * 2, H * 2);
    const dirB = bigB ? crossDir(bigB, W * 2, H * 2) : null;
    // 안뜨기 교차(PC)의 짧은 가로줄은 원본 픽셀에서 찾는다 (줄인 그림에선 사선과 섞여 놓친다)
    const dashB = !token && cells > 1 ? dashRaw(img, sx + lat.w * 0.1, yTop * S - OY, sx + cw - lat.w * 0.1, yTop * S - OY + chh) : null;
    let best: { e: LegendEntry; d: number; start: number; cells: number } | null = null;
    let bestTm: (typeof cands)[number] | null = null, second: { e: LegendEntry; d: number; start: number; cells: number; tm: (typeof cands)[number] } | null = null;
    for (const tm of cands) {
      if (!tm.canvas) continue;
      const tw = tm.canvas.width, th = tm.canvas.height;
      // 기호표 상자가 차트 칸 비율과 크게 다르면(1칸 기호를 3칸에 맞추는 등) 감점
      const want = tw / th / cellRatio;
      const a = features(tpix(tm.canvas), (tw * IN) / cells, th * IN, tw * (1 - (2 * IN) / cells), th * (1 - 2 * IN), W, H);
      const tk = `${cells}`;
      let tc = tmplDir.get(tm.canvas)?.[tk];
      if (!tc) {
        const bigA = features(tpix(tm.canvas), (tw * IN) / cells, th * IN, tw * (1 - (2 * IN) / cells), th * (1 - 2 * IN), W * 2, H * 2);
        tc = { dir: crossDir(bigA, W * 2, H * 2), dash: dashRaw(tpix(tm.canvas), (tw * 0.1) / cells, 0, tw - (tw * 0.1) / cells, th) };
        tmplDir.set(tm.canvas, { ...(tmplDir.get(tm.canvas) || {}), [tk]: tc });
      }
      const da = tc.dir;
      // 안뜨기 교차(PC)는 아래에 짧은 가로줄이 있다
      const dashPen = dashB != null && spanOf(tm.entry) != null && tc.dash !== dashB ? 0.25 : 0;
      const dirPen = dirB != null && da != null && Math.sign(da) !== Math.sign(dirB) ? 0.25 : 0;
      // 허용 오차 없는 비교를 조금 더해 좌우 대칭인 교차뜨기(LC/RC)를 가른다 (위로 지나가는 선은 끊기지 않음)
      // 두 단에 걸친 세로로 긴 기호(1단 WS·2단 RS를 한 V로 그린 걸러뜨기 등): 칸 하나는 그 위 반 또는 아래 반
      let shapeD = score(a), wantD = want;
      if (cells === 1 && want < 0.7 && want > 0.3) {
        for (const top of [true, false]) {
          const ah = features(tpix(tm.canvas), tw * IN, top ? th * IN * 0.5 : th * 0.5, tw * (1 - 2 * IN), th * 0.5 * (1 - IN), W, H);
          const dh = score(ah);
          if (dh < shapeD) { shapeD = dh; wantD = want * 2; }
        }
      }
      // 기호표 칸은 색칠(연두 M1L 등)인데 차트 칸은 흰색·회색이면 다른 기호 (회색 칠한 '—'를 M1LP로 보지 않게)
      const tb = tmplBg(tm.canvas);
      const sat = (c: number[]) => Math.max(...c) - Math.min(...c), greyFill = greyFillC;
      // 둘 다 회색으로 칠한 칸(감아코 칸)이면 조금 더 닮은 것으로 (칠한 칸의 고리 기호가 V·걸러뜨기와 헷갈리지 않게)
      const colPen = token ? 0 : sat(tb) >= 25 && sat(myBg) < 12 ? 0.2 : greyFill(tb) && (tb[0] + tb[1] + tb[2]) / 3 < 190 && greyFill(myBg) ? -0.1 : 0; // 기호표는 진한 회색 칠
      const d = colPen + shapeD + dirPen + dashPen + 0.08 * Math.abs(Math.log(Math.max(0.3, wantD) / cells)) + (!token && spanOf(tm.entry) != null && spanOf(tm.entry) !== cells ? 0.4 : 0) + (!token && cells > 1 && spanOf(tm.entry) == null && /[a-z]/i.test(tm.entry.sym) ? 0.25 : 0); // 여러 칸인데 글자 기호(L, R…)는 거의 아님 // 칸 수가 다른 교차뜨기는 아님
      if (!best || d < best.d) { second = best && bestTm ? { ...best, tm: bestTm } : second; best = { e: tm.entry, d, start: cL, cells }; bestTm = tm; }
      else if (!second || d < second.d) second = { e: tm.entry, d, start: cL, cells, tm };
    }
    // 여러 칸 상자 가운데 한 칸 기호를 그린 경우(두 칸 상자 안 O): 늘려 비교하면 O와 ↺가 거의 같아진다
    // → 가장 닮은 둘을 잉크가 있는 부분만 같은 크기로 잘라 다시 비교
    // 한 칸 기호도: 크게 그린 버블(●)이 기호표의 작은 ●보다 칠한 감아코 칸에 더 가깝게 나오는 일이 있다
    if (!token && best && bestTm && second && (cells > 1 ? second.d - best.d < 0.05 : best.d > 0.5 && second.d - best.d < 0.15 && !(greyFillC(myBg) && bestTm.canvas && greyFillC(tmplBg(bestTm.canvas)))) && spanOf(best.e) == null && spanOf(second.e) == null && bestTm.canvas && second.tm.canvas) {
      const N = 16;
      const inkBox = (im: ImageData, x0: number, y0: number, x1: number, y1: number) => {
        let bx0 = Infinity, by0 = Infinity, bx1 = -1, by1 = -1;
        for (let y = Math.max(0, Math.floor(y0)); y < Math.min(im.height, y1); y++)
          for (let x = Math.max(0, Math.floor(x0)); x < Math.min(im.width, x1); x++) {
            const i = (y * im.width + x) * 4;
            if (im.data[i] + im.data[i + 1] + im.data[i + 2] < 3 * 110) { if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
          }
        if (bx1 < 0) return null;
        const side = Math.max(bx1 - bx0, by1 - by0) + 1, cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
        return features(im, cx - side / 2, cy - side / 2, side, side, N, N);
      };
      const bb = inkBox(img, sx + lat.w * IN, yTop * S - OY + chh * IN, sx + cw - lat.w * IN, yTop * S - OY + chh * (1 - IN));
      const norm = (c: HTMLCanvasElement) => { const tp = tpix(c); const f = inkBox(tp, c.width * IN, c.height * IN, c.width * (1 - IN), c.height * (1 - IN)); return f && bb ? symbolScore(f, bb, N, N) : Infinity; };
      if (bb && norm(second.tm.canvas) < norm(bestTm.canvas) - 0.03) best = { e: second.e, d: best.d, start: cL, cells };
    }
    return best;
  };
  let best: { e: LegendEntry; d: number; start: number; cells: number } | null | undefined = match(cL, cR);
  if (best === undefined) return null;
  // 6칸 상자에 교차뜨기 둘이 붙어 그려진 경우(2/1 RPC + 2/1 LC): 반씩 나눠 맞춰 보고 더 닮았으면 누른 쪽 반
  const cells = cR - cL + 1;
  if (!token && best && cells === 6) {
    const half = cells / 2;
    const l = match(cL, cL + half - 1), r = match(cL + half, cR);
    // 하나의 3/3 교차는 사선이 가운데를 지나가고, 붙어 그린 두 기호는 가운데가 거의 비어 있다
    const xm = B[cL + half], bw = (B[cR + 1] - B[cL]) / cells * 0.12;
    const ya = Math.round((yTop + h * 0.12) * S), yb = Math.round((yTop + h * 0.88) * S);
    let rowsInk = 0;
    for (let yy = ya; yy < yb; yy++) {
      let hit = false;
      for (let xx = Math.round(xm - bw); xx <= xm + bw && !hit; xx++) { const i = (Math.round(yy - OY) * img.width + xx) * 4; if (img.data[i] + img.data[i + 1] + img.data[i + 2] < 3 * 150) hit = true; }
      if (hit) rowsInk++;
    }
    const centerEmpty = rowsInk / Math.max(1, yb - ya) < 0.15;
    if (centerEmpty && l && r && spanOf(l.e) === half && spanOf(r.e) === half && (l.d + r.d) / 2 < best.d - 0.03) best = k < cL + half ? l : r;
  }
  if (!best) return { ...out(token, null, true, rect), name: "기호표 그림을 찾지 못했어요" };
  const r2 = { x0: B[best.start] / S, x1: B[best.start + best.cells] / S, y0: yTop, y1: yTop + h };
  return out(token || best.e.sym, best.e, true, r2);
}


export type Guide = { y0: number; y1: number; x0: number; x1: number; st: RowStitch[] };
const guideCache = new Map<string, Promise<Guide | null>>();
/**
 * 차트 위 '고무단 가이드 라인': 맨 윗단 바로 위에 단 번호 없이 따로 그려진 한 줄 칸.
 * 칸마다 표시(|)가 있으면 겉, 비었으면 안 (안뜨기 기호 생략 표기). 표시가 가로줄(—)뿐이면 반대로 읽는다.
 * range(내 사이즈 범위, pt)가 있으면 그 안의 칸만. 결과는 뜨기 시작하는 쪽부터.
 */
export function readGuide(pdf: Pdf, page: number, bmp: Bitmap, range: [number, number] | null, fromLeft: boolean): Promise<Guide | null> {
  const ck = [page, bmp.charts.map((c) => `${c.x0},${c.a}`).join("|"), range?.map(Math.round).join("-"), fromLeft].join(":");
  let pr = guideCache.get(ck);
  if (!pr) {
    if (guideCache.size > 8) guideCache.clear();
    pr = findGuide(pdf, page, bmp, range, fromLeft).catch(() => null);
    guideCache.set(ck, pr);
  }
  return pr;
}

async function findGuide(pdf: Pdf, page: number, bmp: Bitmap, range: [number, number] | null, fromLeft: boolean): Promise<Guide | null> {
  if (!bmp.charts.length) return null;
  // 가장 위에 있는 차트의 맨 윗단
  const c = [...bmp.charts].sort((a, b) => rowY(a, a.nMax) - rowY(b, b.nMax))[0];
  const h = rowH(c);
  const top = rowY(c, c.nMax) - h / 2;
  const zy0 = Math.max(0, top - h * 6), zy1 = top + h * 0.2;
  const strip = await renderRegion(pdf, page, Math.max(bmp.scale, 26 / h), zy0, zy1);
  const S = strip.width / bmp.w;
  const img = pixels(strip);
  const at = (px: number, py: number) => { const i = (Math.round(py) * img.width + Math.round(px)) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
  const dark = (px: number, py: number) => {
    if (px < 0 || py < 0 || px >= img.width || py >= img.height) return false;
    const [r, g, b] = at(px, py);
    return r + g + b < 3 * 236 && Math.max(r, g, b) - Math.min(r, g, b) < 14;
  };
  const xa = (range ? range[0] : c.x0) * S, xb = (range ? range[1] : c.x1) * S;
  // 가로선: 차트 폭의 40% 넘게 이어지는 회색 줄
  const lines: number[] = [];
  for (let y = 0; y < img.height; y++) {
    let n = 0;
    for (let x = Math.floor(xa); x < xb; x++) if (dark(x, y)) n++;
    if (n / Math.max(1, xb - xa) >= 0.4) {
      if (lines.length && y - lines[lines.length - 1] <= 2) lines[lines.length - 1] = y;
      else lines.push(y);
    }
  }
  const topPx = (top - zy0) * S, hPx = h * S;
  // 차트 맨 윗단의 윗선이 아닌, 그 위쪽에서 단 높이만큼 떨어진 두 선 (차트에 가장 가까운 것)
  let best: [number, number] | null = null;
  for (let i = lines.length - 1; i > 0; i--) {
    const a = lines[i - 1], b = lines[i];
    if (b > topPx - hPx * 0.5) continue;
    if (b - a >= hPx * 0.6 && b - a <= hPx * 1.6) { best = [a, b]; break; }
  }
  if (!best) return null;
  const [ya, yb] = best;
  const gap = Math.max(2, Math.round(S * 0.9));
  const lum = (px: number, py: number) => { const v = at(px, py); return v[0] + v[1] + v[2]; };
  // 칸 경계선은 띠 위아래 선까지 닿는다 (칸 안의 | 표시는 닿지 않음)
  const reach = (px: number, py: number) => { for (let d = -1; d <= 1; d++) if (dark(px + d, py)) return true; return false; };
  const thin = (px: number, py: number) => dark(px, py) && lum(px, py) < Math.min(lum(px - gap, py), lum(px + gap, py)) - 20 && reach(px, ya + 2) && reach(px, yb - 2);
  const lat = gridLattice(thin, xa - hPx, xb + hPx, ya + 2, yb - 1);
  if (!lat) return null;
  let B = boundaries(lat.xs, lat.w);
  // 내 사이즈 범위·차트 폭 안 칸만
  B = B.filter((x) => x >= xa - lat.w * 0.4 && x <= xb + lat.w * 0.4);
  if (B.length < 3) return null;
  // 칸마다 안쪽 잉크 모양: 세로 막대 / 가로 막대 / 그 밖
  const cells: ("v" | "h" | "o" | "")[] = [];
  for (let k = 0; k < B.length - 1; k++) {
    const x0 = B[k] + (B[k + 1] - B[k]) * 0.2, x1 = B[k + 1] - (B[k + 1] - B[k]) * 0.2;
    const y0 = ya + (yb - ya) * 0.15, y1 = yb - (yb - ya) * 0.15;
    let mx = Infinity, Mx = -Infinity, my = Infinity, My = -Infinity, n = 0;
    for (let y = Math.floor(y0); y <= y1; y++)
      for (let x = Math.floor(x0); x <= x1; x++) {
        const [r, g, b] = at(x, y);
        if (r + g + b < 3 * 150) { n++; if (x < mx) mx = x; if (x > Mx) Mx = x; if (y < my) my = y; if (y > My) My = y; }
      }
    if (n < 2) { cells.push(""); continue; }
    const w = Mx - mx + 1, hh = My - my + 1;
    cells.push(hh >= w * 2.5 ? "v" : w >= hh * 2.5 ? "h" : "o");
  }
  const marks = cells.filter((x) => x).length;
  if (!marks) return null; // 빈 줄은 가이드가 아님
  if (cells.filter((x) => x === "o").length > marks * 0.1) return null; // 다른 기호가 섞이면 고무단 가이드가 아님 (옆 차트의 단 등)
  const purlBar = cells.includes("h") && !cells.includes("v");
  const st: RowStitch[] = cells.map((t, k) => {
    const x0 = B[k] / S, x1 = B[k + 1] / S;
    if (t === "v" || (t === "" && purlBar)) return { name: "겉뜨기", sym: "|", cells: 1, x0, x1 };
    if (t === "" || t === "h") return { name: "안뜨기", sym: "-", cells: 1, x0, x1 };
    return { name: "", sym: "?", cells: 1, x0, x1 };
  });
  if (!fromLeft) st.reverse();
  return { y0: zy0 + ya / S, y1: zy0 + yb / S, x0: B[0] / S, x1: B[B.length - 1] / S, st };
}

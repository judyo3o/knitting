/**
 * 차트 기호 → 기법 이름
 *  1) 글자 기호(｜, SSK, k2tog, 감아코…)는 PDF 글자 레이어에서 찾아 기호표 항목과 맞춘다
 *  2) 그림 기호(교차뜨기 선, 빈칸…)는 격자선으로 칸을 찾고 기호표의 기호 그림과 비교 (추정)
 */
import { LEGEND_RE, type TItem } from "./pdfgeom";

export type Box = { x0: number; y0: number; x1: number; y1: number };
export type LegendEntry = { sym: string; name: string; cy: number; area: Box; abbr?: boolean }; // abbr: '약어 = 뜻' 목록(그림 기호 아님)

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "").replace(/[‐-―−]/g, "-");

/** 기호표 영역의 글자로 [기호 글자, 이름] 목록을 만든다 (기호가 그림이면 sym = "") */
export function legendEntries(items: TItem[], lg: Box): LegendEntry[] {
  const its = items
    .filter((i) => i.str.trim() && i.x >= lg.x0 - 2 && i.x <= lg.x1 && i.y >= lg.y0 && i.y <= lg.y1 + 2 && !LEGEND_RE.test(i.str))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  type Line = { y: number; h: number; items: TItem[] };
  const lines: Line[] = [];
  for (const it of its) {
    const l = lines[lines.length - 1];
    if (l && Math.abs(l.y - it.y) < Math.max(2, Math.min(l.h, it.h) * 0.5)) l.items.push(it);
    else lines.push({ y: it.y, h: it.h, items: [it] });
  }
  // 약어표("K2tog = Knit next 2 stitches together"가 여러 단으로)면 따로 읽는다
  const eqLines = lines.filter((l) => l.items.some((i) => /=/.test(i.str))).length;
  if (lines.length >= 3 && eqLines / lines.length >= 0.4) return abbrEntries(lines);
  // 이름 열의 x: 줄마다 가장 큰 간격 뒤 (또는 줄 시작이 오른쪽이면 그 자리)의 최빈값
  const w = lg.x1 - lg.x0;
  const votes = new Map<number, number>();
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    let best = -1, gap = 0;
    for (let k = 1; k < l.items.length; k++) {
      const g = l.items[k].x - (l.items[k - 1].x + l.items[k - 1].w);
      if (g > gap) { gap = g; best = k; }
    }
    const x = gap >= 10 ? l.items[best].x : l.items[0].x - lg.x0 > w * 0.2 ? l.items[0].x : null;
    if (x == null) continue;
    const b = Math.round(x / 4) * 4;
    votes.set(b, (votes.get(b) || 0) + 1);
  }
  const nameX = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? lg.x0 + w * 0.4;
  const out: LegendEntry[] = [];
  let prev: (LegendEntry & { y: number; h: number }) | null = null;
  let noteY: number | null = null;
  for (const l of lines) {
    const sym = l.items.filter((i) => i.x + i.w <= nameX - 2).map((i) => i.str).join(" ").trim();
    const name = l.items.filter((i) => i.x + i.w > nameX - 2).map((i) => i.str).join(" ").replace(/\s+/g, " ").trim();
    if (!name && !sym) continue;
    if (!sym && /^\d{1,3}$/.test(name)) continue; // 쪽 번호
    // 기호표 위아래 안내문("⚠ 차트에서 제시된 …", "- 차트는 겉면 기준 …")은 기호가 아니다
    if (/^[⚠※*•·\-–]$/.test(sym) || (!sym && /^[-–•※*]\s/.test(name)) || /^⚠/.test(name)) { prev = null; noteY = l.y; continue; }
    if (!sym && noteY != null && l.y - noteY < l.h * 1.9) { noteY = l.y; continue; } // 안내문 다음 줄
    noteY = null;
    // 이름이 두 줄로 넘어간 경우
    if (!sym && prev && l.y - prev.y < l.h * 1.9) {
      prev.name += " " + name;
      prev.y = l.y;
      continue;
    }
    const e = { sym, name: name || sym, cy: l.y - l.h * 0.35, area: { x0: lg.x0, x1: nameX - 3, y0: 0, y1: 0 }, y: l.y, h: l.h };
    out.push(e);
    prev = e;
  }
  // 세로 범위: 이웃 항목과의 중간까지
  out.forEach((e, i) => {
    const up = i > 0 ? (out[i - 1].cy + e.cy) / 2 : e.cy - 12;
    const dn = i < out.length - 1 ? (out[i + 1].cy + e.cy) / 2 : e.cy + 12;
    e.area.y0 = Math.max(up, e.cy - 16);
    e.area.y1 = Math.min(dn, e.cy + 16);
  });
  return out.map(({ sym, name, cy, area }) => ({ sym, name: cleanBroken(name), cy, area }));
}

/**
 * 글꼴 대응표가 빠져 '�'로 나온 글자 정리: 한글 사이 띄어쓰기는 빈칸으로, 흔한 뜨개 약어의 숫자는 되살린다
 * (M�L → M1L, K�tog → K2tog, 1/1RC 등). 알 수 없는 숫자는 그대로 둔다.
 */
export function cleanBroken(s: string): string {
  if (!s.includes("\uFFFD")) return s;
  return s
    .replace(/\bM\uFFFD(LP|RP|L|R)\b/g, "M1$1")
    .replace(/Make \uFFFD/g, "Make 1")
    .replace(/\b([KP])\uFFFDtog\b/g, "$12tog")
    .replace(/(Knit|Purl) \uFFFD Stitches/g, "$1 2 Stitches")
    .replace(/\uFFFD코(\s|\uFFFD)?(왼코|오른코)/g, "2코 $2")
    .replace(/\uFFFD\/\uFFFD\s*(RC|LC|RPC|LPC)/g, "1/1$1")
    .replace(/\(Slip \uFFFD\)/g, "(Slip 1)")
    .replace(/(?<=[가-힣)\]])\uFFFD(?=[가-힣(\[A-Za-z])|(?<=[가-힣A-Za-z])\uFFFD(?=[가-힣])/g, " ");
}

/** 차트 칸의 글자 → 기호표 항목 (기호 글자 일치 > 기호 낱말 일치 > 이름에 포함) */
export function matchToken(token: string, entries: LegendEntry[]): LegendEntry | null {
  const t = norm(token);
  if (!t) return null;
  return (
    entries.find((e) => e.sym && norm(e.sym) === t) ||
    entries.find((e) => e.sym && norm(e.sym).split(/[\/,]/).includes(t)) ||
    entries.find((e) => e.name && new RegExp(`\\(${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)|(^|[\\s-])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[\\s)])`, "i").test(e.name.toLowerCase())) ||
    entries.find((e) => norm(e.name).includes(t) && t.length >= 2) ||
    null
  );
}

/** 누른 점(pt)에 있는 글자 항목 (축 숫자 제외) */
export function textAt(items: TItem[], x: number, y: number, pad = 1.5): TItem | null {
  const hits = items.filter((i) => i.str.trim() && !/^\s*\d{1,3}\s*$/.test(i.str) && x >= i.x - pad && x <= i.x + i.w + pad && y >= i.y - i.h - pad && y <= i.y + pad);
  if (!hits.length) return null;
  return hits.sort((a, b) => Math.abs(a.x + a.w / 2 - x) - Math.abs(b.x + b.w / 2 - x))[0];
}

/**
 * 격자선 찾기: 여러 단에 걸쳐 거의 끊기지 않는 세로 진한 열 → 칸 너비(최빈 간격)와 위치(최빈 나머지).
 * 겉뜨기 '|'처럼 칸 가운데의 세로 획은 위치가 반 칸 어긋나 소수라 걸러진다.
 */
/**
 * expect: 코 번호 축에서 아는 칸 너비·경계 위치(px). 칸 안 세로 기호(겉뜨기 '|')까지 격자선으로 잡혀
 * 칸이 반 폭으로 나뉘면, 이 너비로 되돌리고 경계 위치에 맞는 선만 남긴다.
 */
export function gridLattice(dark: (x: number, y: number) => boolean, xA: number, xB: number, yA: number, yB: number, expect: { w: number; edge: number } | null = null): { w: number; off: number; xs: number[] } | null {
  const cols: number[] = [];
  const H = Math.max(1, yB - yA);
  for (let x = Math.floor(xA); x <= xB; x++) {
    let n = 0;
    for (let y = Math.floor(yA); y < yB; y++) if (dark(x, y)) n++;
    if (n / H >= 0.6) cols.push(x);
  }
  const xs: number[] = [];
  for (const x of cols) {
    if (xs.length && x - xs[xs.length - 1] <= 1.5) xs[xs.length - 1] = (xs[xs.length - 1] + x) / 2;
    else xs.push(x);
  }
  if (xs.length < 3) return null;
  const diffs = xs.slice(1).map((x, i) => x - xs[i]).filter((d) => d > 3);
  const bucket = new Map<number, number[]>();
  for (const d of diffs) {
    const k = Math.round(d);
    let hit = [...bucket.keys()].find((b) => Math.abs(b - k) <= 1);
    if (hit == null) bucket.set((hit = k), []);
    bucket.get(hit)!.push(d);
  }
  const top = [...bucket.values()].sort((a, b) => b.length - a.length)[0];
  if (!top || top.length < 2) return null;
  let w = top.reduce((s, d) => s + d, 0) / top.length;
  let fixedOff: number | null = null;
  if (expect && expect.w > 4) {
    const k = Math.round(expect.w / w);
    if (k >= 2 && k <= 3 && Math.abs(expect.w / w - k) < 0.15) { w = expect.w; fixedOff = ((expect.edge % w) + w) % w; }
  }
  const offs = xs.map((x) => ((x % w) + w) % w);
  let bestOff = fixedOff ?? offs[0], bestN = 0;
  if (fixedOff != null) {
    // 코 번호에서 잡은 경계는 근사값: 그 근처(칸 폭 25% 안)에서 실제로 찾은 선들의 평균 위치로 맞춘다
    const dif = offs.map((o) => { let d = o - fixedOff!; if (d > w / 2) d -= w; if (d < -w / 2) d += w; return d; }).filter((d) => Math.abs(d) < w * 0.25);
    if (dif.length) bestOff = (((fixedOff + dif.reduce((a, b) => a + b, 0) / dif.length) % w) + w) % w;
    bestN = Infinity;
  }
  for (const o of offs) {
    const n = offs.filter((v) => Math.min(Math.abs(v - o), w - Math.abs(v - o)) < Math.max(1, w * 0.12)).length;
    if (n > bestN) { bestN = n; bestOff = o; }
  }
  return { w, off: bestOff, xs: xs.filter((x) => { const v = ((x % w) + w) % w; return Math.min(Math.abs(v - bestOff), w - Math.abs(v - bestOff)) < Math.max(1, w * 0.12); }) };
}

/**
 * 모양 비교 0~1: 획(잉크) 칸마다 상대 그림의 ±tol 안에 획이 있는지 → 짝 없는 획 수 / 전체 획 수.
 * 획 굵기·위치가 조금 달라도 같은 모양이면 0에 가깝고, 빈칸과 획 칸은 1. 색은 따로 평균 차이.
 */
export function symbolScore(a: Uint8ClampedArray, b: Uint8ClampedArray, W: number, H: number, tol = 1): number {
  const ink = (m: Uint8ClampedArray, x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && m[(y * W + x) * 4] > 0;
  const near = (m: Uint8ClampedArray, x: number, y: number) => {
    for (let dy = -tol; dy <= tol; dy++) for (let dx = -tol - 1; dx <= tol + 1; dx++) if (ink(m, x + dx, y + dy)) return true;
    return false;
  };
  let inkA = 0, inkB = 0, un = 0, col = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (a[i]) { inkA++; if (!near(b, x, y)) un++; }
      if (b[i]) { inkB++; if (!near(a, x, y)) un++; }
      col += (Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3])) / (3 * 255);
    }
  const shape = un / (inkA + inkB + 1);
  return shape * 0.75 + (col / (W * H)) * 1.5;
}

/** 위치가 한 칸쯤 어긋나도 되게: 가로·세로 ±1 밀어 본 것 중 가장 작은 차이 */
export function shiftDiff(a: Uint8ClampedArray, b: Uint8ClampedArray, W: number, H: number): number {
  let best = Infinity;
  for (const dx of [-1, 0, 1])
    for (const dy of [-1, 0, 1]) {
      let s = 0, n = 0;
      for (let y = Math.max(0, dy); y < Math.min(H, H + dy); y++)
        for (let x = Math.max(0, dx); x < Math.min(W, W + dx); x++) {
          const i = (y * W + x) * 4, j = ((y - dy) * W + (x - dx)) * 4;
          s += 2 * Math.abs(a[i] - b[j]) + (Math.abs(a[i + 1] - b[j + 1]) + Math.abs(a[i + 2] - b[j + 2]) + Math.abs(a[i + 3] - b[j + 3])) / 3;
          n++;
        }
      const d = s / (n * 3 * 255) + (dx || dy ? 0.002 : 0);
      if (d < best) best = d;
    }
  return best;
}

/** 두 특징 배열의 차이 0~1 (작을수록 비슷). [진하기×2, 평균색] */
export function imageDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let s = 0;
  for (let i = 0; i < a.length; i += 4) s += 2 * Math.abs(a[i] - b[i]) + (Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3])) / 3;
  return s / ((a.length / 4) * 3 * 255);
}

/** 글자 레이어가 깨진 이름인가 (ToUnicode 없는 글꼴: 한글 음절·ASCII가 아닌 낯선 글자가 많음) */
export function unreadable(s: string): boolean {
  const chars = [...s.replace(/\s/g, "")];
  if (!chars.length) return false;
  const ok = chars.filter((c) => /[\u0020-\u007e\uac00-\ud7a3\u00b7·–—~×]/.test(c)).length;
  return ok / chars.length < 0.7;
}

/** 찾은 격자선(xs)으로 칸 경계 목록: 빠진 선은 칸 너비로 채운다 (계산값이 아니라 실제 선 위치를 쓰려고) */
export function boundaries(xs: number[], w: number): number[] {
  const s = [...xs].sort((a, b) => a - b);
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (i > 0) {
      const gap = s[i] - s[i - 1];
      const m = Math.round(gap / w);
      for (let k = 1; k < m; k++) out.push(s[i - 1] + (gap * k) / m);
    }
    out.push(s[i]);
  }
  return out;
}

export type RowStitch = { name: string; sym: string; cells: number; yarn?: boolean; x0?: number; x1?: number }; // yarn: 배색 칸 (name = 색 기호) · x0/x1: 차트 위 칸 범위(pt)
/** 읽은 칸 → 서술 ("겉2, 안2, 2/2 LC, …"). 안면에서 뜨면 겉↔안을 바꾼다 */
/** 안면(WS) 단에서 뜨는 늘림: 차트는 겉면 모양이라 M1L(겉면에서 왼쪽으로 기우는 겉코)은 안면에서 M1LP로 뜬다 (반대도) */
export function wsIncrease(sym: string): string | null {
  const m = sym.trim().match(/^M1\s*(L|R)(P?)$/i);
  if (!m) return null;
  return "M1" + m[1].toUpperCase() + (m[2] ? "" : "P");
}

export function rowText(st: RowStitch[], ws: boolean): string {
  const label = (x: RowStitch) => { const l = label0(x); return (ws && wsIncrease(l)) || l; };
  const label0 = (x: RowStitch) => {
    if (x.yarn) return "\u0001" + x.name; // 배색: 색 기호로 묶는다
    let nm = x.name.replace(/\s+/g, " ").trim();
    if (/^겉뜨기$/.test(nm) || (!nm && /^[|ㅣ]$/.test(x.sym))) return ws ? "안" : "겉";
    if (/^안뜨기$/.test(nm) || /^(?:—|-|ㅡ)$/.test(x.sym)) return ws ? "겉" : "안";
    if (!nm) return x.sym || "?";
    // 기호표 긴 설명("K [Knit] : 겉면에서 겉뜨기, 안면에서 안뜨기")도 짧은 말로
    if (/^K\s*\[Knit\]|^Knit\b|^K\s*:/i.test(nm)) return ws ? "안" : "겉";
    if (/^P\s*\[Purl\]|^Purl\b|^P\s*:/i.test(nm)) return ws ? "겉" : "안";
    // 면마다 뜨는 법이 다른 기호: 이 단 면 쪽 설명만
    const sm = sideMeaning(nm, ws ? "WS" : "RS");
    if (sm) {
      if (/걸러\s*뜨기|slip/i.test(sm)) return /뒤에/.test(sm) ? "sl1 wyib" : /앞에/.test(sm) ? "sl1 wyif" : "sl1";
      if (/안뜨기|purl/i.test(sm)) return "안";
      if (/겉뜨기|knit/i.test(sm)) return "겉";
      nm = sm;
    }
    // "(RS) 실을 뒤에 두고 걸러뜨기"처럼 면 표시만 붙은 걸러뜨기
    if (/걸러\s*뜨기/.test(nm) && !/겉뜨기|안뜨기/.test(nm.replace(/걸러\s*뜨기/g, ""))) return /뒤에/.test(nm) ? "sl1 wyib" : /앞에/.test(nm) ? "sl1 wyif" : "sl1";
    const lead = nm.match(/^([A-Za-z0-9/]{1,8})\s*(?:\[|:)/)?.[1];
    if (lead && !/^(RS|WS)$/.test(lead)) return lead === "Sl" ? (/뒤에|wyib/i.test(nm) ? "sl1 wyib" : /앞에|wyif/i.test(nm) ? "sl1 wyif" : "sl1") : lead;
    const ko: [RegExp, string][] = [[/^Turn\b/i, "턴"], [/^Bobble\b/i, "버블"], [/Lateral Braid|가로선/i, "가로선 스티치"], [/Backward Loop|감아코/i, "감아코"], [/^Double Stitch\b/i, "DS"]];
    for (const [re, w] of ko) if (re.test(nm)) return w;
    // "오른코 위 2코 교차뜨기 - 2/2 LC" → "2/2 LC", "[K2tog] 왼코…" → 기호 약어
    const ab = nm.match(/[-–]\s*(\d\/\d\s*[A-Z]+)\s*$/) || nm.match(/\b(\d\/\d\s*[A-Z]{2,4})\b/);
    if (ab) return ab[1];
    if (x.sym && x.sym.length <= 12) return x.sym;
    return nm.length > 16 ? nm.slice(0, 16) + "…" : nm;
  };
  const parts: string[] = [];
  let prev = "", cnt = 0;
  const flush = () => {
    if (!cnt) return;
    parts.push(prev.startsWith("\u0001") ? `${prev.slice(1)} ${cnt}코` : prev === "겉" || prev === "안" ? prev + cnt : cnt > 1 ? `${prev} ×${cnt}` : prev);
  };
  for (const x of st) {
    const l = label(x);
    if (l === prev) cnt++;
    else { flush(); prev = l; cnt = 1; }
  }
  flush();
  // 같은 두 묶음이 3번 넘게 되풀이되면 "(겉1, 안1) 5번 반복"처럼 (도안 표기와 같게)
  const out: string[] = [];
  for (let i = 0; i < parts.length; ) {
    let rep = 1;
    while (i + 2 * rep + 1 < parts.length && parts[i + 2 * rep] === parts[i] && parts[i + 2 * rep + 1] === parts[i + 1]) rep++;
    if (rep >= 3 && parts[i] !== parts[i + 1]) { out.push(`(${parts[i]}, ${parts[i + 1]}) ${rep}번 반복`); i += 2 * rep; }
    else out.push(parts[i++]);
  }
  return out.join(", ");
}


/** 약어표: 줄마다 큰 간격에서 단을 나누고 "약어 = 뜻"으로. '='가 없는 조각은 같은 단 앞 항목의 이어지는 설명 */
function abbrEntries(lines: { y: number; h: number; items: TItem[] }[]): LegendEntry[] {
  const out: (LegendEntry & { col: number })[] = [];
  const cols: number[] = [];
  const colOf = (x: number) => { let k = cols.findIndex((c) => Math.abs(c - x) < 30); if (k < 0) { cols.push(x); k = cols.length - 1; } return k; };
  for (const l of lines) {
    const its = [...l.items].sort((a, b) => a.x - b.x);
    const segs: { x: number; t: string }[] = [];
    let end = -Infinity;
    for (const it of its) {
      if (segs.length && it.x - end < Math.max(8, l.h * 1.2)) segs[segs.length - 1].t += (/\s$/.test(segs[segs.length - 1].t) ? "" : " ") + it.str;
      else segs.push({ x: it.x, t: it.str });
      end = it.x + it.w;
    }
    for (const sg of segs) {
      const t = sg.t.replace(/\s+/g, " ").trim();
      if (!t) continue;
      const m = t.match(/^(.{1,16}?)\s*=\s*(.+)$/);
      const col = colOf(sg.x);
      if (m) out.push({ sym: m[1].trim(), name: m[2].trim(), cy: l.y, area: { x0: sg.x, x1: sg.x, y0: l.y, y1: l.y }, abbr: true, col });
      else { const prev = [...out].reverse().find((e) => e.col === col); if (prev) prev.name += " " + t; }
    }
  }
  return out.map(({ col: _c, ...e }) => e);
}

/**
 * 뜨기 시작하는 쪽에서 count코를 뜬 자리의 x (pt): 읽은 칸들을 순서대로 세어 그 칸의 끝 경계.
 * 모아뜨기처럼 한 칸이 여러 코를 쓰는 기호는 칸 하나로 센다 (대략).
 */
export function stitchEdgeX(st: RowStitch[], count: number, fromLeft: boolean): number | null {
  let acc = 0;
  for (const x of st) {
    if (x.x0 == null || x.x1 == null) continue;
    acc += x.cells;
    if (acc >= count) return fromLeft ? x.x1 : x.x0;
  }
  const last = [...st].reverse().find((x) => x.x0 != null);
  return last ? (fromLeft ? last.x1! : last.x0!) : null;
}

/**
 * 면에 따라 뜨는 법이 다른 기호 설명에서 이 단 쪽 설명만 고른다.
 * 예: "1단(WS) = 안면에서 안뜨기 (Purl), 2단(RS) = 겉면에서 … 걸러뜨기" · "(RS) 겉뜨기 / (WS) 안뜨기"
 * 두 면이 다 나오지 않으면 null
 */
export function sideMeaning(name: string, side: "RS" | "WS"): string | null {
  const re = /(?:\d+\s*단\s*)?[([]?\s*\b(RS|WS)\b\s*[)\]]?\s*(?:[=:：]\s*)?/g;
  const ms = [...name.matchAll(re)];
  if (!ms.some((m) => m[1] === "RS") || !ms.some((m) => m[1] === "WS")) return null;
  for (let k = 0; k < ms.length; k++) {
    if (ms[k][1] !== side) continue;
    const from = ms[k].index! + ms[k][0].length;
    const to = k + 1 < ms.length ? ms[k + 1].index! : name.length;
    const seg = name.slice(from, to).replace(/^[\s,/;·|]+|[\s,/;·|]+$/g, "");
    if (seg) return seg;
  }
  return null;
}

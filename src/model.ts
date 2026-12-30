import { rowGaugeFor } from "./period";
import { swatchFromLabel } from "./gauge";
import { MAX_LOG, SESSION_GAP_MS } from "./config";
import type { AiSection, Pattern, Rep, Row, SecInfo, Side } from "./types";

export const int = (v: unknown): number => {
  const n = parseInt(String(v), 10);
  return Number.isFinite(n) ? n : 0;
};
export const str = (v: unknown): string => (v == null ? "" : String(v).trim());
export const flip = (s: Side): Side => (s === "RS" ? "WS" : "RS");
const normSide = (v: unknown): Side | null => {
  const s = str(v).toUpperCase();
  return s === "RS" || s === "WS" ? s : null;
};
export const key = (s: string, n: number) => `${s}#${n}`;
const isSwatch = (name: string) => /스와치|swatch|게이지/i.test(name);

/** 같은 이름의 파트는 하나로 합친다 (배치 사이에 파트가 이어질 때). 스와치는 맨 앞. */
export function mergeSections(base: AiSection[], add: AiSection[] | undefined): AiSection[] {
  const res = base.map((s) => ({ ...s, rows: [...s.rows] }));
  for (const s of add || []) {
    if (!s || !Array.isArray(s.rows)) continue;
    const name = str(s.name) || "도안";
    const hit = res.find((x) => str(x.name) === name);
    if (hit) {
      hit.rows.push(...s.rows);
      if (hit.chart == null && s.chart != null) hit.chart = s.chart;
      if (s.round) hit.round = true;
    } else res.push({ name, chart: s.chart ?? null, round: !!s.round, rows: [...s.rows] });
  }
  const sw = res.filter((s) => isSwatch(s.name));
  return [...sw, ...res.filter((s) => !isSwatch(s.name))];
}

/** Claude 결과 → 단마다 펼친 Row[] + 파트 정보 (§2) */
export function expand(sections: AiSection[]): { rows: Row[]; secs: Record<string, SecInfo> } {
  const rows: Row[] = [];
  const secs: Record<string, SecInfo> = {};
  for (const sec of sections || []) {
    const name = str(sec?.name) || "도안";
    const secCh = int(sec.chart) || null;
    const byN = new Map<number, Row>();
    for (const r of sec.rows || []) {
      const a = int(r.from);
      let b = int(r.to) || a;
      if (a < 1) continue;
      if (b < a) b = a;
      if (b - a > 400) b = a + 400;
      const text = str(r.text);
      for (let n = a; n <= b; n++) {
        const row: Row = {
          s: name,
          n,
          t: text,
          st: n === b ? str(r.stitches) || null : null,
          side: a === b ? normSide(r.side) : null,
          pg: int(r.page) || null,
          ch: int(r.chart) || secCh,
          span: a !== b ? [a, b] : null,
          ...(Array.isArray(r.colors) && r.colors.length ? { co: r.colors.map(str).filter(Boolean) } : {}),
        };
        const prev = byN.get(n);
        if (prev) {
          prev.t = prev.t && text && prev.t !== text ? prev.t + "\n" + text : prev.t || text;
          prev.st = prev.st || row.st;
          prev.ch = prev.ch || row.ch;
          prev.side = prev.side || row.side;
          prev.pg = prev.pg || row.pg;
          if (row.co) prev.co = [...new Set([...(prev.co || []), ...row.co])];
        } else byN.set(n, row);
      }
    }
    const list = [...byN.values()].sort((x, y) => x.n - y.n);
    const info: SecInfo = secs[name] || {};
    info.ch = info.ch ?? secCh;
    info.round = info.round || !!sec.round;
    secs[name] = info;
    // 같은 이름 파트가 두 번 나오면(드묾) 기존 rows에 섞는다
    const existing = rows.filter((x) => x.s === name);
    if (existing.length) {
      const have = new Set(existing.map((x) => x.n));
      rows.push(...list.filter((x) => !have.has(x.n)));
    } else rows.push(...list);
  }
  // 파트별로 모아 정렬 (도안 순서 유지)
  const order = [...new Set(rows.map((r) => r.s))];
  const sorted = order.flatMap((s) => rows.filter((r) => r.s === s).sort((a, b) => a.n - b.n));
  for (const s of order) {
    const list = sorted.filter((r) => r.s === s);
    markStart(list);
    secs[s].odd = inferOdd(list);
  }
  return { rows: sorted, secs };
}

/** "코잡기가 1단", "cast-on counts as row 1" */
export const CAST_ON_ROW1 = /코\s*잡기(?:가|는)?\s*1\s*단|기초코(?:가|는)?\s*1\s*단|cast[- ]?on\s+(?:counts?\s+as|is)\s+(?:row|rnd|round)\s*1/i;
/** "2단 안면부터", "2단(WS)부터", "row 2 (WS)" → 그 단의 면 */
const START_SIDE = /(\d{1,3})\s*단\s*(?:은|는|이|가)?\s*\(?\s*(안면|겉면|WS|RS)\s*\)?\s*(?:부터|에서|으로)?|(?:row|rnd)\s*(\d{1,3})\s*\(?\s*(WS|RS)\b/i;

/** "준비: …코줍기" 줄 다음에 그 단에서 뜨는 지시("모든 코 안뜨기")가 있으면 줍기는 준비이고 이 단은 뜨는 1단이다 */
export function prepThenKnit(t: string): boolean {
  const ls = (t || "").split("\n").map((l) => l.trim()).filter(Boolean);
  return /^준비/.test(ls[0] || "") && ls.slice(1).some((l) => /^(?:모든\s*코|끝까지)\s*(?:를\s*)?(?:겉뜨기|안뜨기)|(?:^|[\s,(])(?:겉|안)\s*\d|\b[kp]\d\b|차트대로/i.test(l));
}

/** 파트 서술에서 코잡기 단·시작 면을 읽어 표시한다 (차트의 ← → 방향과 같게) */
export function markStart(list: Row[]) {
  const first = list[0];
  if (!first) return;
  const text = list.slice(0, 3).map((r) => r.t).join(" ");
  if (first.n === 1 && CAST_ON_ROW1.test(text)) first.castOn = true;
  // 코줍기로 시작하는 파트: 1단 서술이 코줍기뿐(코 지시 없음)이면 코줍기 자체가 1단 (차트 1단도 코줍기 표시)
  if (first.n === 1 && /코를?\s*줍|코\s*줍기|주워|감아\s*코|pick\s*up|cast\s*on/i.test(first.t) && !/(?:겉|안)\s*\d|\b[kp]\d|겉뜨기\s*\d|안뜨기\s*\d/i.test(first.t) && !prepThenKnit(first.t)) first.castOn = true;
  const m = text.match(START_SIDE);
  if (m) {
    const n = +(m[1] || m[3]);
    const side = /안면|WS/i.test(m[2] || m[4]) ? "WS" : "RS";
    const r = list.find((x) => x.n === n);
    if (r && !r.side) r.side = side;
  }
}

/** 파트 안에서 side가 적힌 첫 단으로 "홀수단 = RS/WS"를 정한다. 없으면 RS. */
export function inferOdd(partRows: Row[]): Side {
  const r = partRows.find((x) => x.side);
  if (!r || !r.side) return "RS";
  return r.n % 2 === 1 ? r.side : flip(r.side);
}

/** rows → sections (페이지를 더 읽어 붙일 때 다시 병합하려고) */
export function toSections(rows: Row[], secs: Record<string, SecInfo>): AiSection[] {
  const out: AiSection[] = [];
  for (const r of rows) {
    let s = out.find((x) => x.name === r.s);
    if (!s) {
      s = { name: r.s, chart: secs[r.s]?.ch ?? null, round: !!secs[r.s]?.round, rows: [] };
      out.push(s);
    }
    s.rows.push({ from: r.n, to: r.n, text: r.t, stitches: r.st, side: r.side, page: r.pg, chart: r.ch, colors: r.co || null });
  }
  return out;
}

/* ---------- 파트 / 현재 단 ---------- */

export const partNames = (p: Pattern) => [...new Set(p.rows.map((r) => r.s))];
export const partRows = (p: Pattern, s: string) => p.rows.filter((r) => r.s === s);

export function currentTab(p: Pattern): string {
  const names = partNames(p);
  return names.includes(p.tab) ? p.tab : names[0] || "";
}

export function currentRow(p: Pattern, s = currentTab(p)): Row | null {
  const list = partRows(p, s);
  if (!list.length) return null;
  const n = p.pos[s];
  return list.find((r) => r.n === n) || list[0];
}

/** 지금 단의 면. 원통이면 항상 RS, side가 적혀 있으면 그것, 아니면 홀짝 + odd */
export function sideOf(p: Pattern, r: Row): Side {
  const info = p.secs[r.s] || {};
  if (info.round) return "RS";
  if (r.side) return r.side;
  const odd = info.odd || "RS";
  return r.n % 2 === 1 ? odd : flip(odd);
}

export function directionText(p: Pattern, r: Row): string {
  if (p.secs[r.s]?.round) return "← 원통: 오른쪽부터";
  return sideOf(p, r) === "RS" ? "← 오른쪽에서 왼쪽" : "→ 왼쪽에서 오른쪽 · 기호 반대로";
}

export function partProgress(p: Pattern, s: string) {
  const list = partRows(p, s).filter((r) => !isSkipped(p, s, r.n));
  const rp = repOf(p, s);
  const extra = rp && rp.times > 0 ? rp.times * (rp.to - rp.from + 1) : 0;
  const done = list.filter((r) => p.done[key(s, r.n)]).length + repExtraDone(p, s);
  return { done: Math.min(done, list.length + extra), total: list.length + extra, finished: !!p.fin[s] };
}

/* ---------- 기장 조절 구간 (한 번 더 뜨기 · 빼기) ---------- */
/** 파트의 기장 조절 구간 (단 번호가 실제로 있을 때만) */
export function repOf(p: Pattern, s: string) {
  const r = p.rep?.[s];
  if (!r || !r.times || r.from > r.to) return null;
  const ns = partRows(p, s).map((x) => x.n);
  return ns.includes(r.from) && ns.includes(r.to) ? r : null;
}
/** 빼기로 정한 구간의 단인가 */
export const isSkipped = (p: Pattern, s: string, n: number) => { const r = repOf(p, s); return !!r && r.times < 0 && n >= r.from && n <= r.to; };
/** 한 번 더 뜨는 중인가 (추가 반복 회차 안) */
export function inExtraPass(p: Pattern, s: string): boolean {
  const r = repOf(p, s);
  const n = p.pos[s];
  return !!r && r.times > 0 && (r.pass || 0) > 0 && n != null && n >= r.from && n <= r.to;
}
/** 기장 늘리기로 미리 풀어 둔 서술: 추가 회차 단은 "x37", 그 밖의 단은 단 번호 ("3" … "87") */
export function repRowText(p: Pattern, s: string, n: number): string | null {
  const r = repOf(p, s);
  if (!r || r.times <= 0 || !r.text) return null;
  if (inExtraPass(p, s) && p.pos[s] === n) return r.text["x" + n] ?? null;
  if (n > r.to && (r.pass || 0) < r.times) return null;
  return r.text[String(n)] ?? null; // 처음 회차·구간 밖의 단도 (줄임 간격을 다시 나눈 경우 등)
}
/** 추가 반복으로 이미 뜬 단 수 */
export function repExtraDone(p: Pattern, s: string): number {
  const r = repOf(p, s);
  if (!r || r.times <= 0 || !r.pass) return 0;
  const len = r.to - r.from + 1;
  return inExtraPass(p, s) ? (r.pass - 1) * len + ((p.pos[s] ?? r.from) - r.from) : r.pass * len;
}
/** 다음에 뜰 단 (빼기 구간은 건너뜀) */
function nextAfter(p: Pattern, s: string, list: Row[], k: number): Row | undefined {
  let i = k + 1;
  while (i < list.length && isSkipped(p, s, list[i].n)) i++;
  return list[i];
}
/** 다음 단 미리보기용: 지금 단 다음에 실제로 뜰 단 (반복 구간 끝이면 시작 단) */
export function upcomingRow(p: Pattern, s: string): Row | undefined {
  const list = partRows(p, s);
  const cur = currentRow(p, s);
  if (!cur) return undefined;
  const r = repOf(p, s);
  if (r && r.times > 0 && cur.n === r.to && (r.pass || 0) < r.times) return list.find((x) => x.n === r.from);
  return nextAfter(p, s, list, list.indexOf(cur));
}

/** 같은 파트에서 30분 안에 이어진 이동은 한 세션 (§1-5) */
export function logMove(p: Pattern, s: string, from: number, to: number, now: number) {
  const last = p.log[p.log.length - 1];
  if (last && last.s === s && now - last.b <= SESSION_GAP_MS) {
    last.b = now;
    last.to = to;
  } else p.log.push({ a: now, b: now, s, from, to });
  if (p.log.length > MAX_LOG) p.log.splice(0, p.log.length - MAX_LOG);
}

export type StepResult = "moved" | "finished" | "next-part" | "all-done" | "none";

/** "다음 단": 단 완료 기록 → 다음 단. 마지막 단이면 파트 완료, 완료 상태에서 또 누르면 다음 미완료 파트로. */
export function stepNext(p: Pattern, now = Date.now()): StepResult {
  const s = currentTab(p);
  const list = partRows(p, s);
  const cur = currentRow(p, s);
  if (!cur) return "none";
  const k = list.indexOf(cur);
  if (p.fin[s]) {
    const names = partNames(p);
    const i = names.indexOf(s);
    const nextPart = [...names.slice(i + 1), ...names.slice(0, i)].find((x) => !p.fin[x]);
    if (!nextPart) return "all-done";
    p.tab = nextPart;
    return "next-part";
  }
  markBefore(p, s, cur.n); // 이 단을 떴으면 그 앞 단은 다 뜬 것
  p.done[key(s, cur.n)] = now;
  // 기장 늘리기: 반복 구간 끝이면 구간 처음으로 (정한 횟수만큼)
  const rp = repOf(p, s);
  if (rp && rp.times > 0 && cur.n === rp.to && (rp.pass || 0) < rp.times) {
    rp.pass = (rp.pass || 0) + 1;
    p.pos[s] = rp.from;
    logMove(p, s, cur.n, rp.from, now);
    return "moved";
  }
  const nx = nextAfter(p, s, list, k); // 빼기 구간은 건너뜀
  if (nx) {
    p.pos[s] = nx.n;
    logMove(p, s, cur.n, nx.n, now);
    return "moved";
  }
  p.fin[s] = now;
  logMove(p, s, cur.n, cur.n + 1, now);
  return "finished";
}

/** "이전 단": 완료 취소 또는 한 단 뒤로 (돌아간 그 단의 완료 기록 삭제) */
export function stepPrev(p: Pattern, now = Date.now()): StepResult {
  const s = currentTab(p);
  const list = partRows(p, s);
  const cur = currentRow(p, s);
  if (!cur) return "none";
  if (p.fin[s]) {
    delete p.fin[s];
    delete p.done[key(s, cur.n)];
    return "moved";
  }
  const k = list.indexOf(cur);
  // 한 번 더 뜨는 회차의 첫 단이면: 앞 회차의 끝 단으로
  const rp = repOf(p, s);
  if (rp && rp.times > 0 && cur.n === rp.from && inExtraPass(p, s)) {
    rp.pass = (rp.pass || 1) - 1;
    p.pos[s] = rp.to;
    logMove(p, s, cur.n, rp.to, now);
    return "moved";
  }
  let j = k - 1;
  while (j >= 0 && isSkipped(p, s, list[j].n)) j--; // 빼기 구간은 건너뜀
  if (j < 0) return "none";
  const pv = list[j];
  p.pos[s] = pv.n;
  delete p.done[key(s, pv.n)];
  logMove(p, s, cur.n, pv.n, now);
  return "moved";
}

export function jumpTo(p: Pattern, s: string, n: number): boolean {
  if (!partRows(p, s).some((r) => r.n === n)) return false;
  p.tab = s;
  p.pos[s] = n;
  if (!p.done[key(s, n)]) delete p.fin[s]; // 아직 안 뜬 단으로 옮기면 그 파트는 다시 진행 중
  return true;
}

export function lastWorked(p: Pattern): number {
  const t = [...Object.values(p.done), ...Object.values(p.fin), ...p.log.map((l) => l.b), ...Object.values(p.part).map((x) => x.t)];
  return t.length ? Math.max(...t) : 0;
}

export function newPattern(init: Partial<Pattern> & { id: string; name: string }): Pattern {
  return {
    size: "",
    notes: "",
    info: "",
    rows: [],
    secs: {},
    tab: "",
    pos: {},
    done: {},
    fin: {},
    part: {},
    log: [],
    src: null,
    srcPages: null,
    readPages: [],
    colors: [],
    draw: {},
    gauges: [],
    rev: 1,
    updatedAt: Date.now(),
    ...init,
  };
}

/** 예전 버전 데이터나 가져오기 JSON을 현재 모델로 맞춘다 */
export function normalize(p: Partial<Pattern> & { id: string }): Pattern {
  const base = newPattern({ id: p.id, name: p.name || "도안" });
  const out = { ...base, ...p } as Pattern;
  for (const k of ["secs", "pos", "done", "fin", "part", "draw", "rep"] as const) if (!out[k] || typeof out[k] !== "object") (out as any)[k] = {};
  if (!Array.isArray(out.log)) out.log = [];
  if (!Array.isArray(out.rows)) out.rows = [];
  // 코줍기 표시가 남은 1단인데 서술에 뜨는 코(안7, 겉1…)가 있으면 코줍기 단이 아니다 (줍기는 준비, 1단부터 뜸)
  for (const r of out.rows) if (r.castOn && (/(?:^|[\s,(])(?:겉|안)\s*\d|\b[kp]\d\b|겉뜨기\s*\d|안뜨기\s*\d/im.test(r.t || "") || prepThenKnit(r.t || ""))) delete r.castOn;
  if (!Array.isArray(out.readPages)) out.readPages = [];
  if (!Array.isArray(out.colors)) out.colors = [];
  if (!Array.isArray(out.gauges)) out.gauges = [];
  out.gauges = out.gauges.map(swatchFromLabel); // 옛 데이터: 이름 속 "(원문 42코 30단 / 19×13cm)" → 스와치 크기
  if (typeof p.info !== "string") {
    // 옛 데이터: notes에 도안 정보와 앱 안내가 섞여 있었다 → 앱 안내만 notes에 남김
    const lines = String(out.notes || "").split("\n");
    const app = (l: string) => /^기기에서 읽었어요|^예시 도안이에요/.test(l);
    out.info = lines.filter((l) => l.trim() && !app(l)).join("\n");
    out.notes = lines.filter(app).join("\n");
  }
  expandLengthRepeats(out);
  for (const s of partNames(out)) {
    markStart(partRows(out, s));
    out.secs[s] = out.secs[s] || {};
    if (!out.secs[s].odd) out.secs[s].odd = inferOdd(partRows(out, s));
  }
  return out;
}

/** 색 목록 병합 (같은 기호는 하나로, 이름·hex는 먼저 알게 된 값 유지) */
export function mergeYarns(base: { code: string; name: string | null; hex: string | null }[], add: unknown): typeof base {
  const out = base.map((y) => ({ ...y }));
  if (!Array.isArray(add)) return out;
  for (const y of add as any[]) {
    const code = str(y?.code);
    if (!code) continue;
    const hex = /^#[0-9a-f]{6}$/i.test(str(y?.hex)) ? str(y.hex) : null;
    const hit = out.find((x) => x.code === code);
    if (hit) {
      hit.name = hit.name || str(y?.name) || null;
      hit.hex = hit.hex || hex;
    } else out.push({ code, name: str(y?.name) || null, hex });
  }
  return out;
}

/** 서술에서 색 기호를 찾는다 (Claude가 row.colors를 안 줬을 때 / 텍스트 파서용) */
export function colorsInText(text: string, yarns: { code: string }[]): string[] {
  const found = new Set<string>();
  for (const y of yarns) {
    const c = y.code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[^A-Za-z0-9가-힣])${c}(색|실)?(?=$|[^A-Za-z0-9])`).test(text)) found.add(y.code);
  }
  for (const m of text.matchAll(/(?:^|[^A-Za-z])((?:MC|CC\d?|C\d{1,2}|[A-F]))\s*(?:색|실)/g)) found.add(m[1]);
  return [...found];
}

/* ---------- 직접 그린 배색 → 단 서술 ---------- */
import { describeRow, rowColors } from "./drawing";

/**
 * 파트의 그린 격자로 단 서술을 만든다. 서술이 비었거나 이전에 자동으로 만든 단만 바꾸고,
 * 격자에만 있는 단은 새로 만든다 (사용자가 고친 서술은 그대로 둔다).
 */
export function applyDrawing(p: Pattern, s: string): number {
  const d = p.draw[s];
  if (!d) return 0;
  p.secs[s] = p.secs[s] || { odd: "RS" };
  let changed = 0;
  const others = p.rows.filter((r) => r.s !== s);
  const mine = p.rows.filter((r) => r.s === s);
  for (let n = d.start; n < d.start + d.h; n++) {
    let r = mine.find((x) => x.n === n);
    if (!r) {
      r = { s, n, t: "", st: null, side: null, pg: null, ch: null, span: null, auto: true };
      mine.push(r);
    }
    const desc = describeRow(d, n, sideOf(p, r), p.colors);
    const codes = rowColors(d, n).map((i) => p.colors[i]?.code || `색${i + 1}`);
    if (!r.t || r.auto) {
      if (r.t !== (desc || "")) changed++;
      r.t = desc || "";
      r.auto = true;
      r.st = `${d.w}코`;
      r.span = null;
    }
    r.co = codes;
  }
  mine.sort((a, b) => a.n - b.n);
  // 파트 순서 유지: 원래 자리에 다시 끼운다
  const order = partNames(p);
  if (!order.includes(s)) order.push(s);
  p.rows = order.flatMap((name) => (name === s ? mine : others.filter((r) => r.s === name)));
  return changed;
}

/** 파트 콧수: 기초코 문장("110코를 만듭니다", "38코 기초코", "cast on 60 sts") > 단 끝 콧수 중 가장 많이 나온 값 */
export function partStitches(rows: Row[]): number | null {
  for (const r of rows.slice(0, 3)) {
    const m = (r.t || "").match(/(\d{1,4})\s*코\s*(?:를|을)?\s*(?:기초코|만듭|만들|잡|일반코|코잡기)|(?:기초코|코잡기|cast\s*on)\s*(\d{1,4})\s*(?:코|sts?|stitches)?/i);
    if (m) return +(m[1] || m[2]);
  }
  const cnt = new Map<number, number>();
  for (const r of rows) { const m = (r.st || "").match(/\d{1,4}/); if (m) cnt.set(+m[0], (cnt.get(+m[0]) || 0) + 1); }
  const best = [...cnt.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return best ? best[0] : null;
}

/** 이 단을 시작할 때 바늘에 있는 콧수: 같은 파트 앞 단의 끝 콧수 > 파트 기초코 */
export function stitchesOnNeedle(p: Pattern, r: Row): number | null {
  const mine = p.rows.filter((x) => x.s === r.s);
  const i = mine.indexOf(r);
  for (let j = (i < 0 ? mine.length : i) - 1; j >= 0; j--) {
    const m = (mine[j].st || "").match(/\d{1,4}/);
    if (m) return +m[0];
  }
  // 파트 첫 단: 이 파트 기초코 문장 > 앞 파트 마지막 콧수 > 이 파트에서 가장 많이 나온 콧수
  const co = partStitches(mine.slice(0, 3).map((x) => ({ ...x, st: null })));
  if (co) return co;
  for (let j = p.rows.indexOf(r) - 1; j >= 0; j--) { const m = (p.rows[j].st || "").match(/\d{1,4}/); if (m) return +m[0]; }
  return partStitches(mine);
}

/** 한 번만 하는 준비 문장 (바늘 바꾸기, 원형 연결, 기초코, 마커 걸기) */
const SETUP_RE = /바늘\S*\s*(?:로|으로)?\s*(?:바꾸|바꿔|교체|갈아)|(?:change|switch)\s+to\b|원형으로\s*연결|\bjoin\b|기초코|코잡기|cast\s*on|\bCO\b|PM\s*(?:후|하고|걸)|마커를?\s*(?:걸|끼)/i;

/** 여러 단 공통 서술에서 첫 단이 아니면 준비 문장은 뺀다 ("1~3단: 큰 바늘로 바꾸기. [겉6, 안2…]" → 2·3단은 무늬만) */
export function rowNarrative(r: Row): string {
  const t = r.t || "";
  if (!r.span || r.n === r.span[0]) return t;
  return t.split(/\n+/).map((l) => l.split(/(?<=[.。])\s+/).filter((x) => !SETUP_RE.test(x) || /[\[【]/.test(x)).join(" ")).filter((l) => l.trim()).join("\n");
}

/**
 * 여러 단 공통 지시("16단~58단까지 차트를 따라 진행합니다. 이제 바늘에 96코예요. 실을 자르고 코를 쉼코로 둡니다.")를
 * 매 단 할 일(each)과 다 뜬 뒤에 할 일(end)로 나눈다. 다른 범위("16단~66단", 다른 사이즈)를 가리키는 줄은 뺀다.
 */
export function spanParts(t: string, span: [number, number] | null, n: number | null = null): { each: string; end: string } {
  if (span && n != null && n !== span[0]) t = rowNarrative({ t, span, n } as Row);
  const RANGE = /(\d{1,3})\s*단\s*[~\-–]\s*(\d{1,3})\s*단/;
  let lines = (t || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  if (span) {
    const mine = lines.filter((l) => { const m = l.match(RANGE); return !m || (+m[1] === span[0] && +m[2] === span[1]); });
    if (mine.length) lines = mine;
  }
  const sents = lines.flatMap((l) => l.split(/(?<=[.。])\s+/)).map((x) => x.trim()).filter(Boolean);
  const END = /코가\s*(?:있|남|됩)|코\s*남|바늘에\s*\d+\s*코|실을\s*(?:끊|자르)|쉬어\s*둡|쉬어둡|쉼코|홀더|코막음|코\s*막음|마무리/;
  // "차트를 따라 진행합니다."와 "차트를 따라 진행"은 같은 말로
  const uniq = (a: string[]) => { const seen = new Set<string>(); return a.filter((x) => { const k = x.replace(/\s+/g, "").replace(/(?:합니다|한다|해요|하기)?[.。]?$/, ""); if (seen.has(k)) return false; seen.add(k); return true; }); };
  const each = uniq(sents.filter((x) => !END.test(x)).map((x) => x.replace(RANGE, "").replace(/^\s*까지\s*/, "").trim()).filter(Boolean));
  const end = uniq(sents.filter((x) => END.test(x)));
  return { each: each.join(" ") || "차트대로 뜨기", end: end.join(" ") };
}

/**
 * 길이로 정한 반복("Rep last 2 rows ribbing for 2\" [5 cm], ending on a 2nd row", "5cm가 될 때까지 반복")을
 * 단 게이지로 단 수를 계산해 실제 단으로 푼다. 홀수·짝수 단 서술은 괄호 안 표기나 바로 앞 단들에서 가져온다.
 * 뒤에 오는 단 번호는 늘어난 만큼 민다. 한 번 푼 단(ln)은 다시 풀지 않는다.
 */
export function expandLengthRepeats(p: Pattern): void {
  const per10 = rowGaugeFor(p.gauges, false) || 0;
  const LEN = /(?:for|until[^.]*?measures?)\s*(\d+(?:\.\d+)?)\s*(?:"|”|in(?:ches)?\b)\s*(?:\[\s*(\d+(?:\.\d+)?)\s*cm\s*\])?|(\d+(?:\.\d+)?)\s*cm\s*\)?\s*(?:가\s*될\s*때까지|까지|만큼)/i;
  const REP = /rep(?:eat)?\s+(?:the\s+)?last\s+(\d+)\s+rows|(\d+)\s*단\s*(?:을|를)?\s*(?:반복|되풀이)|반복/i;
  // "36cm가 될 때까지 메리야스로" 같은 무늬 없는 길이 지시: 겉면 겉뜨기 · 안면 안뜨기 (원통은 모두 겉뜨기)
  const PLAIN = /메리야스|stockinette|st(?:ockinette)?\s*st\b|겉뜨기로|겉뜨기만|knit\s+every\s+(?:rnd|round)/i;
  // "줄임단을 … 18단마다, 모두 5번" / "Rep dec rnd every 18th rnd 4 more times"
  const EVERY = /(\d+)\s*단마다\s*,?\s*(?:모두|총)\s*(\d+)\s*번|every\s+(\d+)(?:st|nd|rd|th)?\s+(?:rows?|rnds?|rounds?)\s*,?\s*(\d+)\s+times/i;
  for (const s of partNames(p)) {
    const round = !!p.secs[s]?.round;
    const seen = new Set<Row>();
    for (let guard = 0; guard < 20; guard++) {
      const list = partRows(p, s);
      const r = list.find((x) => !x.ln && !x.span && !seen.has(x) && (EVERY.test(x.t) || (per10 && (REP.test(x.t) || PLAIN.test(x.t)) && LEN.test(x.t))));
      if (!r) break;
      seen.add(r);
      // 양 끝 3코를 뜨면서 아이코드로 만드는 가장자리 (겉면: 끝 3코 sl3 wyif · 안면: 겉3으로 시작, 끝 3코 sl3 wyif)
      const edge = /아이코드\s*가장자리|i-?cord\s+edge/i.test(r.t);
      const plainText = (n: number) => {
        if (round) return "모두 겉뜨기";
        const ws = sideOf(p, { ...r, n, side: null }) === "WS";
        if (edge) return ws ? "겉3, 끝 3코 전까지 안뜨기, sl3 wyif" : "끝 3코 전까지 겉뜨기, sl3 wyif";
        return ws ? "끝까지 안뜨기" : "끝까지 겉뜨기";
      };
      const ev = r.t.match(EVERY);
      if (ev && !(per10 && LEN.test(r.t) && !/줄임|늘림|dec|inc/i.test(r.t))) {
        // N단마다 M번: 줄임(늘림)단 + 사이 메리야스 단으로 푼다 (마지막 줄임단에서 끝)
        const k = +(ev[1] || ev[3]), times = +(ev[2] || ev[4]);
        if (!(k >= 2 && k <= 60 && times >= 2 && times <= 40)) continue;
        const label = r.t.split(/(?:을|를)\s|\s*—\s*every|,?\s*(?:\d+\s*단마다)/)[0].replace(/\s*\(바늘에[^)]*\)/, "").trim();
        const totalRows = (times - 1) * k + 1;
        shiftRows(p, s, r.n, totalRows - 1);
        const note = `"${ev[0].trim()}"을 단마다 풀어 놓았어요`;
        const made: Row[] = [];
        for (let i = 0; i < totalRows; i++) {
          const n = r.n + i, dec = i % k === 0;
          const t = i === 0 ? r.t : dec ? `${label} · ${i / k + 1}/${times}번째` : plainText(n);
          made.push({ ...r, n, t: i === totalRows - 1 ? `${t}\n${r.t}` : t, side: null, st: i === totalRows - 1 ? r.st : null, ln: note, lnFrom: r.n });
        }
        p.rows.splice(p.rows.indexOf(r), 1, ...made);
        continue;
      }
      const m = r.t.match(LEN)!;
      const cm = m[2] ? +m[2] : m[1] ? +m[1] * 2.54 : +m[3];
      const rm = r.t.match(REP);
      const plain = !rm && PLAIN.test(r.t);
      const k = plain ? (round ? 1 : 2) : Math.max(1, Math.min(4, +(rm![1] || rm![2] || 2)));
      let total = Math.round((cm * per10) / 10);
      // "ending on a 2nd row / WS row"면 짝수 단에서 끝나게, "1st row / RS row"면 홀수
      const wsEnd = /ending (?:on|with) (?:a |the )?(?:2nd|second|wrong side|ws)\b|안면\s*단?(?:에서|으로)\s*끝/i.test(r.t);
      const rsEnd = /ending (?:on|with) (?:a |the )?(?:1st|first|right side|rs)\b|겉면\s*단?(?:에서|으로)\s*끝/i.test(r.t);
      if (k === 2 && (wsEnd || rsEnd)) {
        const endSide = sideOf(p, { ...r, n: total, side: null });
        if ((wsEnd && endSide !== "WS") || (rsEnd && endSide !== "RS")) total++;
      }
      if (total <= r.n) continue;
      // "10단마다 … 잠금 핀" 같은 주기 표시
      const every = r.t.match(/(\d+)\s*단마다\s*([^.·(]+?)(?:\s*계속)?\s*(?:[.·(]|$)/);
      // 반복할 서술: "(홀수 단: … / 짝수 단: …)" > 무늬 없는 메리야스 > 바로 앞 k단
      const odd = r.t.match(/홀수\s*단\s*[:：]\s*([^/]+?)\s*\/\s*짝수\s*단\s*[:：]\s*([^)]+)\)/);
      // "[안1, 겉1] 고무뜨기를 10cm가 될 때까지 반복" → 단마다 "[안1, 겉1] 끝까지 반복"
      const brk = !odd && r.t.match(/([\[(][^\[\]()]*(?:겉|안|[kp]\d)[^\[\]()]*[\])])\s*(?:고무\s*뜨기|고무단|무늬|패턴)?\s*(?:을|를)?\s*[^.,·]*?(?:될\s*때까지|까지)\s*반복/) || r.t.match(/([\[(][^\[\]()]*(?:겉|안|[kp]\d)[^\[\]()]*[\])])\s*(?:을|를)?\s*(?:단\s*)?끝까지\s*반복하며[^.]*?(?:될\s*때까지|까지)\s*뜨/);
      const prev = list.filter((x) => x.n < r.n).slice(-k);
      const textFor = (n: number) => {
        let t: string;
        if (odd) t = (n % 2 ? odd[1] : odd[2]).trim();
        else if (brk) t = n === r.n ? r.t : `${brk[1]} 끝까지 반복`;
        else if (plain) t = plainText(n);
        else {
          const src = prev.find((x) => (x.n - n) % k === 0);
          t = src ? src.t.replace(/^.*?\d+(?:st|nd|rd|th)\s+row\s*:\s*(?:\((?:RS|WS)\)\.?\s*)?/i, "").trim() : r.t;
        }
        if (every && n % +every[1] === 0) t += ` · ${every[2].trim()}`;
        return t;
      };
      shiftRows(p, s, r.n, total - r.n);
      const note = `${m[0].trim()} → 단 게이지 ${per10}단/10cm로 약 ${total}단까지 (실제 길이를 재서 맞춰요)`;
      const made: Row[] = [];
      for (let n = r.n; n <= total; n++) made.push({ ...r, n, t: n === total && n !== r.n ? (brk ? textFor(n) : `${textFor(n)}\n${r.t}`) : textFor(n), side: null, st: n === total ? r.st : null, ln: note, lnFrom: r.n });
      p.rows.splice(p.rows.indexOf(r), 1, ...made);
    }
  }
}

/** 게이지가 바뀌면 길이로 푼 단을 원래 한 단으로 되돌린 뒤 새 게이지로 다시 푼다 (진행 기록은 같은 단 번호에 유지) */
export function reflowLengthRepeats(p: Pattern): void {
  const keep: { s: string; done: Record<number, number>; pos: number | null }[] = [];
  for (const s of partNames(p)) {
    const gen = partRows(p, s).filter((r) => r.ln && r.lnFrom != null);
    if (!gen.length) continue;
    const done: Record<number, number> = {};
    for (const r of gen) { const k = key(s, r.n); if (p.done[k]) { done[r.n] = p.done[k]; delete p.done[k]; } delete p.part[k]; }
    const pos: number | null = p.pos[s] ?? null;
    // 묶음(같은 lnFrom·ln)마다 뒤에서부터 한 단으로 되돌린다
    const groups = new Map<string, Row[]>();
    for (const r of gen) { const g = `${r.ln}|${r.lnFrom}`; groups.set(g, [...(groups.get(g) || []), r]); }
    const list = [...groups.values()].sort((a, b) => b[0].n - a[0].n);
    for (const g of list) {
      const first = g[0], last = g[g.length - 1];
      if (g.length < 2) { Object.assign(first, { ln: undefined, lnFrom: undefined }); continue; }
      const orig = last.t.includes("\n") ? last.t.slice(last.t.indexOf("\n") + 1) : first.t; // [ ] 반복형은 첫 단에 원문
      const start = first.lnFrom ?? first.n;
      p.rows = p.rows.filter((r) => !(r.s === s && g.includes(r) && r !== first));
      Object.assign(first, { n: start, t: orig, st: last.st, ln: undefined, lnFrom: undefined });
      shiftRows(p, s, last.n, -(last.n - start));
    }
    keep.push({ s, done, pos });
  }
  expandLengthRepeats(p);
  for (const k of keep) {
    const ns = new Set(partRows(p, k.s).map((r) => r.n));
    for (const [n, t] of Object.entries(k.done)) if (ns.has(+n)) p.done[key(k.s, +n)] = t;
    if (k.pos != null) p.pos[k.s] = ns.has(k.pos) ? k.pos : Math.max(...ns);
  }
}

/** 단마다 콧수 (단 끝 콧수가 있으면 그 값, 없으면 앞 단 콧수를 이어 쓰고, 처음엔 기초코 수) */
function rowStitchCounts(list: Row[]): (number | null)[] {
  let cur = partStitches(list);
  return list.map((r) => { const m = (r.st || "").match(/\d{1,4}/); if (m) cur = +m[0]; return m ? +m[0] : cur; });
}

/** 스톱워치를 켜 둔 동안 뜬 단인가 (완료 시각이 켜 둔 구간 안, 끄기 직후 1분 30초까지) */
export function timedAt(p: Pattern, t: number, now = Date.now()): boolean {
  const spans = [...(p.work?.spans || []), ...(p.work?.on ? [[p.work.on, now] as [number, number]] : [])];
  return spans.some(([a, b]) => t >= a && t <= b + 90000);
}

/**
 * 파트를 뜨는 데 걸린 시간과 뜬 콧수 (완성 페이스).
 * 스톱워치를 썼으면: 켜 둔 시간만 세고, 스톱워치 없이 뜬 것 같은 단(꺼져 있을 때 완료)은 단·콧수 모두 평균에서 뺀다 (skipped).
 * 안 썼으면: 시간을 모르므로 0 (스톱워치를 켠 시간만 반영).
 */
export function partStats(p: Pattern, s: string): { ms: number; rest: number; rows: number; stitches: number | null; skipped: number; skippedStitches?: number | null } {
  const list = partRows(p, s).filter((r) => !r.castOn);
  const sts = rowStitchCounts(list);
  // 시각을 모르는 단(앞 단을 한꺼번에 뜬 것으로 표시)은 페이스에서 뺀다
  const doneIdx = list.map((r, i) => (p.done[key(s, r.n)] > EARLIER ? i : -1)).filter((i) => i >= 0);
  const count = (idx: number[]) => {
    let total = 0, known = true;
    for (const i of idx) { if (sts[i] == null) known = false; else total += sts[i]!; }
    return { rows: idx.length, stitches: known && total ? total : null };
  };
  const ts = doneIdx.map((i) => p.done[key(s, list[i].n)]).sort((a, b) => a - b);
  if (workUsed(p) && ts.length) {
    const timed = doneIdx.filter((i) => timedAt(p, p.done[key(s, list[i].n)]));
    const before = Object.values(p.done).filter((t) => t < ts[0]).sort((a, b) => b - a)[0] ?? 0;
    const from = Math.max(before, ts[0] - 6 * 3600000);
    const on = workIn(p, from, ts[ts.length - 1]);
    const c = count(timed);
    const untimed = count(doneIdx.filter((i) => !timed.includes(i)));
    return { ms: on, rest: Math.max(0, ts[ts.length - 1] - from - on), ...c, skipped: doneIdx.length - timed.length, skippedStitches: untimed.stitches };
  }
  // 스톱워치를 안 썼으면 뜬 시간을 모른다: 시간·페이스에 넣지 않는다 (단 완료 시각 간격으로 추정하지 않음)
  return { ms: 0, rest: 0, rows: 0, stitches: null, skipped: doneIdx.length };
}

/** 한 번 더 뜨는 반복 구간 단의 평균 콧수 (그 구간 단들 콧수로 — 버튼밴드 13코처럼 도안 평균과 많이 다를 수 있다) */
function repRowAvg(list: Row[], sts: (number | null)[], rp: Rep, fallback: number): number {
  const v = list.map((r, i) => (r.n >= rp.from && r.n <= rp.to ? sts[i] : null)).filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : fallback;
}

/** 이 도안에서 콧수를 아는 단들의 평균 콧수 (콧수를 모르는 파트에 대신 씀) */
function avgRowStitches(p: Pattern): number | null {
  let t = 0, n = 0;
  for (const part of partNames(p)) for (const v of rowStitchCounts(partRows(p, part).filter((r) => !r.castOn))) if (v != null) { t += v; n++; }
  return n ? t / n : null;
}

/** 도안 전체 페이스 (코/ms): 파트마다 뜬 시간·콧수를 합쳐서. 콧수를 모르는 단은 평균 콧수로 */
export function patternPace(p: Pattern): number | null {
  const avg = avgRowStitches(p);
  let ms = 0, st = 0;
  for (const s of partNames(p)) {
    const x = partStats(p, s);
    if (!x.ms || !x.rows) continue;
    const sts = x.stitches ?? (avg ? x.rows * avg : null);
    if (sts == null) continue;
    ms += x.ms; st += sts;
  }
  return ms >= 60000 && st ? st / ms : null;
}

/** 스톱워치로 잰 뜬 시간·콧수·단 합계 (다른 도안 평균 페이스용) */
function paceTotals(p: Pattern): { ms: number; st: number; rows: number } {
  const avg = avgRowStitches(p);
  let ms = 0, st = 0, rows = 0;
  for (const s of partNames(p)) {
    const x = partStats(p, s);
    if (!x.ms || !x.rows) continue;
    const sts = x.stitches ?? (avg ? x.rows * avg : null);
    ms += x.ms; rows += x.rows;
    if (sts != null) st += sts;
  }
  return { ms, st, rows };
}

/** 여러 도안을 합친 평균 페이스 (코/ms, 단/ms). 스톱워치 기록이 1분 넘게 있는 도안만 */
export function averagePace(pats: Pattern[]): { st: number | null; rows: number | null; from: number } | null {
  let ms = 0, st = 0, stMs = 0, rows = 0, from = 0;
  for (const p of pats) {
    if (p.example) continue;
    const t = paceTotals(p);
    if (t.ms < 60000) continue;
    from++; ms += t.ms; rows += t.rows;
    if (t.st) { st += t.st; stMs += t.ms; }
  }
  if (!from) return null;
  return { st: stMs ? st / stMs : null, rows: rows / ms, from };
}

/** 아직 안 뜬 도안의 분량과 예상 시간 (다른 도안 평균 페이스로) */
export function estimateFor(p: Pattern, pace: ReturnType<typeof averagePace>): { rows: number; st: number | null; ms: number | null } {
  const avg = avgRowStitches(p);
  let rows = 0, st = 0, known = true;
  for (const part of partNames(p)) {
    const list = partRows(p, part).filter((r) => !r.castOn);
    const sts = rowStitchCounts(list);
    list.forEach((r, i) => { if (isSkipped(p, part, r.n)) return; rows++; const v = sts[i] ?? avg; if (v == null) known = false; else st += v; });
    const rp = repOf(p, part);
    if (rp && rp.times > 0) { const left = rp.times * (rp.to - rp.from + 1); rows += left; const ra = repRowAvg(list, sts, rp, avg || 0); if (ra) st += left * ra; }
  }
  const stv = known && st ? st : null;
  const ms = pace ? (stv != null && pace.st ? stv / pace.st : pace.rows ? rows / pace.rows : null) : null;
  return { rows, st: stv, ms };
}

/** 뜨던 도안의 남은 분량과 시간: 이 도안 자기 페이스로 (스톱워치 기록이 없으면 다른 도안 평균으로) */
export function remainingFor(p: Pattern, fallback: ReturnType<typeof averagePace>): { rows: number; st: number; ms: number | null; own: boolean } {
  const own = patternPace(p);
  const avg = avgRowStitches(p) || 0;
  let rows = 0, st = 0;
  for (const part of partNames(p)) {
    if (p.fin[part]) continue;
    const list = partRows(p, part).filter((r) => !r.castOn);
    const sts = rowStitchCounts(list);
    list.forEach((r, i) => { if (p.done[key(part, r.n)] || isSkipped(p, part, r.n)) return; rows++; st += sts[i] ?? avg; });
    const rp = repOf(p, part);
    if (rp && rp.times > 0) { const left = rp.times * (rp.to - rp.from + 1) - repExtraDone(p, part); if (left > 0) { rows += left; st += left * repRowAvg(list, sts, rp, avg); } }
  }
  const ms = own ? st / own : fallback ? (fallback.st && st ? st / fallback.st : fallback.rows ? rows / fallback.rows : null) : null;
  return { rows, st, ms, own: !!own };
}

/** 지금 페이스(콧수 기준)로 남은 시간: 이 파트 · 도안 전체 */
export function etaText(p: Pattern, s: string): string | null {
  const pace = patternPace(p);
  if (!pace) return null;
  const avg = avgRowStitches(p) || 0;
  const rem = (part: string) => {
    const list = partRows(p, part).filter((r) => !r.castOn);
    const sts = rowStitchCounts(list);
    let rows = 0, st = 0;
    list.forEach((r, i) => { if (p.done[key(part, r.n)] || isSkipped(p, part, r.n)) return; rows++; st += sts[i] ?? avg; });
    // 한 번 더 뜨기로 정한 구간의 남은 단
    const rp = repOf(p, part);
    if (rp && rp.times > 0) {
      const left = rp.times * (rp.to - rp.from + 1) - repExtraDone(p, part);
      if (left > 0) { rows += left; st += left * repRowAvg(list, sts, rp, avg); }
    }
    return { rows, st, ms: st / pace };
  };
  const here = rem(s);
  let allMs = 0;
  for (const part of partNames(p)) if (!p.fin[part]) allMs += rem(part).ms;
  if (!here.rows && !allMs) return null;
  return (here.rows ? `이 파트 남은 ${here.rows}단(${Math.round(here.st).toLocaleString()}코) · 지금 페이스로 약 ${fmtDur(here.ms)}` : "이 파트는 다 떴어요") + (allMs > here.ms + 60000 ? ` · 도안 전체 약 ${fmtDur(allMs)}` : "") + ` · 시간당 약 ${Math.round(pace * 3600000).toLocaleString()}코`;
}

/** "1시간 25분" */
export function fmtDur(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60000));
  const hh = Math.floor(m / 60), mm = m % 60;
  return hh ? `${hh}시간${mm ? ` ${mm}분` : ""}` : `${mm}분`;
}

/** 완성 문구: "실제 뜬 시간 1시간 25분 · 쉰 시간까지 3시간 · 시간당 약 620코 페이스 (총 880코 · 8단)" */
export function finishText(p: Pattern, s: string): string | null {
  const st = partStats(p, s);
  if (!st.ms || st.ms < 30000) return null;
  const pace = st.stitches ? Math.round(st.stitches / (st.ms / 3600000)) : null;
  // 스톱워치 없이 뜬 단: 잰 단들의 페이스(콧수를 알면 코당, 아니면 단당)로 걸린 시간을 어림해 전체 시간에 더한다
  const est = st.skipped && st.rows ? (st.stitches && st.skippedStitches ? st.skippedStitches * (st.ms / st.stitches) : st.skipped * (st.ms / st.rows)) : 0;
  return `실제 뜬 시간 ${fmtDur(st.ms)}` + (est >= 30000 ? ` (스톱워치 없이 뜬 ${st.skipped}단은 같은 페이스로 약 ${fmtDur(est)} → 전체 약 ${fmtDur(st.ms + est)})` : st.skipped ? ` (스톱워치 없이 뜬 ${st.skipped}단은 페이스에서 뺌)` : "") + (st.rest >= 60000 ? ` · 쉰 시간까지 ${fmtDur(st.ms + st.rest)}` : "") + (pace ? ` · 시간당 약 ${pace.toLocaleString()}코 페이스 (총 ${st.stitches!.toLocaleString()}코 · ${st.rows}단)` : ` · ${st.rows}단`);
}

/** 쉬지 않고 뜬 시간: 모든 파트의 단 완료 시각을 거꾸로 따라가며 10분 넘게 빈 곳에서 끊는다 */
export function continuousKnitMs(p: Pattern, now = Date.now(), gap = 10 * 60000): number {
  if (workUsed(p)) {
    // 타이머를 쓰면: 켜 둔 구간들을 거꾸로 이어 붙인다. 구간 사이가 gap(10분) 넘게 비면 쉰 것으로 보고 끊는다
    const spans = [...(p.work!.spans || []), ...(p.work!.on ? [[p.work!.on, now] as [number, number]] : [])].sort((a, b) => b[1] - a[1]);
    if (!spans.length || now - spans[0][1] > gap) return 0;
    let total = 0, start = spans[0][0];
    for (const [a, b] of spans) {
      if (start - b > gap) break;
      total += b - a;
      start = Math.min(start, a);
    }
    return total;
  }
  const ts = Object.values(p.done).filter((t) => t <= now).sort((a, b) => b - a);
  if (!ts.length || now - ts[0] > gap) return 0;
  let start = ts[0];
  for (let i = 1; i < ts.length && start - ts[i] <= gap; i++) start = ts[i];
  return now - start;
}

/* ---------- 뜨개 시작·중지 (켜 둔 시간만 뜬 시간) ---------- */
export function workStart(p: Pattern, now = Date.now()) {
  p.work = p.work || { on: null, spans: [] };
  if (!p.work.on) p.work.on = now;
}
export function workStop(p: Pattern, now = Date.now()) {
  if (!p.work?.on) return;
  if (now - p.work.on >= 5000) p.work.spans.push([p.work.on, now]);
  p.work.on = null;
  if (p.work.spans.length > 500) p.work.spans.splice(0, p.work.spans.length - 500);
}
/** [a, b] 동안 켜 둔 시간 (ms) */
export function workIn(p: Pattern, a: number, b: number, now = Date.now()): number {
  const spans = [...(p.work?.spans || []), ...(p.work?.on ? [[p.work.on, now] as [number, number]] : [])];
  let t = 0;
  for (const [x, y] of spans) t += Math.max(0, Math.min(b, y) - Math.max(a, x));
  return t;
}
export const workUsed = (p: Pattern) => !!(p.work && (p.work.on || p.work.spans.length));

/** 코잡기 단인지 코줍기 단인지 (이름만) */
export const castLabel = (r: Row) => (/줍|주워|pick\s*up/i.test(r.t) ? "코줍기" : "코잡기");

/** 파트 s에서 n보다 뒤 단 번호를 d만큼 민다 (단·완료·묶음 진행·현재 위치 키도 같이) */
export function shiftRows(p: Pattern, s: string, after: number, d: number) {
  for (const x of p.rows) if (x.s === s && x.n > after) x.n += d;
  const move = (o: Record<string, any>) => {
    const ks = Object.keys(o).filter((k) => k.startsWith(s + "#") && +k.split("#").pop()! > after);
    ks.sort((a, b) => (d > 0 ? -1 : 1) * (+a.split("#").pop()! - +b.split("#").pop()!));
    for (const k of ks) { const n = +k.split("#").pop()!; o[key(s, n + d)] = o[k]; delete o[k]; }
  };
  move(p.done); move(p.part);
  if ((p.pos[s] || 0) > after) p.pos[s] += d;
}

/** 원하는 만큼 뜨는 단인가 (길이로 푼 반복, "원하는 길이만큼", "until desired length") */
export const flexibleRow = (r: Row) => (!!r.ln && !/단마다 풀어 놓았어요/.test(r.ln)) || /원하는\s*(?:길이|만큼)|원하는\s*만큼|desired\s+length|as\s+long\s+as\s+(?:you\s+)?(?:like|want)|until\s+(?:piece|work)\s+measures/i.test(r.t);

/** 이 단 뒤에 한 단 더: 두 단 반복이면 앞 단 서술을, 아니면 이 단 서술을 이어 쓴다 */
export function addRowAfter(p: Pattern, s: string, n: number) {
  const list = partRows(p, s);
  const r = list.find((x) => x.n === n);
  if (!r) return;
  const prev = list.find((x) => x.n === n - 1);
  const src = prev && prev.ln && r.ln && prev.t !== r.t.split("\n")[0] ? prev : r;
  shiftRows(p, s, n, 1);
  const nr: Row = { ...r, n: n + 1, t: src.t.split("\n")[0], st: null, side: null, castOn: false, ln: r.ln || "원하는 만큼 뜨는 단 (직접 더함)" };
  p.rows.splice(p.rows.indexOf(r) + 1, 0, nr);
}

/** 이 단 빼기 (뒤 단 번호를 당긴다) */
export function removeRow(p: Pattern, s: string, n: number) {
  const r = partRows(p, s).find((x) => x.n === n);
  if (!r) return;
  p.rows.splice(p.rows.indexOf(r), 1);
  delete p.done[key(s, n)]; delete p.part[key(s, n)];
  shiftRows(p, s, n, -1);
}

/** 한 파트의 진행 초기화: 뜬 단·완료·묶음 진행·진행 기록을 지우고 첫 단으로 */
export function resetPart(p: Pattern, s: string) {
  const pre = s + "#";
  for (const k of Object.keys(p.done)) if (k.startsWith(pre)) delete p.done[k];
  for (const k of Object.keys(p.part)) if (k.startsWith(pre)) delete p.part[k];
  delete p.fin[s];
  p.log = p.log.filter((l) => l.s !== s);
  if (p.rep?.[s]) p.rep[s].pass = 0;
  const first = partRows(p, s)[0];
  if (first) p.pos[s] = first.n;
}

/** '앞서 뜸' 표시: 언제 떴는지 모르는 단 (뒤 단을 떴거나 그 단으로 건너뛰어서) */
export const EARLIER = 1;
/** 파트에서 n단 앞의 안 뜬 단을 모두 뜬 것으로 (시각 모름). 표시한 단 수 */
export function markBefore(p: Pattern, s: string, n: number): number {
  let c = 0;
  for (const r of partRows(p, s)) if (r.n < n && !p.done[key(s, r.n)] && !isSkipped(p, s, r.n)) { p.done[key(s, r.n)] = EARLIER; c++; }
  return c;
}

/** 진행(뜨는 사람 쪽) 필드: 도안 내용과 따로 합친다 */
const PROGRESS_KEYS = ["pos", "done", "fin", "part", "log", "work", "tab"] as const;
/**
 * 이 기기 도안과 계정 저장소 도안 맞추기.
 * - 저장소 쪽 rev가 더 크면(다른 기기·Claude가 단 서술을 바꿈): 도안 내용은 저장소 것, 진행은 이 기기 것 → 합쳐서 올림
 * - 저장소 쪽이 더 최근이면: 저장소 것을 받고(보던 탭만 유지) 올리지 않음
 * - 아니면 이 기기 것을 올림
 */
export function reconcile(local: Pattern, remote: Pattern): { pattern: Pattern; push: boolean } {
  if ((remote.rev || 0) > (local.rev || 0)) {
    const merged: Pattern = { ...remote };
    // 진행은 더 나중에 바뀐 쪽 것: 오래 안 연 기기가 새 도안 내용을 받으면서 옛 진행으로 덮지 않게
    if ((local.updatedAt || 0) >= (remote.updatedAt || 0)) for (const k of PROGRESS_KEYS) (merged as any)[k] = (local as any)[k];
    // 진행이 없던 쪽 기록은 살리고, 도안 내용이 바뀌어 없어진 파트·단은 그대로 둬도 무해
    if (!Object.keys(local.done || {}).length && Object.keys(remote.done || {}).length) for (const k of PROGRESS_KEYS) (merged as any)[k] = (remote as any)[k];
    if (!partRows(merged, merged.tab).length) merged.tab = remote.tab;
    // 도안에 단이 덧붙어 완료했던 파트 뒤에 안 뜬 단이 생겼으면 완료를 푼다
    merged.fin = { ...merged.fin };
    for (const s of Object.keys(merged.fin)) {
      const list = partRows(merged, s);
      const last = list[list.length - 1];
      if (last && merged.pos[s] !== last.n && !merged.done[key(s, last.n)]) delete merged.fin[s];
    }
    merged.updatedAt = Math.max(local.updatedAt || 0, remote.updatedAt || 0);
    return { pattern: merged, push: true };
  }
  if ((remote.updatedAt || 0) > (local.updatedAt || 0)) {
    const tab = partRows(remote, local.tab).length ? local.tab : remote.tab;
    return { pattern: { ...remote, tab }, push: false };
  }
  return { pattern: local, push: true };
}

/** n단부터 다시 뜨기: 그 파트의 n단과 그 뒤 단의 뜬 표시·묶음 진행·완료를 지우고 n단으로. 지운 단 수 */
export function rewindTo(p: Pattern, s: string, n: number, now = Date.now()): number {
  let c = 0;
  for (const r of partRows(p, s)) {
    if (r.n < n) continue;
    const k = key(s, r.n);
    if (p.done[k]) { delete p.done[k]; c++; }
    delete p.part[k];
  }
  const from = p.pos[s];
  delete p.fin[s];
  const rp = p.rep?.[s];
  if (rp && n <= rp.to) rp.pass = 0; // 반복 구간이나 그 앞으로 되돌리면 반복 횟수도 처음부터
  p.tab = s;
  p.pos[s] = n;
  if (from != null && from !== n) logMove(p, s, from, n, now);
  return c;
}

/**
 * 기장 조절에 쓸 반복 구간 추천 (어느 도안이든): 파트의 단 서술에서 P단마다 똑같이 되풀이되는 가장 긴 구간을 찾아
 * 그 한 주기(P단)를 추천한다. 핀·안내 같은 덧붙인 말은 빼고 비교. 모든 단이 같은 말(예: '차트를 따라')이면 추천하지 않음.
 */
export function suggestReps(p: Pattern): { s: string; from: number; to: number; label: string }[] {
  const out: { s: string; from: number; to: number; label: string }[] = [];
  const norm = (t: string) => (t || "").split("\n")[0].replace(/\s*·\s*(양쪽|10단마다)[^·]*$/g, "").replace(/\s+/g, " ").trim();
  for (const s of partNames(p)) {
    const list = partRows(p, s).filter((r) => !r.castOn);
    const t = list.map((r) => (r.span ? `\u0000${r.n}` : norm(r.t))); // 차트만 가리키는 단끼리는 같은 서술이어도 무늬가 같은 게 아니다
    if (t.length < 6 || new Set(t).size < 2) continue;
    let best: { P: number; start: number; len: number } | null = null;
    for (let P = 2; P <= Math.min(24, Math.floor(t.length / 2)); P++) {
      let i = 0;
      while (i + P < t.length) {
        if (t[i] !== t[i + P]) { i++; continue; }
        let j = i;
        while (j + P < t.length && t[j] === t[j + P]) j++;
        const len = j - i + P; // 되풀이가 이어지는 단 수
        if (len >= 2 * P && (!best || len > best.len || (len === best.len && P < best.P))) best = { P, start: i, len };
        i = j + 1;
      }
    }
    if (!best) continue;
    // 한 주기가 사실 더 짧은 주기의 반복이면 그 짧은 주기로 (예: 4단 = 2단 × 2)
    const a = list[best.start + best.P], b = list[best.start + 2 * best.P - 1];
    if (!a || !b) continue;
    out.push({ s, from: a.n, to: b.n, label: `${best.P}단 반복 무늬` });
  }
  return out;
}

export { sideMeaning } from "./symbols";

/* ---------- 색 바꾸기 (모든 단 / 이 단만) ---------- */
const escRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 받침 있는 말 뒤 조사: 으로/은/을/이/과 (ㄹ 받침은 로) */
function josa(word: string, j: string): string {
  const ch = word.charCodeAt(word.length - 1);
  const hangul = ch >= 0xac00 && ch <= 0xd7a3, jong = hangul ? (ch - 0xac00) % 28 : 0;
  const has = jong !== 0;
  if (j === "로" || j === "으로") return has && jong !== 8 ? "으로" : "로";
  const pair: Record<string, [string, string]> = { 는: ["은", "는"], 은: ["은", "는"], 를: ["을", "를"], 을: ["을", "를"], 가: ["이", "가"], 이: ["이", "가"], 와: ["과", "와"], 과: ["과", "와"] };
  return pair[j] ? pair[j][has ? 0 : 1] : j;
}
/** 서술 속 색 이름을 바꾸고 뒤 조사를 맞춘다 ("MC로" → "황토색으로") */
export function renameColorInText(t: string, from: string, to: string): string {
  if (!t || from === to) return t;
  return t.replace(new RegExp(`(?<![A-Za-z0-9가-힣])${escRe(from)}(?![A-Za-z0-9])(으로|로|은|는|을|를|이|가|과|와)?(?![가-힣])`, "g"), (_m, j) => to + (j ? josa(to, j) : ""));
}
/** 실 하나를 모든 단에서 바꾼다 (이름·색). 차트 읽기용 원래 색은 chartHex로 남긴다 */
export function recolorYarnEverywhere(p: Pattern, from: string, to: string, hex: string | null) {
  const y = p.colors.find((c) => c.code === from);
  if (!y) return;
  if (hex && hex !== y.hex) { if (!y.chartHex && y.hex) y.chartHex = y.hex; y.hex = hex; }
  to = to.trim() || from;
  if (to === from) return;
  if (p.colors.some((c) => c !== y && c.code === to)) throw new Error(`'${to}'은(는) 이미 있는 색 이름이에요`);
  y.code = to;
  for (const r of p.rows) {
    if (r.co) r.co = r.co.map((c) => (c === from ? to : c));
    r.t = renameColorInText(r.t, from, to);
  }
  p.info = renameColorInText(p.info || "", from, to);
}
/** 이 단에서만 실을 바꾼다. 없는 이름이면 새 실로 더한다 */
export function recolorYarnInRow(p: Pattern, r: Row, from: string, to: string, hex: string | null) {
  to = to.trim() || from;
  let y = p.colors.find((c) => c.code === to);
  if (!y) { y = { code: to, name: null, hex: hex || null }; p.colors.push(y); }
  else if (hex && to !== from && !y.hex) y.hex = hex;
  if (to === from && hex) {
    // 이름은 그대로, 이 단만 다른 색 → 새 실 "황토색 2"
    let k = 2; while (p.colors.some((c) => c.code === `${from} ${k}`)) k++;
    const ny = { code: `${from} ${k}`, name: null, hex };
    p.colors.push(ny);
    to = ny.code;
  }
  const base = r.co && r.co.length ? r.co : colorsInText(r.t, p.colors.filter((c) => c.code !== to));
  r.co = [...new Set(base.map((c) => (c === from ? to : c)))];
  r.t = renameColorInText(r.t, from, to);
}

import { describe, expect, it } from "vitest";
import { expand, mergeSections, newPattern, stepNext, stepPrev, currentRow, sideOf, directionText, partProgress, colorsInText, mergeYarns } from "../src/model";
import { chunksOf, countChunk, stitchesThrough, splitNarrative } from "../src/chunks";
import { localParse, needsClaude, parseRange, toRanges } from "../src/parse";
import { autoPick, pageInfo, findCharts, chartFor, rowY, findLegend, type TItem } from "../src/pdfgeom";
import { newDrawing, setCell, fillRow, describeRow, rowColors, resize, dominantColors, nearest } from "../src/drawing";
import type { AiSection } from "../src/types";

const secs: AiSection[] = [
  { name: "뒷판", chart: 23, round: false, rows: [
    { from: 1, to: 1, side: "RS", text: "110코 기초코. 겉뜨기", stitches: "110코", page: 5 },
    { from: 2, to: 3, text: "안뜨기", stitches: "110코" },
  ] },
  { name: "스와치", chart: 2, rows: [{ from: 1, to: 2, text: "무늬" }] },
  { name: "카라", rows: [{ from: 1, to: 1, side: "WS", text: "코줍기" }, { from: 2, to: 2, text: "겉" }] },
];

describe("expand / merge", () => {
  it("swatch first, ranges expanded, stitches on last, chart from section", () => {
    const m = mergeSections([], secs);
    expect(m[0].name).toBe("스와치");
    const { rows, secs: info } = expand(m);
    const back = rows.filter((r) => r.s === "뒷판");
    expect(back.map((r) => r.n)).toEqual([1, 2, 3]);
    expect(back[1].st).toBeNull();
    expect(back[2].st).toBe("110코");
    expect(back[1].span).toEqual([2, 3]);
    expect(back[1].ch).toBe(23);
    expect(info["카라"].odd).toBe("WS");
    expect(info["뒷판"].odd).toBe("RS");
  });
  it("merges same-name parts across batches", () => {
    const m = mergeSections(mergeSections([], [{ name: "몸통", rows: [{ from: 1, to: 2, text: "a" }] }]), [{ name: "몸통", chart: 26, rows: [{ from: 3, to: 3, text: "b" }] }]);
    expect(m).toHaveLength(1);
    expect(m[0].rows).toHaveLength(2);
    expect(m[0].chart).toBe(26);
  });
});

describe("navigation & records", () => {
  const mk = () => {
    const { rows, secs: info } = expand(mergeSections([], secs));
    return newPattern({ id: "t", name: "t", rows, secs: info });
  };
  it("per-part position, completion, next part, undo", () => {
    const p = mk();
    p.tab = "뒷판";
    expect(currentRow(p)!.n).toBe(1);
    expect(stepNext(p, 1000)).toBe("moved");
    expect(p.done["뒷판#1"]).toBe(1000);
    p.tab = "카라";
    expect(currentRow(p)!.n).toBe(1);
    p.tab = "뒷판";
    expect(currentRow(p)!.n).toBe(2);
    stepNext(p, 2000);
    expect(stepNext(p, 3000)).toBe("finished");
    expect(p.fin["뒷판"]).toBe(3000);
    expect(partProgress(p, "뒷판")).toEqual({ done: 3, total: 3, finished: true });
    expect(stepPrev(p)).toBe("moved");
    expect(p.fin["뒷판"]).toBeUndefined();
    expect(p.done["뒷판#3"]).toBeUndefined();
    stepNext(p, 4000);
    expect(stepNext(p, 4100)).toBe("next-part");
    expect(p.tab).toBe("카라");
    expect(p.log).toHaveLength(1); // 뒷판 이동은 모두 30분 안 → 한 세션
    expect(p.log[0]).toMatchObject({ s: "뒷판", from: 1 });
  });
  it("session splits after 30 minutes", () => {
    const p = mk(); p.tab = "뒷판";
    stepNext(p, 0); stepNext(p, 31 * 60 * 1000);
    expect(p.log).toHaveLength(2);
  });
  it("side & direction", () => {
    const p = mk();
    const kara = p.rows.filter((r) => r.s === "카라");
    expect(sideOf(p, kara[1])).toBe("RS");
    expect(sideOf(p, kara[0])).toBe("WS");
    expect(directionText(p, kara[0])).toContain("기호 반대로");
    p.secs["카라"].round = true;
    expect(directionText(p, kara[0])).toContain("원통");
  });
});

describe("chunks", () => {
  it("splits at top level only", () => {
    const c = chunksOf("겉1, (안1, 겉1) 4번 반복, 2/2RC, 안3 / k2tog, YO, 겉2 (20코)");
    expect(c).toEqual(["겉1", "(안1, 겉1) 4번 반복", "2/2RC", "안3", "k2tog", "YO", "겉2 (20코)"]);
    expect(c.map(countChunk)).toEqual([1, 8, 4, 3, 2, 0, 2]);
    expect(stitchesThrough(c, 6)).toBe(20);
  });
  it("unknown → null", () => {
    expect(countChunk("끝까지 겉뜨기")).toBeNull();
    expect(countChunk("[겉2, 안2] 총 3번 반복")).toBe(12);
    // 실 위치 꾸밈말은 콧수와 상관없다
    expect(countChunk("sl1 wyib")).toBe(1);
    expect(countChunk("sl2 wyif")).toBe(2);
    expect(countChunk("wyib")).toBeNull();
    expect(countChunk("DS")).toBe(1);
    expect(countChunk("A 3코")).toBe(3);
  });
});

describe("local parser", () => {
  it("parses rows, sections, stitches", () => {
    const s = localParse("[뒷판]\n1단(RS): 겉뜨기 끝까지\n2단(WS): 안뜨기 끝까지\n3~6단: 1~2단 반복 (48코)\n소매\n1단: 겉");
    expect(s.map((x) => x.name)).toEqual(["뒷판", "소매"]);
    expect(s[0].rows[2]).toMatchObject({ from: 3, to: 6, stitches: "48코" });
    expect(s[0].rows[0].side).toBe("RS");
    expect(needsClaude("3~6단: 1~2단 반복", s)).toBe(true);
  });
  it("ranges", () => {
    expect([...parseRange("2, 5, 7-12", 42)]).toEqual([2, 5, 7, 8, 9, 10, 11, 12]);
    expect(toRanges([2, 5, 7, 8, 9, 10, 11, 12])).toBe("2, 5, 7-12");
  });
});

/* synthetic text layer imitating the cardigan PDF */
const t = (str: string, x: number, y: number, w = 8, h = 7): TItem => ({ str, x, y, w, h });
function chartItems(n0: number, n1: number, b: number, a: number, left: number, right: number): TItem[] {
  const out: TItem[] = [];
  for (let n = n0; n <= n1; n++) {
    const yc = a + b * n;
    const y = yc + 7 * 0.35;
    if (n % 2 === 0) out.push(t(String(n), left, y, String(n).length * 3.5));
    else out.push(t(String(n), right, y, String(n).length * 3.5));
  }
  return out;
}

describe("page auto-select", () => {
  const ko = "가나다라마바사아자차".repeat(8);
  const pages = [
    [t("표지", 0, 0)],
    [t("게이지 20코 26단 " + ko, 0, 0)],
    [t("차트 보는 법 기법 설명 " + ko, 0, 0)],
    [t("S, M 사이즈 " + ko, 0, 0), t("1단", 0, 10), t("2단(WS)", 0, 20)],
    [t("L, XL 사이즈 " + ko, 0, 0), t("1단", 0, 10), t("2단(WS)", 0, 20)],
    [t("2XL, 3XL 사이즈 " + ko, 0, 0), t("1단", 0, 10), t("2단", 0, 20)],
    ...[7, 8, 9, 10, 11, 12].map((n) => [t((n === 9 ? "L사이즈 샘플 " : "") + ko, 0, 0), t("1단", 0, 10), t("16단~58단", 0, 20)]),
    [t("2", 0, 0), t("3", 0, 10)],
  ];
  const info = pages.map((it, i) => pageInfo(i + 1, it));
  it("L → 2, 5, 7-12", () => expect(toRanges(autoPick(info, "L").pages)).toBe("2, 5, 7-12"));
  it("M → 2, 4, 7-12", () => expect(toRanges(autoPick(info, "m").pages)).toBe("2, 4, 7-12"));
  it("scanned → all", () => expect(autoPick([pageInfo(1, []), pageInfo(2, [t("12", 0, 0)])], "L")).toEqual({ pages: [1, 2], scanned: true }));
});

describe("chart axis", () => {
  it("finds a two-axis chart and maps rows to y", () => {
    const items = [...chartItems(2, 116, -4.5, 800, 60, 772), t("230", 100, 815), t("220", 140, 815), t("210", 180, 815), t("L 뒷판", 300, 30, 30)];
    const charts = findCharts(items, 842);
    expect(charts).toHaveLength(1);
    const c = charts[0];
    expect(c.nMin).toBe(2);
    expect(c.nMax).toBe(116);
    expect(c.b).toBeCloseTo(-4.5, 2);
    expect(rowY(c, 50)).toBeCloseTo(800 - 4.5 * 50, 1);
    expect(c.x0).toBeLessThan(62);
    expect(c.x1).toBeGreaterThan(772);
    expect(chartFor(charts, 1)).toBe(c);
  });
  it("separates two charts on one page", () => {
    const items = [...chartItems(1, 31, -6, 400, 40, 300), ...chartItems(1, 20, -6, 800, 40, 300)];
    const charts = findCharts(items, 595);
    expect(charts).toHaveLength(2);
  });
});

describe("legend", () => {
  it("crops below the heading", () => {
    const items = [t("차트 보는 법", 85, 100, 60), t("기법 설명", 85, 318, 50), ...Array.from({ length: 20 }, (_, i) => t("2/1LC 설명", 120, 336 + i * 25, 200)), t("페이지 바닥", 85, 1000)];
    const l = findLegend(items)!;
    expect(l.y0).toBeLessThan(318);
    expect(l.y1).toBeGreaterThan(810);
    expect(l.y1).toBeLessThan(900);
    expect(l.x0).toBeCloseTo(45, 0);
  });
});

describe("colorwork", () => {
  it("drawing → description with reading direction", () => {
    let d = newDrawing(5, 2);
    d = fillRow(d, 0, 0);
    d = setCell(d, 0, 0, 1);
    const yarns = [{ code: "A", name: null, hex: "#ffffff" }, { code: "B", name: null, hex: "#ff0000" }];
    expect(describeRow(d, 1, "WS", yarns)).toBe("B 1코, A 4코 (5코)");
    expect(describeRow(d, 1, "RS", yarns)).toBe("A 4코, B 1코 (5코)");
    expect(describeRow(d, 2, "RS", yarns)).toBeNull();
    expect(rowColors(d, 1)).toEqual([1, 0]);
    expect(chunksOf(describeRow(d, 1, "RS", yarns)!).map(countChunk)).toEqual([4, 1]);
    const r = resize(d, 3, 3);
    expect(r.cells).toBe("100......");
  });
  it("colors in text & yarn merge", () => {
    expect(colorsInText("A색 겉3, B색 겉1", [])).toEqual(["A", "B"]);
    expect(mergeYarns([{ code: "A", name: null, hex: null }], [{ code: "A", name: "아이보리", hex: "#fff8e7" }, { code: "B", hex: "bad" }])).toEqual([
      { code: "A", name: "아이보리", hex: "#fff8e7" }, { code: "B", name: null, hex: null }]);
  });
  it("dominant colors / nearest", () => {
    const px: [number, number, number][] = [...Array(50).fill([250, 250, 250]), ...Array(30).fill([200, 30, 40]), ...Array(20).fill([20, 60, 180])];
    const d = dominantColors(px);
    expect(d).toHaveLength(2);
    expect(nearest([210, 20, 30], ["#1e3cb4", "#c81e28"])).toBe(1);
  });
});

import { floodFill, copyRect, paste, mirrorRect, tileRepeat, insertRow, deleteCol, longestFloat, gridFromPixels } from "../src/drawing";
describe("drawing tools", () => {
  it("fill, copy/paste, mirror, repeat, insert/delete, floats", () => {
    let d = newDrawing(4, 2);
    d = floodFill(d, 0, 0, 0);
    expect(d.cells).toBe("00000000");
    d = setCell(d, 0, 0, 1);
    expect(mirrorRect(d, { c0: 0, r0: 0, c1: 3, r1: 0 }, "h").cells.slice(0, 4)).toBe("0001");
    const clip = copyRect(d, { c0: 0, r0: 0, c1: 1, r1: 0 });
    expect(paste(d, clip, 2, 1).cells.slice(4)).toBe("0010");
    expect(tileRepeat(d, { c0: 0, r0: 0, c1: 1, r1: 0 }, "x").cells.slice(0, 4)).toBe("1010");
    expect(insertRow(d, 1).h).toBe(3);
    expect(deleteCol(d, 0).cells).toBe("000000");
    let f = newDrawing(10, 1);
    f = fillRow(f, 0, 0); f = setCell(f, 0, 0, 1); f = setCell(f, 9, 0, 1);
    expect(longestFloat(f, 1)).toEqual({ color: 1, len: 8 });
    const g = gridFromPixels((x) => (x ? [255, 0, 0] : [0, 0, 255]), 2, 1, ["#0000ff", "#ff0000"]);
    expect(g.cells).toBe("01");
  });
});

import { quantize, gridFromImage, colorCounts, cellAspect, rowsForWidth } from "../src/drawing";
describe("image import", () => {
  it("quantize finds the main colors, most used first", () => {
    const px: [number, number, number][] = [...Array(60).fill([240, 238, 230]), ...Array(30).fill([15, 22, 35]), ...Array(10).fill([20, 25, 40])];
    const pal = quantize(px, 2);
    expect(pal).toHaveLength(2);
    expect(parseInt(pal[0].slice(1, 3), 16)).toBeGreaterThan(200);
  });
  it("grid from image crop (top of image = top row)", () => {
    const get = (_x: number, y: number): [number, number, number] => (y < 50 ? [0, 0, 0] : [255, 255, 255]);
    const d = gridFromImage(get, { x: 0, y: 0, w: 100, h: 100 }, 2, 2, ["#ffffff", "#000000"]);
    expect(d.cells).toBe("0011"); // 아래 단(흰) → 위 단(검정)
    expect(colorCounts(d)).toEqual([2, 2]);
  });
  it("gauge aspect", () => {
    expect(cellAspect({ w: 1, h: 1, start: 1, cells: ".", opt: { gauge: { st: 18, rows: 23 } } })).toBeCloseTo(0.783, 2);
    expect(rowsForWidth(20, 100, 100, { st: 18, rows: 23 })).toBe(26);
  });
});

import { compare, washChange, convertSt, findGauges, myGauge, cmToRows } from "../src/gauge";
describe("gauge", () => {
  it("compare & advice", () => {
    const c = compare({ st: 18, rows: 23 }, { st: 20, rows: 23 });
    expect(c.stOk).toBe(false);
    expect(c.stPct).toBe(11.1);
    expect(c.advice).toMatch(/굵게/);
    expect(compare({ st: 18, rows: 23 }, { st: 18.2, rows: 23.3 }).advice).toBe("게이지가 맞아요.");
  });
  it("wash, convert, pick", () => {
    expect(washChange({ st: 18, rows: 22 }, { st: 19, rows: 24 })).toEqual({ widthPct: -5.3, lengthPct: -8.3 });
    expect(convertSt(110, { st: 18, rows: 23 }, { st: 20, rows: 24 })).toBe(122);
    expect(cmToRows(10, { st: 18, rows: 23 })).toBe(23);
    expect(myGauge({ label: "", pattern: null, before: { st: 1, rows: 1 }, after: null })).toEqual({ st: 1, rows: 1 });
  });
  it("finds gauges in pattern text", () => {
    expect(findGauges("게이지 : 20코 26단 (4.5mm 바늘, 10 x 10cm 메리야스뜨기) 42코 30단 (4.5mm 바늘, 19 x 13cm 무늬게이지)")).toEqual([
      { label: "메리야스", st: 20, rows: 26, needle: "4.5mm" },
      { label: "무늬", st: 22.1, rows: 23.1, needle: "4.5mm", swatch: { st: 42, rows: 30, w: 19, h: 13 } }]);
    expect(findGauges("Knitting tension: 22 sts and 30 rows = 10 cm in stockinette").map((g) => [g.st, g.rows])).toEqual([[22, 30]]);
  });
});

import { sizeOrder, resolveSizes, chartRef, localParseLines, localGoodEnough } from "../src/parse";
describe("on-device reading", () => {
  it("size order & numbers", () => {
    const order = sizeOrder("사이즈 S (M) L (XL) 2XL (3XL)");
    expect(order).toEqual(["S", "M", "L", "XL", "2XL", "3XL"]);
    expect(resolveSizes("100 (104) 110 (114) 124 (134)코가 되도록, 겉2 (3)", "L", order)).toBe("110코가 되도록, 겉2 (3)");
    expect(resolveSizes("5 (5) 6 (6) - (7)회", "2XL", order)).toBe("-회");
  });
  it("chart refs", () => {
    expect(chartRef("16단~58단까지 [차트 S:p13 / M:p18 / L:p23]를 따라", "L")).toBe(23);
    expect(chartRef("차트 p26 참고", "")).toBe(26);
    expect(chartRef("겉뜨기 p2", "")).toBeNull();
  });
  it("parses lines across pages with chart & stitches", () => {
    const secs = localParseLines([
      { t: "뒷판 경사뜨기 — L, XL 사이즈", pg: 5 }, { t: "1단(RS) 110코 기초코, 겉11, DS, 턴", pg: 5 }, { t: "2단(WS) 안뜨기 (110코)", pg: 5 },
      { t: "3단 겉뜨기", pg: 7 }, { t: "16단~58단까지 [차트 S:p13 / M:p18 / L:p23]를 따라 진행", pg: 7 },
      { t: "소매", pg: 10 }, { t: "1단 원통으로 연결해 겉뜨기", pg: 10 },
    ], "L");
    expect(secs.map((s) => s.name)).toEqual(["뒷판 경사뜨기", "소매"]);
    expect(secs[0].chart).toBe(23);
    expect(secs[0].rows[1].stitches).toBe("110코");
    expect(secs[0].rows[2].page).toBe(7);
    expect(secs[1].round).toBe(true);
    expect(localGoodEnough(secs, "").ok).toBe(true);
    expect(localGoodEnough(secs, "3단: 1단과 동일").ok).toBe(false);
  });
});

import { toLines } from "../src/pdfgeom";
describe("text lines", () => {
  it("joins same-height items left to right, drops axis numbers", () => {
    expect(toLines([t("겉11, DS", 110, 100, 40), t("1단(RS)", 40, 100.5, 30), t("2", 5, 100), t("2단(WS)", 40, 124, 30), t("안뜨기", 110, 124, 30)]))
      .toEqual(["1단(RS) 겉11, DS", "2단(WS) 안뜨기"]);
  });
});

describe("real-world formats", () => {
  it("English & crochet rows, counts, sizes", () => {
    const secs = localParseLines([
      { t: "★얼굴, 몸", pg: 1 }, { t: "1단: 사슬3개, 기둥코포함 한길긴뜨기12개", pg: 1 }, { t: "2단: 사슬1개, 짧은뜨기 1개씩(12개)", pg: 1 },
      { t: "EARS (make 2 – worked in continuous spirals)", pg: 3 }, { t: "1st round: [1dc in next dc, inc in next dc] 3 times … 9dc.", pg: 3 },
      { t: "Rnd 2: *K1, p1*; rep * to * around.", pg: 3 },
    ]);
    expect(secs.map((s) => s.name)).toEqual(["얼굴, 몸", "EARS"]);
    expect(secs[0].rows[1].stitches).toBe("12코");
    expect(secs[1].rows[0].stitches).toBe("9코");
    expect(secs[1].rows[1].from).toBe(2);
    const order = sizeOrder("SIZES - WOMEN’S XS (S, M, L, XL, 2XL, 3XL, 4XL)");
    expect(order).toEqual(["XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL"]);
    expect(resolveSizes("CO 46 (46, 46, 48, 48, 48, 48, 48) sts", "L", order)).toBe("CO 48 sts");
    expect(resolveSizes("cast on 96-104-112-120-128-136 sts", "L", ["S", "M", "L", "XL", "2XL", "3XL"])).toBe("cast on 112 sts");
    expect(localGoodEnough(secs, "Rep 2nd round once.").ok).toBe(false);
  });
  it("splits two-column pages", () => {
    const L = (s: string, x: number, y: number) => t(s, x, y, s.length * 4);
    const items = [0, 1, 2, 3, 4].flatMap((k) => [L(`${k + 1}단: 왼쪽 ${k}`, 40, 100 + k * 20), L(`오른쪽 ${k}`, 330, 100 + k * 20)]);
    const lines = toLines(items, 595);
    expect(lines.slice(0, 5).every((l) => l.includes("왼쪽"))).toBe(true);
    expect(lines[5]).toBe("오른쪽 0");
  });
});

describe("real-world fixes", () => {
  it("keeps number lists in one chunk; skips non-part headings", () => {
    expect(chunksOf("한길긴뜨기 1,1,1,2 순서 (45개)")).toEqual(["한길긴뜨기 1,1,1,2 순서 (45개)"]);
    const secs = localParseLines([{ t: "SPECIAL ABBREVIATION", pg: 1 }, { t: "1st round: Inc once in each dc … 10dc.", pg: 1 }, { t: "HEAD", pg: 1 }, { t: "1st round: Inc once … 12dc.", pg: 1 }]);
    expect(secs.map((s) => s.name)).toEqual(["HEAD"]);
  });
});

import { legendEntries, matchToken, gridLattice, textAt } from "../src/symbols";
describe("symbol names", () => {
  const lgItems = [
    t("기법 설명", 30, 318, 50), t("안뜨기", 280, 336, 30), t("|", 200, 368, 3), t("겉뜨기", 280, 368, 30),
    t("R", 200, 400, 6), t("오른코 늘림 (M1R)", 280, 400, 70), t("SSK", 195, 432, 16), t("오른코 2코 모아 겉뜨기", 280, 432, 90),
    t("K2tog tbl", 180, 464, 40), t("2코 한 번에 뒷쪽 실에 찔러", 280, 464, 120), t("겉뜨기 (꼬아뜨기)", 280, 476, 60),
    t("오른코 위 2코와 1코(겉뜨기) 교차뜨기 - 2/1 LC", 280, 508, 180),
  ];
  const entries = legendEntries(lgItems, { x0: 30, y0: 300, x1: 470, y1: 520 });
  it("reads legend rows (symbol text / name, wrapped names, graphic symbols)", () => {
    expect(entries.map((e) => [e.sym, e.name])).toEqual([
      ["", "안뜨기"], ["|", "겉뜨기"], ["R", "오른코 늘림 (M1R)"], ["SSK", "오른코 2코 모아 겉뜨기"],
      ["K2tog tbl", "2코 한 번에 뒷쪽 실에 찔러 겉뜨기 (꼬아뜨기)"], ["", "오른코 위 2코와 1코(겉뜨기) 교차뜨기 - 2/1 LC"]]);
  });
  it("matches chart text to entries", () => {
    expect(matchToken("ssk", entries)?.name).toBe("오른코 2코 모아 겉뜨기");
    expect(matchToken("|", entries)?.name).toBe("겉뜨기");
    expect(matchToken("M1R", entries)?.sym).toBe("R");
    expect(matchToken("cut", entries)).toBeNull();
    expect(textAt([t("SSK", 100, 50, 16, 6), t("12", 90, 50)], 108, 47)?.str).toBe("SSK");
  });
  it("finds grid lattice and ignores knit bars at cell centers", () => {
    // 칸 너비 10, 격자선 x=5,15,25…; 칸 가운데(10, 30)에 '|' 획
    const dark = (x: number) => x % 10 === 5 || x === 10 || x === 30;
    const lat = gridLattice((x) => dark(x), 0, 100, 0, 40)!;
    expect(lat.w).toBeCloseTo(10, 0);
    expect(lat.off).toBeCloseTo(5, 0);
  });
});

import { parseToUnicode, makeDecoder } from "../src/fontfix";
import { unreadable } from "../src/symbols";
describe("font rescue", () => {
  it("reads ToUnicode and fills gaps in unicode-ordered runs", () => {
    const m = parseToUnicode("beginbfchar\n<31B0> <C548>\n<238F> <B728>\n<1A98> <AE30>\nendbfchar\nbeginbfrange\n<0030> <0032> <0041>\nendbfrange");
    expect(m.get(0x31b0)).toBe("안");
    expect(m.get(0x31)).toBe("B");
    m.set(0x18f1, "겉");
    const dec = makeDecoder(m);
    // 겉(6385=0x18F1)…기(6808=0x1A98) 사이가 유니코드와 같은 간격 → 그 사이 글자 번호도 읽힌다
    expect(dec(6385 + 10)).toBe(String.fromCharCode("겉".charCodeAt(0) + 10));
    expect(unreadable("ㆰ⎐᪘")).toBe(true);
    expect(unreadable("안뜨기")).toBe(false);
  });
});

describe("written swatch", () => {
  it("swatch instructions become the 스와치 tab, first", () => {
    const secs = localParseLines([
      { t: "뒷판", pg: 3 }, { t: "1단: 겉뜨기", pg: 3 }, { t: "2단: 안뜨기", pg: 3 },
      { t: "[게이지 스와치]", pg: 2 }, { t: "1단: 30코 기초코, 겉뜨기", pg: 2 }, { t: "2~30단: 메리야스뜨기 (30코)", pg: 2 },
    ]);
    const merged = mergeSections([], secs);
    expect(merged[0].name).toBe("스와치");
    expect(merged[0].rows[1]).toMatchObject({ from: 2, to: 30, stitches: "30코" });
  });
});

import { detectGrid } from "../src/drawing";
describe("photo grid detection", () => {
  it("finds cell count and area of a chart with margins", () => {
    // 여백 30px, 칸 11.3px, 24코 × 18단, 칸 색은 두 가지 무늬, 1px 회색 격자선
    const cw = 11.3, cols = 24, rows = 18, ox = 30, oy = 22;
    const W = Math.round(ox * 2 + cols * cw), H = Math.round(oy * 2 + rows * cw);
    const lum = (x: number, y: number) => {
      const gx = (x - ox) / cw, gy = (y - oy) / cw;
      if (gx < 0 || gy < 0 || gx >= cols || gy >= rows) return 250; // 여백
      if (gx % 1 < 1 / cw || gy % 1 < 1 / cw) return 120; // 격자선
      return (Math.floor(gx) * 7 + Math.floor(gy) * 3) % 5 < 2 ? 40 : 235;
    };
    const g = detectGrid(lum, W, H)!;
    expect(g.cols).toBe(cols);
    expect(g.rows).toBe(rows);
    expect(Math.abs(g.x - ox)).toBeLessThan(3);
    expect(Math.abs(g.w - cols * cw)).toBeLessThan(cw);
  });
});

import { quantizeAuto } from "../src/drawing";
describe("auto color count", () => {
  it("finds 3 colors (red, blue, white) and 2 for two-tone", () => {
    const n = (c: [number, number, number], k: number) => Array.from({ length: k }, (_, i) => [c[0] + (i % 7) - 3, c[1] + (i % 5) - 2, c[2] + (i % 3) - 1] as [number, number, number]);
    expect(quantizeAuto([...n([245, 245, 245], 300), ...n([178, 58, 72], 120), ...n([47, 93, 138], 90)])).toHaveLength(3);
    expect(quantizeAuto([...n([245, 245, 245], 300), ...n([20, 22, 35], 200)])).toHaveLength(2);
  });
});

describe("cast-on row and start side", () => {
  it("코잡기가 1단 + 2단 안면부터 → row1 cast-on, row2 WS, odd rows RS", () => {
    const { rows, secs } = expand([{ name: "스와치", rows: [
      { from: 1, to: 1, text: "◈ 코잡기가 1단이에요. 2단은 안면에서 시작해요." }, { from: 2, to: 31, text: "차트대로" }] }]);
    expect(rows[0].castOn).toBe(true);
    expect(rows[1].side).toBe("WS");
    expect(secs["스와치"].odd).toBe("RS");
    const p = newPattern({ id: "x", name: "x", rows, secs });
    expect(sideOf(p, rows[1])).toBe("WS");
    expect(sideOf(p, rows[2])).toBe("RS");
  });
});

describe("도안 정보", () => {
  it("치수·실·바늘·게이지 줄만 모으고 단은 빼요", async () => {
    const { extractInfo } = await import("../src/parse");
    const t = ["L 사이즈: 가슴둘레 110cm(실제 가슴둘레보다 +20cm 여유 권장)", "사용 실: 메리노 DK 6볼", "바늘: 4mm 줄바늘", "게이지", "1단: 겉뜨기 (110코)", "뒷판", "게이지: 메리야스 22코 30단", "Using 3.00mm hook and CC, work 6dc into mr.", "바늘에 100코가 있습니다. 실을 자르고 코를 쉼코로 둡니다."].join("\n");
    const info = extractInfo(t).split("\n");
    expect(info).toEqual(["L 사이즈: 가슴둘레 110cm(실제 가슴둘레보다 +20cm 여유 권장)", "사용 실: 메리노 DK 6볼", "바늘: 4mm 줄바늘", "게이지: 메리야스 22코 30단"]);
  });
  it("사이즈를 고르면 내 사이즈 숫자만, 다른 사이즈 줄은 빼요", async () => {
    const { extractInfo } = await import("../src/parse");
    const t = ["사이즈 : S (M) L (XL) 2XL (3XL)", "가슴둘레 : 96 (104) 110 (1 0) 126 (136) cm", "S사이즈 [차트 p13]", "M사이즈: 소매 길이 44cm"].join("\n");
    expect(extractInfo(t, "L")).toBe("사이즈 : L\n가슴둘레 : 110 cm");
  });
  it("옛 데이터의 notes는 도안 정보로 옮기고 앱 안내만 남겨요", async () => {
    const { normalize } = await import("../src/model");
    const p = normalize({ id: "x", name: "a", notes: "기기에서 읽었어요 (Claude 안 씀).\nL 사이즈: 가슴둘레 110cm" } as any);
    expect(p.info).toBe("L 사이즈: 가슴둘레 110cm");
    expect(p.notes).toBe("기기에서 읽었어요 (Claude 안 씀).");
  });
});

describe("차트 한 단 → 서술", () => {
  it("겉·안은 개수로 묶고, 안면이면 겉↔안을 바꾸고, 교차뜨기는 약어로", async () => {
    const { rowText } = await import("../src/symbols");
    const st = [
      { name: "겉뜨기", sym: "|", cells: 1 }, { name: "겉뜨기", sym: "|", cells: 1 },
      { name: "안뜨기", sym: "", cells: 1 },
      { name: "오른코 위 2코 교차뜨기 - 2/2 LC", sym: "", cells: 4 },
      { name: "왼코 2코 모아 겉뜨기", sym: "K2tog", cells: 1 },
    ];
    expect(rowText(st, false)).toBe("겉2, 안1, 2/2 LC, K2tog");
    expect(rowText(st.slice(0, 3), true)).toBe("안2, 겉1");
    const k = { name: "겉뜨기", sym: "|", cells: 1 }, pu = { name: "안뜨기", sym: "", cells: 1 };
    expect(rowText([pu, pu, k, pu, k, pu, k, pu, k, pu, k], false)).toBe("안2, (겉1, 안1) 4번 반복, 겉1");
  });
});

describe("배색 격자 크기", () => {
  it("기초코 문장 > 단 끝 콧수에서 파트 콧수", async () => {
    const { partStitches } = await import("../src/model");
    const R = (n: number, t: string, st: string | null = null) => ({ s: "a", n, t, st, side: null, pg: null, ch: null, span: null });
    expect(partStitches([R(1, "4.5mm 바늘로 42코 기초코. 코잡기가 1단입니다.")])).toBe(42);
    expect(partStitches([R(1, "5.5mm 바늘로 110 코를 만듭니다.")])).toBe(110);
    expect(partStitches([R(1, "Cast on 60 sts")])).toBe(60);
    expect(partStitches([R(1, "겉뜨기", "48코"), R(2, "안뜨기", "48코"), R(3, "늘림", "50코")])).toBe(48);
    expect(partStitches([R(1, "겉뜨기")])).toBe(null);
  });
});

describe("서술 줄 나누기", () => {
  it("안내 문장은 따로, 코 지시만 묶음, ' / '는 마커", async () => {
    const { splitNarrative } = await import("../src/chunks");
    const t = "2단에서 표시한 칸 위에 마커를 양쪽에 하나씩 겁니다. (나중에 코 줍는 위치)\n안4, 겉2, 안2 / 안2, 겉9 / 안1, 턴\n차트를 따라 진행 (가장자리 'T' 표시는 차트대로)";
    const r = splitNarrative(t);
    expect(r.notes.length).toBe(2);
    expect(r.chunks).toEqual(["안4", "겉2", "안2 · 마커", "안2", "겉9 · 마커", "안1", "턴"]);
    expect(splitNarrative("겉뜨기 2, 안뜨기 2").chunks).toEqual(["겉뜨기 2", "안뜨기 2"]);
  });
});

describe("단 끝까지 반복 · 공통 단의 준비 문장", () => {
  it("[…]를 단 끝까지 반복은 바늘 콧수로 횟수를 정해 풀어 쓴다", async () => {
    const { splitNarrative } = await import("../src/chunks");
    const r = splitNarrative("큰 줄바늘(5mm)로 바꾸기. [겉6, 안2, 겉2, 안2]를 단 끝까지 반복", 96);
    expect(r.notes).toEqual(["큰 줄바늘(5mm)로 바꾸기."]);
    expect(r.chunks.filter((c) => c === "겉6").length).toBe(8);
    expect(r.chunks[0]).toBe("▸ 1/8회");
    const d = splitNarrative("[ssk, 겉2, k2tog, 안2, 겉2, 안2]를 단 끝까지 반복 (5~10단과 동일)", 96);
    expect(d.chunks.filter((c) => c === "ssk").length).toBe(8);
    // 콧수를 모르거나 나누어떨어지지 않으면 한 묶음 그대로
    expect(splitNarrative("[겉6, 안2, 겉2, 안2]를 단 끝까지 반복", 90).chunks.length).toBe(1);
  });
  it("1~3단 공통의 바늘 바꾸기는 1단에만, 콧수는 앞 단에서", async () => {
    const { rowNarrative, stitchesOnNeedle, spanParts } = await import("../src/model");
    const t = "큰 줄바늘(5mm)로 바꾸기. [겉6, 안2, 겉2, 안2]를 단 끝까지 반복";
    const r1 = { s: "몸통", n: 1, t, st: null, span: [1, 3] } as any, r2 = { ...r1, n: 2 };
    expect(rowNarrative(r1)).toBe(t);
    expect(rowNarrative(r2)).toBe("[겉6, 안2, 겉2, 안2]를 단 끝까지 반복");
    expect(spanParts(t, [1, 3], 2).each).not.toContain("바꾸기");
    const p = { rows: [{ s: "고무단", n: 1, t: "96코 기초코", st: null }, { s: "몸통", n: 0, t: "", st: "96코" }, r1, r2] } as any;
    expect(stitchesOnNeedle(p, r2)).toBe(96);
  });
});

describe("연결 단 조각 이름", () => {
  it("감아코 칸을 '감아코 N코'로, 조각마다 이름과 콧수 묶음", async () => {
    const { labelParts, stitchesThrough } = await import("../src/chunks");
    const t = "왼쪽 앞판 무늬대로 진행하기, 감아코 10 코 만들기, 뒤판 무늬대로 진행하기, 감아코 10 코 만들기, 오른쪽 앞판 뜨기";
    const c = labelParts(["겉4", "안2", "+ ×10", "겉6", "+ ×10", "겉3"], t);
    expect(c).toEqual(["▸ 왼쪽 앞판 6코", "겉4", "안2", "감아코 10코", "▸ 뒤판 6코", "겉6", "감아코 10코", "▸ 오른쪽 앞판 3코", "겉3"]);
    expect(stitchesThrough(c, 4)).toBe(16); // 이름 묶음은 세지 않고 감아코 칸은 센다
    expect(labelParts(["겉4", "+"], "겉뜨기")).toEqual(["겉4", "감아코 1코"]);
  });
});

describe("단 서술 숫자는 게이지 아님", () => {
  it("정수리 줄임 단의 '56코 · 62단'은 게이지가 아니다", async () => {
    const { findGauges } = await import("../src/gauge");
    expect(findGauges("61단 [k2tog, 안1] 7번 반복 (56코) 62단 [겉1, 안1] 7번 반복 (49코)")).toEqual([]);
    expect(findGauges("게이지: 22코 30단 (10cm)").length).toBe(1);
  });
});

describe("서술로 그린 차트", () => {
  it("서술 → 칸: 반복·교차·줄임·콧수 표시", async () => {
    const { cellsOf } = await import("../src/narchart");
    const c = cellsOf("겉1, k2tog, 안2, 2/1 RPC, (겉1, 안1) 2번 반복, SSK, 겉1 (2코 줄음, 바늘에 86코)")!;
    expect(c.length).toBe(1 + 1 + 2 + 3 + 4 + 1 + 1);
    expect(c.filter((x) => x.k === "X").length).toBe(3);
    expect(c[1]).toMatchObject({ k: "S", label: "K2tog" });
    expect(c.find((x) => x.k === "X")!.name).toContain("2/1 RPC");
    expect(cellsOf("[안1, ktbl, 안1, k2togk 2번] 4번 반복")!.length).toBe(28);
    expect(cellsOf("모르는 기법 3코")).toBeNull();
  });
});

describe("원본 쪽에서 이 단 자리", () => {
  it("한 쪽에 다른 사이즈가 섞여 있어도 내 사이즈 구역의 그 단", async () => {
    const { findRowSpot } = await import("../src/pdfgeom");
    const I = (str: string, y: number) => ({ str, x: 40, y, w: 60, h: 10 });
    const items = [I("15단(RS)", 60), I("16단~58단까지 차트를 따라 진행합니다.", 100), I("L사이즈", 160), I("2단(WS)", 200), I("3단(RS)", 230), I("16단~58단까지 차트를 따라 진행합니다.", 400), I("XL사이즈", 500), I("2단(WS)", 540)];
    expect(findRowSpot(items as any, 2, null, "L")).toEqual({ y0: 188, y1: 220 });
    expect(findRowSpot(items as any, 20, [16, 58], "L")!.y0).toBe(388);
    expect(findRowSpot(items as any, 2, null, "M")).toBe(null);
  });
});

describe("여러 단 공통 지시", () => {
  it("매 단 할 일과 다 뜬 뒤 할 일을 나누고, 다른 범위 줄은 뺀다", async () => {
    const { spanParts } = await import("../src/model");
    const t = "16단~58단까지 차트를 따라 진행합니다. 이제 바늘에 96코예요. 실을 자르고 코를 쉼코로 둡니다.\n16단~66단까지 차트를 따라 진행합니다. 실을 자르고 코를 쉼코로 둡니다.\n차트를 따라 진행";
    const r = spanParts(t, [16, 58]);
    expect(r.each).toBe("차트를 따라 진행합니다.");
    expect(r.end).toBe("이제 바늘에 96코예요. 실을 자르고 코를 쉼코로 둡니다.");
    expect(spanParts("차트를 따라 진행", [59, 116]).each).toBe("차트를 따라 진행");
  });
});

describe("사이즈별 치수 표", () => {
  it("사이즈 수만큼 숫자가 있는 치수 줄을 모은다", async () => {
    const { sizeTable } = await import("../src/parse");
    const t = ["사이즈 : S (M) L (XL) 2XL (3XL)", "가슴둘레 : 96 (104) 110 (1 0) 126 (136) cm", "(실제 가슴둘레보다 +20cm 정도 여유를 권장합니다.)", "총 기장 : 55 (57) 59 (61) 63 (66) cm *카라포함", "게이지 : 20코 26단"].join("\n");
    const r = sizeTable(t)!;
    expect(r.order).toEqual(["S", "M", "L", "XL", "2XL", "3XL"]);
    expect(r.rows.map((x) => x.label)).toEqual(["가슴둘레", "총 기장"]);
    expect(r.rows[0].values.map(String)).toEqual(["96", "104", "110", "NaN", "126", "136"]);
    expect(r.rows[1].unit).toBe("cm");
  });
});

describe("스와치로 사이즈 다시 고르기", () => {
  it("내 콧수가 적으면(헐렁) 작은 사이즈를 권한다", async () => {
    const { sizeAdvice } = await import("../src/gauge");
    const r = sizeAdvice(["S", "M", "L", "XL"], [96, 104, 110, NaN], "L", { st: 18, rows: 23 }, { st: 17, rows: 23 });
    expect(r.list.map((x) => x.mine).slice(0, 3)).toEqual([101.6, 110.1, 116.5]);
    expect(r.best).toBe("M");
    expect(sizeAdvice(["S", "M", "L"], [96, 104, 110], "L", { st: 18, rows: 23 }, { st: 18, rows: 23 }).best).toBe("L");
  });
});

describe("기호표 범위", () => {
  it("약어표 블록 아래 다른 내용(머리말·큰 간격)은 넣지 않는다", async () => {
    const { findLegend } = await import("../src/pdfgeom");
    const I = (str: string, x: number, y: number, w = 120) => ({ str, x, y, w, h: 9 });
    const items = [I("ABBREVIATIONS", 40, 100)];
    for (let k = 0; k < 9; k++) items.push(I(`Alt = Alternate ${k}`, 40, 112 + k * 11), I(`P = Purl ${k}`, 200, 112 + k * 11), I(`Ssk = Slip ${k}`, 360, 112 + k * 11));
    items.push(I("SIZES", 40, 225), I("To fit bust measurement 32-34 in", 40, 237, 500), I("Finished bust 40 in", 40, 248, 500));
    const lg = findLegend(items as any)!;
    expect(lg.y1).toBeLessThan(220);
    expect(lg.x1).toBeLessThan(500);
  });
});

describe("길이로 정한 반복 풀기", () => {
  it("Rep last 2 rows for 2\" [5 cm], ending on a 2nd row → 게이지 16단/10cm면 8단까지, 뒤 단은 밀린다", async () => {
    const { newPattern, expandLengthRepeats, partRows } = await import("../src/model");
    const R = (s: string, n: number, t: string) => ({ s, n, t, st: null, side: null, pg: null, ch: null, span: null });
    const p = newPattern({ id: "x", name: "x", rows: [
      R("rib", 1, "1st row: (RS). *K2. P2. Rep from * to last 2 sts. K2."),
      R("rib", 2, "2nd row: *P2. K2. Rep from * to last 2 sts. P2."),
      R("rib", 3, "Rep last 2 rows (K2. P2) ribbing for 2\" [5 cm], ending on a 2nd row and dec 1 st."),
      R("rib", 4, "Bind off."),
    ] as any, gauges: [{ label: "st", pattern: { st: 12, rows: 16 }, before: null, after: null }] });
    p.done["rib#4"] = 1;
    expandLengthRepeats(p);
    const rows = partRows(p, "rib");
    expect(rows.map((r) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(rows[2].t).toBe("*K2. P2. Rep from * to last 2 sts. K2.");
    expect(rows[3].t).toBe("*P2. K2. Rep from * to last 2 sts. P2.");
    expect(rows[7].t).toMatch(/dec 1 st/);
    expect(rows[8].t).toBe("Bind off.");
    expect(p.done["rib#9"]).toBe(1);
    expandLengthRepeats(p); // 다시 해도 그대로
    expect(partRows(p, "rib").length).toBe(9);
  });
});

describe("완성 시간·페이스", () => {
  it("작업 기록으로 걸린 시간, 단 끝 콧수로 뜬 코 수", async () => {
    const { newPattern, finishText, partStats } = await import("../src/model");
    const R = (n: number, t: string, st: string | null = null) => ({ s: "a", n, t, st, side: null, pg: null, ch: null, span: null });
    const p = newPattern({ id: "x", name: "x", rows: [R(1, "40코 기초코"), R(2, "겉뜨기"), R(3, "겉뜨기", "40코"), R(4, "안뜨기", "40코")] as any });
    const t0 = 1_000_000;
    // 단마다 10분, 3단과 4단 사이에 2시간 쉼
    p.done["a#1"] = t0; p.done["a#2"] = t0 + 600000; p.done["a#3"] = t0 + 1200000; p.done["a#4"] = t0 + 1200000 + 600000 + 7200000;
    p.fin["a"] = p.done["a#4"];
    // 스톱워치를 안 켰으면 단 완료 시각이 있어도 시간·페이스에 넣지 않는다
    const st = partStats(p, "a");
    expect(st.ms).toBe(0);
    expect(st.rows).toBe(0);
    expect(st.skipped).toBe(4);
    expect(finishText(p, "a")).toBeNull();
    // 시작·중지 버튼을 썼으면 켜 둔 시간만, 켜 둔 동안 뜬 단만
    const { workStart, workStop } = await import("../src/model");
    workStart(p, p.done["a#1"] - 600000); workStop(p, p.done["a#3"]);
    workStart(p, p.done["a#4"] - 900000); workStop(p, p.done["a#4"]);
    const st2 = partStats(p, "a");
    expect(Math.round(st2.ms / 60000)).toBe(45);
    expect(st2.rows).toBe(4);
    expect(finishText(p, "a")).toContain("실제 뜬 시간 45분");
  });
});

describe("사이즈별 차트 범위", () => {
  it("차트 아래 XL · 2/3XL · 4/5XL 선 → 내 사이즈 시작선부터", async () => {
    const { sizeMarks, sizeRange } = await import("../src/pdfgeom");
    const c = { a: 300, b: -10, nMin: 1, nMax: 20, x0: 20, x1: 520, axes: [515] } as any; // 1단 y=290
    const I = (str: string, x: number, y: number) => ({ str, x, y, w: 14, h: 6 });
    const items = [I("XL", 393, 305), I("2/3XL", 450, 305), I("4/5XL", 497, 305), I("Start Here", 480, 318)];
    expect(sizeMarks(items as any, c).map((m) => m.sizes.join(","))).toEqual(["XL", "2XL,3XL", "4XL,5XL"]);
    const r = sizeRange(items as any, c, "2XL")!;
    expect(r[1]).toBe(457);
    expect(r[0]).toBe(20);
    expect(sizeRange(items as any, c, "M")).toBe(null);
  });
});

describe("스트레칭 알림", () => {
  it("10분 넘게 빈 곳에서 끊어 쉬지 않고 뜬 시간을 센다", async () => {
    const { newPattern, continuousKnitMs } = await import("../src/model");
    const p = newPattern({ id: "x", name: "x" });
    const now = 10_000_000;
    p.done = { "a#1": now - 3600000, "a#2": now - 35 * 60000, "a#3": now - 25 * 60000, "a#4": now - 15 * 60000, "a#5": now - 5 * 60000 };
    expect(continuousKnitMs(p, now) / 60000).toBe(35);
    expect(continuousKnitMs(p, now + 20 * 60000)).toBe(0);
  });
});

describe("원하는 만큼 뜨는 단 늘리고 줄이기", () => {
  it("두 단 반복이면 번갈아 더하고, 뒤 단과 완료 기록이 밀린다", async () => {
    const { newPattern, addRowAfter, removeRow, partRows } = await import("../src/model");
    const R = (n: number, t: string, ln?: string) => ({ s: "a", n, t, st: null, side: null, pg: null, ch: null, span: null, ...(ln ? { ln } : {}) });
    const p = newPattern({ id: "x", name: "x", rows: [R(1, "K2. P2."), R(2, "P2. K2."), R(3, "K2. P2.", "길이"), R(4, "P2. K2.\nRep for 2in", "길이"), R(5, "Bind off.")] as any });
    p.done["a#5"] = 9;
    addRowAfter(p, "a", 4);
    expect(partRows(p, "a").map((r) => r.t.split("\n")[0])).toEqual(["K2. P2.", "P2. K2.", "K2. P2.", "P2. K2.", "K2. P2.", "Bind off."]);
    expect(p.done["a#6"]).toBe(9);
    removeRow(p, "a", 5);
    expect(partRows(p, "a").map((r) => r.n)).toEqual([1, 2, 3, 4, 5]);
    expect(p.done["a#5"]).toBe(9);
  });
});

describe("타이머로 쉬지 않고 뜬 시간", () => {
  it("10분 안에 다시 시작한 구간은 이어서, 그보다 길게 쉬면 끊는다", async () => {
    const { newPattern, continuousKnitMs, workStart, workStop } = await import("../src/model");
    const p = newPattern({ id: "x", name: "x" });
    const M = 60000, t0 = 100 * M;
    workStart(p, t0); workStop(p, t0 + 30 * M);            // 30분 → 스트레칭 알림에서 멈춤
    workStart(p, t0 + 33 * M);                              // 3분 쉬고 다시
    expect(continuousKnitMs(p, t0 + 63 * M) / M).toBe(60);  // 이어서 60분
    workStop(p, t0 + 63 * M);
    workStart(p, t0 + 90 * M);                              // 27분 쉼 → 새로
    expect(continuousKnitMs(p, t0 + 100 * M) / M).toBe(10);
    workStop(p, t0 + 100 * M);
    expect(continuousKnitMs(p, t0 + 125 * M)).toBe(0);      // 멈추고 25분 지남
  });
});

describe("약어표 기호표", () => {
  it("여러 단의 '약어 = 뜻'을 항목마다, 이어지는 줄은 같은 단 앞 항목에", async () => {
    const { legendEntries, matchToken } = await import("../src/symbols");
    const I = (str: string, x: number, y: number, w = 60) => ({ str, x, y, w, h: 9 });
    const items = [
      I("Alt = Alternate(ing)", 40, 112, 90), I("P = Purl", 200, 112, 40), I("Ssk = Slip next", 360, 112, 70),
      I("Beg = Begin(ning)", 40, 123, 80), I("P2tog = Purl next", 200, 123, 80), I("2 stitches knitwise", 360, 123, 90),
      I("K2tog = Knit next", 40, 134, 80), I("2 stitches together", 200, 134, 90), I("one at a time.", 360, 134, 70),
    ];
    const e = legendEntries(items as any, { x0: 0, y0: 100, x1: 500, y1: 140 });
    expect(e.map((x) => x.sym)).toEqual(["Alt", "P", "Ssk", "Beg", "P2tog", "K2tog"]);
    expect(e.find((x) => x.sym === "Ssk")!.name).toBe("Slip next 2 stitches knitwise one at a time.");
    expect(e.find((x) => x.sym === "P2tog")!.name).toBe("Purl next 2 stitches together");
    expect(matchToken("k2tog", e)!.sym).toBe("K2tog");
  });
});

describe("스톱워치 없이 뜬 단은 페이스에서 빼기 · 남은 시간", () => {
  it("꺼져 있을 때 완료한 단은 단·콧수에서 빠지고, 남은 단은 그 페이스로", async () => {
    const { newPattern, partStats, workStart, workStop, etaText } = await import("../src/model");
    const R = (n: number) => ({ s: "a", n, t: "겉뜨기", st: "40코", side: null, pg: null, ch: null, span: null });
    const p = newPattern({ id: "x", name: "x", rows: [1, 2, 3, 4, 5, 6].map(R) as any });
    const M = 60000, t0 = 1_000_000;
    workStart(p, t0); p.done["a#1"] = t0 + 10 * M; p.done["a#2"] = t0 + 20 * M; workStop(p, t0 + 20 * M);
    p.done["a#3"] = t0 + 200 * M; // 스톱워치 없이
    const st = partStats(p, "a");
    expect(st.rows).toBe(2);
    expect(st.stitches).toBe(80);
    expect(st.skipped).toBe(1);
    expect(Math.round(st.ms / M)).toBe(20);
    // 남은 3단(120코), 페이스 80코/20분 → 30분
    expect(etaText(p, "a")).toBe("이 파트 남은 3단(120코) · 지금 페이스로 약 30분 · 시간당 약 240코");
    // 완성 문구: 스톱워치 없이 뜬 1단(40코)도 같은 페이스로 어림해 전체 시간에
    const { finishText } = await import("../src/model");
    expect(finishText(p, "a")).toContain("스톱워치 없이 뜬 1단은 같은 페이스로 약 10분 → 전체 약 30분");
  });
});

describe("무늬 스와치 게이지 (전체 크기를 재는)", () => {
  it("42코 30단 (19 x 13cm)은 스와치 크기로, 잰 cm는 10cm 게이지로", async () => {
    const { findGauges, swatchToGauge, gaugeToSwatch, swatchFromLabel } = await import("../src/gauge");
    const g = findGauges("게이지 : 20코 26단 (4.5mm 바늘, 10 x 10cm 메리야스뜨기) 42코 30단 (4.5mm 바늘, 19 x 13cm 무늬게이지)");
    expect(g[0].swatch).toBeUndefined();
    expect(g[1].swatch).toEqual({ st: 42, rows: 30, w: 19, h: 13 });
    expect(swatchToGauge(g[1].swatch!, 19, 13)).toEqual({ st: 22.1, rows: 23.1 });
    expect(gaugeToSwatch(g[1].swatch!, { st: 19, rows: 20 })).toEqual({ w: 22.1, h: 15 });
    const old = swatchFromLabel({ label: "무늬 (원문 42코 30단 / 19×13cm)", pattern: { st: 22.1, rows: 23.1 }, before: null, after: null });
    expect(old.label).toBe("무늬");
    expect(old.swatch).toEqual({ st: 42, rows: 30, w: 19, h: 13 });
  });
});

import { findEase, recommendSize, needleMm } from "../src/gauge";
describe("신체 사이즈로 추천", () => {
  it("도안의 여유분을 찾는다", () => {
    expect(findEase("가슴둘레 : 96 (104) 110 cm\n(실제 가슴둘레보다 +20cm 정도 여유를 권장합니다.)")).toBe(20);
    expect(findEase("여유분 10cm 권장")).toBe(10);
    expect(findEase("Choose a size with 15 cm positive ease")).toBe(15);
    expect(findEase("가슴둘레 104cm")).toBeNull();
  });
  it("몸 + 여유에 맞는 사이즈 (게이지 반영)", () => {
    const order = ["S", "M", "L", "XL", "2XL", "3XL"], v = [96, 104, 110, 120, 126, 136];
    expect(recommendSize(order, v, 85, 25).best).toBe("L"); // 110 → 110
    expect(recommendSize(order, v, 87, 25).best).toBe("L"); // 112: L은 2cm 작음, XL은 8cm 큼 → L
    expect(recommendSize(order, v, 89, 25).best).toBe("XL"); // 114: L은 4cm 작음 → XL
    // 내 게이지가 느슨하면(도안 20코, 내 19코) 같은 콧수로 더 크게 → 한 사이즈 작게
    expect(recommendSize(order, v, 85, 25, 20 / 19).best).toBe("M"); // M 104×1.053=109.5
    // 품(반 둘레) 표
    expect(recommendSize(["S", "M"], [52, 58], 92, 20, 1, true).best).toBe("M");
  });
  it("바늘 숫자", () => { expect(needleMm("5.5mm")).toBe(5.5); expect(needleMm("4,5 mm")).toBe(4.5); expect(needleMm("")).toBeNull(); });
});

import { resetPart as _resetPart } from "../src/model";
it("파트 진행 초기화: 그 파트만 지운다", async () => {
  const { newPattern, key: k } = await import("../src/model");
  const p = newPattern({ id: "r", name: "r" });
  p.rows = [1, 2, 3].map((n) => ({ s: "A", n, t: "", st: null, side: null, pg: null, ch: null, span: null })).concat([{ s: "B", n: 1, t: "", st: null, side: null, pg: null, ch: null, span: null }]);
  p.done = { [k("A", 1)]: 1, [k("A", 2)]: 2, [k("B", 1)]: 3 };
  p.part = { [k("A", 3)]: { i: 1, t: 4 } };
  p.fin = { A: 5, B: 6 };
  p.pos = { A: 3, B: 1 };
  p.log = [{ a: 1, b: 2, s: "A", from: 1, to: 3 }, { a: 1, b: 2, s: "B", from: 1, to: 2 }];
  _resetPart(p, "A");
  expect(p.done).toEqual({ [k("B", 1)]: 3 });
  expect(p.part).toEqual({});
  expect(p.fin).toEqual({ B: 6 });
  expect(p.pos.A).toBe(1);
  expect(p.log.map((l) => l.s)).toEqual(["B"]);
});

it("n단을 떴거나 n단으로 건너뛰면 그 앞 단은 다 뜬 것", async () => {
  const { newPattern, key: k, stepNext, markBefore, EARLIER, partStats } = await import("../src/model");
  const p = newPattern({ id: "m", name: "m" });
  p.rows = [1, 2, 3, 4, 5].map((n) => ({ s: "A", n, t: "겉10", st: null, side: null, pg: null, ch: null, span: null }));
  p.tab = "A"; p.pos = { A: 4 };
  stepNext(p, 1000);
  expect([1, 2, 3].map((n) => p.done[k("A", n)])).toEqual([EARLIER, EARLIER, EARLIER]);
  expect(p.done[k("A", 4)]).toBe(1000);
  expect(partStats(p, "A").rows).toBe(0); // 스톱워치를 안 켰으니 시간·페이스 없음
  expect(partStats(p, "A").skipped).toBe(1); // 시각 모르는 단(앞서 뜸)은 아예 세지 않음
  const q = newPattern({ id: "q", name: "q" });
  q.rows = p.rows;
  expect(markBefore(q, "A", 3)).toBe(2);
});

it("기기 사본과 저장소 도안 맞추기 (예전 사본이 새 도안을 덮어쓰지 않게)", async () => {
  const { newPattern, reconcile } = await import("../src/model");
  const mk = (rev: number, at: number, t: string) => { const p = newPattern({ id: "k", name: "k" }); p.rows = [{ s: "A", n: 1, t, st: null, side: null, pg: null, ch: null, span: null }]; p.rev = rev; p.updatedAt = at; p.tab = "A"; return p; };
  // 저장소가 새 서술(rev 큼), 이 기기는 진행만 더 최근
  const local = mk(1, 200, "old"); local.done = { "A#1": 150 }; local.pos = { A: 1 };
  const remote = mk(2, 100, "new");
  let r = reconcile(local, remote);
  expect(r.pattern.rows[0].t).toBe("new");
  expect(r.pattern.done).toEqual({ "A#1": 150 });
  expect(r.push).toBe(true);
  // 오래 안 연 기기(진행이 옛것)가 새 도안을 받으면: 진행도 저장소 것
  const stale = mk(1, 50, "old"); stale.done = { "A#1": 40 }; stale.pos = { A: 1 };
  const fresh = mk(2, 300, "new"); fresh.done = { "A#1": 40, "A#2": 250 } as any; fresh.pos = { A: 3 };
  r = reconcile(stale, fresh);
  expect(r.pattern.rows[0].t).toBe("new"); expect(r.pattern.pos).toEqual({ A: 3 });
  // 저장소가 더 최근(같은 rev): 받기만
  r = reconcile(mk(1, 100, "a"), mk(1, 200, "b"));
  expect(r.pattern.rows[0].t).toBe("b"); expect(r.push).toBe(false);
  // 이 기기가 더 최근: 올리기
  r = reconcile(mk(1, 300, "a"), mk(1, 200, "b"));
  expect(r.pattern.rows[0].t).toBe("a"); expect(r.push).toBe(true);
});

it("완료한 파트 뒤에 단이 덧붙으면 완료를 풀고, 안 뜬 단으로 옮기면 '다음 단'이 나온다", async () => {
  const { newPattern, reconcile, jumpTo, stepNext, currentRow } = await import("../src/model");
  const row = (n: number) => ({ s: "A", n, t: "겉뜨기", st: null, side: null, pg: null, ch: null, span: null });
  const local = newPattern({ id: "k", name: "k" });
  local.rows = [row(1), row(2)]; local.tab = "A"; local.pos = { A: 2 }; local.done = { "A#1": 1, "A#2": 2 }; local.fin = { A: 3 }; local.rev = 1;
  const remote = newPattern({ id: "k", name: "k" });
  remote.rows = [row(1), row(2), row(3), row(4)]; remote.rev = 2; remote.tab = "A";
  const m = reconcile(local, remote).pattern;
  expect(m.fin.A).toBeUndefined();
  expect(currentRow(m, "A")?.n).toBe(2);
  // 완료 표시가 남은 채로 안 뜬 단으로 옮겨도 완료가 풀린다
  const q = newPattern({ id: "q", name: "q" });
  q.rows = [row(1), row(2), row(3)]; q.tab = "A"; q.pos = { A: 1 }; q.done = { "A#1": 1 }; q.fin = { A: 5 };
  jumpTo(q, "A", 2);
  expect(q.fin.A).toBeUndefined();
  expect(stepNext(q, 10)).not.toBe("next-part");
  expect(currentRow(q, "A")?.n).toBe(3);
});

describe("영어 서술 → 한국어 형식 (약어는 영어 그대로)", () => {
  it("흔한 지시", async () => {
    const { koreanizeRow } = await import("../src/koreanize");
    expect(koreanizeRow("Inc Row 1 (RS): K4, [k1, M1L, k1] to last 3 sts, k3—127 sts.")).toBe("Inc Row 1: 겉4, [겉1, M1L, 겉1]을 끝 3코 전까지 반복, 겉3 (바늘에 127코)");
    expect(koreanizeRow("Row 1 (WS): P1, [k1, p1] to end.")).toBe("안1, [겉1, 안1]을 끝까지 반복.");
    expect(koreanizeRow("K2, [k2, yo, k9, yo, k1] 17 times across, k3")).toBe("겉2, [겉2, yo, 겉9, yo, 겉1] 17번 반복, 겉3");
    expect(koreanizeRow("Dec Rnd: Ssk, knit to last 2 sts, k2tog")).toBe("Dec Rnd: Ssk, 끝 2코 전까지 겉뜨기, k2tog");
    expect(koreanizeRow("Short Row 1 (RS): Knit to m, sm, knit to m, rm, turn work.")).toBe("Short Row 1: 마커까지 겉뜨기, sm, 마커까지 겉뜨기, rm, 턴.");
    expect(koreanizeRow("겉2, 안2 반복")).toBe("겉2, 안2 반복");
  });
});

it("n단부터 다시 뜨기: n단과 그 뒤 기록만 지운다", async () => {
  const { newPattern, key: k, rewindTo } = await import("../src/model");
  const p = newPattern({ id: "w", name: "w" });
  p.rows = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ s: "A", n, t: "겉10", st: null, side: null, pg: null, ch: null, span: null }));
  p.done = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [k("A", n), n]));
  p.part = { [k("A", 8)]: { i: 1, t: 9 }, [k("A", 3)]: { i: 0, t: 1 } };
  p.pos = { A: 8 }; p.fin = { A: 10 };
  expect(rewindTo(p, "A", 5)).toBe(3);
  expect(Object.keys(p.done).sort()).toEqual([k("A", 1), k("A", 2), k("A", 3), k("A", 4)].sort());
  expect(p.part).toEqual({ [k("A", 3)]: { i: 0, t: 1 } });
  expect(p.pos.A).toBe(5); expect(p.fin.A).toBeUndefined();
});

describe("여러 형식의 사이즈별 가슴둘레 (추천 사이즈용)", () => {
  it("인치·cm 함께, 숫자 사이즈, 글자 사이즈, 두 줄, 몸 치수 범위", async () => {
    const { sizeChart } = await import("../src/parse");
    const a = sizeChart("SIZES XS (S, M, L)\nCHEST Approx. 34 (37, 41, 44) in / 86 (94, 104, 112) cm");
    expect(a?.order).toEqual(["XS", "S", "M", "L"]); expect(a?.rows[0].values).toEqual([86, 94, 104, 112]);
    const b = sizeChart("Final bust measurements: (80, 90) 100, 110 (120, 130)\n{140, 150} cm [(31, 35) …]");
    expect(b?.order).toEqual(["80", "90", "100", "110", "120", "130", "140", "150"]);
    const c = sizeChart("Size: A (B) C (D), E (F)\nChest measurement (cm): 70-75 (75-80) 80-85 (85-90), 90-95 (95-100)\nActual circumference of garment (cm): 80 (85) 90 (95),\n100 (105)\nSleeve circumference (cm): 25 (26) 27 (28), 29 (30)");
    expect(c?.order).toEqual(["A", "B", "C", "D", "E", "F"]); expect(c?.rows[0].values).toEqual([80, 85, 90, 95, 100, 105]);
    const d = sizeChart("To fit bust measurement\nS 32-34\" [81-86 cm]\nM 36-38\" [91.5-96.5 cm]\nL 40-42\" [101.5-106.5 cm]");
    expect(d?.body).toBe(true); expect(d?.order).toEqual(["S", "M", "L"]); expect(d?.rows[0].values).toEqual([83.5, 94, 104]);
  });
});

describe("기장 조절 구간 (한 번 더 · 빼기)", () => {
  const mk = async () => {
    const m = await import("../src/model");
    const p = m.newPattern({ id: "r", name: "r" });
    p.rows = Array.from({ length: 10 }, (_, i) => ({ s: "A", n: i + 1, t: "겉10", st: null, side: null, pg: null, ch: null, span: null }));
    p.tab = "A"; p.pos = { A: 1 };
    return { m, p };
  };
  it("한 번 더: 끝 단에서 시작 단으로 돌아가고, 정한 횟수 뒤엔 다음 단으로", async () => {
    const { m, p } = await mk();
    p.rep = { A: { from: 4, to: 6, times: 1 } };
    const seq: number[] = [];
    for (let i = 0; i < 9; i++) { seq.push(p.pos.A); m.stepNext(p, 1000 + i); }
    expect(seq).toEqual([1, 2, 3, 4, 5, 6, 4, 5, 6]);
    expect(p.pos.A).toBe(7);
    expect(m.partProgress(p, "A").total).toBe(13);
    expect(m.partProgress(p, "A").done).toBe(9);
    m.stepPrev(p); expect(p.pos.A).toBe(6); // 7 → 6
  });
  it("뒤로: 한 번 더 회차 첫 단에서 앞 회차 끝 단으로", async () => {
    const { m, p } = await mk();
    p.rep = { A: { from: 4, to: 6, times: 1 } };
    for (let i = 0; i < 6; i++) m.stepNext(p, 1000 + i); // 6단까지 → 4단(한 번 더)
    expect(p.pos.A).toBe(4); expect(m.inExtraPass(p, "A")).toBe(true);
    m.stepPrev(p); expect(p.pos.A).toBe(6); expect(p.rep!.A.pass).toBe(0);
  });
  it("빼기: 구간을 건너뛰고, 건너뛴 단은 뜬 것으로 치지 않음", async () => {
    const { m, p } = await mk();
    p.rep = { A: { from: 4, to: 6, times: -1 } };
    const seq: number[] = [];
    for (let i = 0; i < 4; i++) { seq.push(p.pos.A); m.stepNext(p, 1000 + i); }
    expect(seq).toEqual([1, 2, 3, 7]);
    expect(m.partProgress(p, "A").total).toBe(7);
    m.stepNext(p, 2000); expect(Object.keys(p.done)).not.toContain("A#5");
    m.stepPrev(p); m.stepPrev(p); m.stepPrev(p); expect(p.pos.A).toBe(3); // 9 → 8 → 7 → 3 (빼기 구간 건너뜀)
  });
});

it("기장 조절 구간 추천: 서술이 되풀이되는 주기를 찾는다", async () => {
  const { newPattern, suggestReps } = await import("../src/model");
  const p = newPattern({ id: "g", name: "g" });
  const txt = ["겉2, 안2", "안2, 겉2", "2/2 LC, 안2", "안2, 겉2"];
  p.rows = [{ s: "몸판", n: 1, t: "코잡기 40코", st: null, side: null, pg: null, ch: null, span: null, castOn: true } as any]
    .concat(Array.from({ length: 16 }, (_, i) => ({ s: "몸판", n: i + 2, t: txt[i % 4], st: null, side: null, pg: null, ch: null, span: null })))
    .concat([{ s: "몸판", n: 18, t: "덮어씌우기", st: null, side: null, pg: null, ch: null, span: null }]);
  const r = suggestReps(p);
  expect(r).toEqual([{ s: "몸판", from: 6, to: 9, label: "4단 반복 무늬" }]);
});

it("기장 조절: 무늬 단위 찾기와 cm 추천 옵션", async () => {
  const { gridUnits, lengthOptions, textUnits } = await import("../src/period");
  // 열 0~3: 6단마다 교차, 열 4~7: 4단마다 교차, 가장자리 줄임
  const rows = Array.from({ length: 36 }, (_, i) => {
    const n = i + 1;
    const st: any[] = [];
    for (let c = 0; c < 8; c++) {
      const cross = c < 4 ? n % 6 === 1 : n % 4 === 1;
      st.push({ name: cross ? "2/2 LC" : "겉뜨기", sym: "", cells: 1, x0: c * 5, x1: c * 5 + 5 });
    }
    if (n % 6 === 3) st.push({ name: "k2tog", sym: "", cells: 1, x0: 40, x1: 45 });
    return { n, st };
  });
  const g = gridUnits(rows);
  expect(g.units.map((u) => u.P).sort()).toEqual([4, 6]);
  expect(g.shaping).toContain(3);
  const list = rows.map((r) => ({ n: r.n, s: "몸판", t: "" })) as any;
  const opts = lengthOptions(list, { ...g, src: "chart" }, -5, 24, false, null);
  const best = opts.find((o) => o.best)!;
  expect(best.rows).toBe(12); // 5cm ≈ 12단, 4·6단 무늬 모두 맞음
  expect(best.rep.times).toBe(-1);
  expect(best.rep.to - best.rep.from + 1).toBe(12);
  // 무늬 없는 평면: 2단 단위
  const plain = lengthOptions(list, { units: [], shaping: [], src: "plain" }, 3.4, 30, false, null);
  expect(plain.find((o) => o.best)!.rows).toBe(10);
  expect(plain.find((o) => o.best)!.rep.times).toBe(1);
  // 서술: 4단마다 같은 서술, 차트만 가리키는 단은 무시
  const tl = Array.from({ length: 16 }, (_, i) => ({ n: i + 1, s: "a", t: ["겉2, 안2", "안2, 겉2", "겉2, 안2", "C4F"][i % 4] })) as any;
  expect(textUnits(tl)[0].P).toBe(4);
  const sp = Array.from({ length: 16 }, (_, i) => ({ n: i + 1, s: "a", t: "차트를 따라", span: [1, 16] })) as any;
  expect(textUnits(sp)).toEqual([]);
});

it("길이 지시(36cm가 될 때까지 메리야스로)를 게이지로 단을 풀고, 게이지가 바뀌면 다시 푼다", async () => {
  const { newPattern, expandLengthRepeats, reflowLengthRepeats, partRows } = await import("../src/model");
  const p = newPattern({ id: "k", name: "k" });
  p.secs["몸판"] = { odd: "RS" } as any;
  p.rows = [
    ...Array.from({ length: 20 }, (_, i) => ({ n: i + 1, s: "몸판", t: i % 2 ? "끝까지 안뜨기" : "끝까지 겉뜨기" })),
    { n: 21, s: "몸판", t: "몸판 나눈 단에서 36cm가 될 때까지 메리야스로 뜹니다 (안면 단으로 끝내기) · 10단마다 양쪽 앞단 끝 코에 잠금 핀 계속. 다음은 아이코드.", st: "188코" },
    { n: 22, s: "몸판", t: "아이코드 마감" },
  ] as any;
  p.gauges = [{ label: "메리야스", pattern: { st: 19, rows: 29 }, before: { st: 21.4, rows: 30.8 }, after: null }];
  expandLengthRepeats(p);
  p.done["몸판#25"] = 5;
  let rows = partRows(p, "몸판");
  expect(rows.find((r) => r.n === 111)).toBeTruthy(); // 36 × 3.08 = 110.9 → 111, 안면(짝수)에서 끝나게 112
  const last = rows.filter((r) => r.ln).pop()!;
  expect(last.n).toBe(112);
  expect(last.t).toContain("다음은 아이코드");
  expect(rows.find((r) => r.n === 22)!.t).toBe("끝까지 안뜨기");
  expect(rows.find((r) => r.n === 30)!.t).toContain("잠금 핀");
  expect(rows.find((r) => r.n === 113)!.t).toBe("아이코드 마감");
  // 게이지 바뀜 → 다시 풀기 (진행 기록 유지)
  p.gauges[0].after = { st: 21, rows: 25 };
  reflowLengthRepeats(p);
  rows = partRows(p, "몸판");
  expect(rows.filter((r) => r.ln).pop()!.n).toBe(90);
  expect(rows.find((r) => r.n === 91)!.t).toBe("아이코드 마감");
  expect(p.done["몸판#25"]).toBe(5);
});

it("N단마다 M번 줄임과 이어진 길이 지시를 차례로 푼다 (원통 소매)", async () => {
  const { newPattern, expandLengthRepeats, partRows, flexibleRow } = await import("../src/model");
  const p = newPattern({ id: "s", name: "s" });
  p.secs["소매"] = { odd: "RS", round: true } as any;
  p.rows = [
    { n: 1, s: "소매", t: "코 줍기", castOn: true },
    { n: 2, s: "소매", t: "겨드랑이에서 10cm가 될 때까지 원통 메리야스(겉뜨기만)" },
    { n: 3, s: "소매", t: "줄임단(ssk, 끝 2코 전까지 겉뜨기, k2tog)을 18단마다, 모두 5번 (바늘에 48코)", st: "48코" },
    { n: 4, s: "소매", t: "겨드랑이에서 49cm가 될 때까지 원통 메리야스. 다음은 아이코드." },
    { n: 5, s: "소매", t: "아이코드" },
  ] as any;
  p.gauges = [{ label: "메리야스", pattern: null, before: { st: 21.4, rows: 30.8 }, after: null }];
  expandLengthRepeats(p);
  const rows = partRows(p, "소매");
  const at = (n: number) => rows.find((r) => r.n === n)!;
  expect(at(31).t).toContain("10cm"); // 10cm ≈ 31단
  expect(at(32).t).toContain("18단마다");
  expect(at(50).t).toContain("2/5번째");
  expect(at(104).t).toContain("5/5번째");
  expect(at(104).st).toBe("48코");
  expect(at(151).t).toContain("49cm");
  expect(at(152).t).toBe("아이코드");
  expect(flexibleRow(at(50))).toBe(false);
  expect(flexibleRow(at(140))).toBe(true);
});

it("아이코드 가장자리 메리야스를 길이로 풀면 단마다 가장자리 3코 지시가 붙는다", async () => {
  const { newPattern, expandLengthRepeats, partRows } = await import("../src/model");
  const p = newPattern({ id: "e", name: "e" });
  p.secs["요크"] = { odd: "RS" } as any;
  p.rows = [{ n: 1, s: "요크", t: "끝 3코 전까지 겉뜨기, sl3 wyif" }, { n: 2, s: "요크", t: "5cm가 될 때까지 아이코드 가장자리 메리야스로 뜹니다 (안면 단으로 끝내기)" }] as any;
  p.gauges = [{ label: "메리야스", pattern: null, before: { st: 20, rows: 30 }, after: null }];
  expandLengthRepeats(p);
  const rows = partRows(p, "요크");
  expect(rows.find((r) => r.n === 3)!.t).toBe("끝 3코 전까지 겉뜨기, sl3 wyif");
  expect(rows.find((r) => r.n === 4)!.t).toBe("겉3, 끝 3코 전까지 안뜨기, sl3 wyif");
});

it("한 줄 안의 안내 문장과 코 지시를 나눈다", async () => {
  const { splitNarrative } = await import("../src/chunks");
  const r = splitNarrative("2단 진행시 초록색칸에서 위 시작코에 마커(/)를 각 1개씩 양쪽에 총 2개를 걸어줍니다. (앞판 진행시 코 줍는 가이드가 됩니다) 안4, 겉2, 안2 / 안2, 겉9 / 안1, 턴");
  expect(r.notes).toEqual(["2단 진행시 초록색칸에서 위 시작코에 마커(/)를 각 1개씩 양쪽에 총 2개를 걸어줍니다. (앞판 진행시 코 줍는 가이드가 됩니다)"]);
  expect(r.chunks).toEqual(["안4", "겉2", "안2 · 마커", "안2", "겉9 · 마커", "안1", "턴"]);
  // (겉1, 안1) 4번 반복 같은 괄호는 그대로
  expect(splitNarrative("DS, 안2, 2/1RPC, (겉1, 안1) 4번 반복, 2/1LC, 턴").chunks).toContain("(겉1, 안1) 4번 반복");
});

it("묶음까지 뜬 코 수: 마커 묶음은 0코로 건너뛴다", async () => {
  const { stitchesThrough } = await import("../src/chunks");
  expect(stitchesThrough(["안3 · PM", "PM · 겉2"], 1)).toBe(5);
  expect(stitchesThrough(["안4", "겉2", "마커", "안2", "SM", "겉3"], 5)).toBe(11);
});

it("긴 [ ] N번 반복은 묶음으로 풀어 쓰고 회차 표시를 넣는다 (ktbl, k2togk, N번도 센다)", async () => {
  const { chunksOf, countChunk, stitchesThrough } = await import("../src/chunks");
  const c = chunksOf("[안2, ktbl, 안2, k2togk 2번, 안2, ktbl, 안2, 겉4, 2/2 RC, 2/2 LC, 겉4] 4번 반복");
  expect(c[0]).toBe("▸ 1/4회");
  expect(c.filter((x) => x.startsWith("▸")).length).toBe(4);
  expect(c.length).toBe(4 * 12);
  expect(countChunk("k2togk 2번")).toBe(4);
  expect(countChunk("ktbl")).toBe(1);
  expect(stitchesThrough(c, c.length - 1)).toBe(120);
  expect(chunksOf("(겉1, 안1) 4번 반복")).toEqual(["(겉1, 안1) 4번 반복"]);
});

it("[안1, 겉1] 고무뜨기를 10cm가 될 때까지: 첫 단은 원문, 다음 단부터 반복 묶음만", async () => {
  const { newPattern, expandLengthRepeats, partRows } = await import("../src/model");
  const p = newPattern({ id: "b", name: "b" });
  p.secs["고무단"] = { odd: "RS", round: true } as any;
  p.rows = [{ n: 1, s: "고무단", t: "110코 CO, 원형으로 연결하고 PM. [안1, 겉1] 고무뜨기를 10cm가 될 때까지 반복" }, { n: 2, s: "고무단", t: "겉뜨기하며 10코 늘리기" }] as any;
  p.gauges = [{ label: "메리야스", pattern: { st: 20, rows: 30 }, before: null, after: null }];
  expandLengthRepeats(p);
  const rows = partRows(p, "고무단");
  expect(rows[0].t).toContain("110코 CO");
  expect(rows[1].t).toBe("[안1, 겉1] 끝까지 반복");
  expect(rows.find((r) => r.n === 30)!.t).toBe("[안1, 겉1] 끝까지 반복");
  expect(rows.find((r) => r.n === 31)!.t).toBe("겉뜨기하며 10코 늘리기");
});

it("[ ] 반복형 길이 단도 게이지가 바뀌면 원문을 살려 다시 푼다", async () => {
  const { newPattern, expandLengthRepeats, reflowLengthRepeats, partRows } = await import("../src/model");
  const p = newPattern({ id: "b2", name: "b2" });
  p.secs["고무단"] = { odd: "RS", round: true } as any;
  p.rows = [{ n: 1, s: "고무단", t: "110코 CO. [안1, 겉1] 고무뜨기를 10cm가 될 때까지 반복" }, { n: 2, s: "고무단", t: "다음 단" }] as any;
  p.gauges = [{ label: "메리야스", pattern: { st: 20, rows: 30 }, before: null, after: null }];
  expandLengthRepeats(p);
  p.gauges[0].before = { st: 22, rows: 34 };
  reflowLengthRepeats(p);
  const rows = partRows(p, "고무단");
  expect(rows[0].t).toContain("110코 CO");
  expect(rows.find((r) => r.n === 35)!.t).toBe("다음 단");
});

it("교차 모으기(2/2 kRCtog)·겉1 tbl·중첩 없는 8번 반복 콧수", async () => {
  const { countChunk, chunksOf, stitchesThrough } = await import("../src/chunks");
  expect(countChunk("2/2 kRCtog")).toBe(4);
  expect(countChunk("겉1 tbl")).toBe(1);
  expect(countChunk("C2/2L")).toBe(4);
  const c = chunksOf("[안1, ktbl, 안1, 겉1, k2togk, 겉1, 안1, ktbl, 안1, 2/2 kRCtog, 겉8, 2/2 kLCtog] 4번 반복 (88코)");
  expect(c.length).toBe(4 * 13);
  expect(c.at(-1)).toBe("2/2 kLCtog (88코)");
  expect(stitchesThrough(c, c.length - 1)).toBe(104);
});

it("안내 줄 + '[…] N번 반복' 한 줄이면 안내는 위에, 반복은 묶음으로", async () => {
  const { splitNarrative } = await import("../src/chunks");
  const r = splitNarrative("차트 3 · 1단\n[안1, ktbl, 안1, 겉1, k2togk, 겉1, 안1, ktbl, 안1, 2/2 kRCtog, 겉8, 2/2 kLCtog] 4번 반복 (88코)");
  expect(r.notes).toEqual(["차트 3 · 1단"]);
  expect(r.chunks[0]).toBe("▸ 1/4회");
  expect(r.chunks.length).toBe(52);
});

it("큰 도안은 단 목록을 줄여 올리고 받을 때 그대로 푼다", async () => {
  const { packForRemote, unpackRemote } = await import("../src/remotepack");
  const { newPattern } = await import("../src/model");
  const p = newPattern({ id: "big", name: "big" });
  p.rows = Array.from({ length: 3000 }, (_, i) => ({ s: "몸통", n: i + 1, t: "겉2, 안2, 2/2 LC, 안2, 겉2를 끝까지 반복 — 설명 문장도 조금 붙어 있음 " + i, st: null, side: null, pg: 3, ch: 3, span: null }));
  const body = await packForRemote(p);
  expect(body).not.toBeNull();
  // 한글이 많으면 글자 수가 한도 아래여도 바이트로는 넘는다 → 줄여 올려야 한다
  const ko = newPattern({ id: "ko", name: "ko" });
  ko.info = "가".repeat(100_000);
  expect(typeof (await packForRemote(ko)).allZ).toBe("string");
  expect(body.rows).toEqual([]);
  expect(typeof body.rowsZ).toBe("string");
  expect(new TextEncoder().encode(JSON.stringify(body)).length).toBeLessThan(240_000);
  const back = await unpackRemote(body);
  expect(back.rows).toEqual(p.rows);
  expect(back.rowsZ).toBeUndefined();
  // 작은 도안은 그대로
  const small = newPattern({ id: "s", name: "s" });
  expect((await packForRemote(small)).rowsZ).toBeUndefined();
  // 단 말고 다른 곳(기록·메모)이 커도 전체를 줄여 올린다
  const p2 = newPattern({ id: "big2", name: "big2" });
  p2.info = "도안 앞쪽 설명 ".repeat(30000);
  const b2 = await packForRemote(p2);
  expect(typeof b2.allZ).toBe("string");
  expect(b2.rows).toEqual([]);
  const back2 = await unpackRemote(b2);
  expect(back2.info).toBe(p2.info);
  expect(back2.id).toBe("big2");
});

it("숫자 글꼴이 깨져 기호로 나온 차트 단 번호를 숫자로 되돌린다", async () => {
  const { decodeSymbolDigits, findCharts } = await import("../src/pdfgeom");
  // 글꼴마다 다른 엉뚱한 대응: 숫자 d → 기호
  const encA = "#\"!*)('&%$", encB = "*)('&%$#\"!";
  const enc = (n: number, e: string) => String(n).split("").map((c) => e[+c]).join("");
  const items: any[] = [];
  for (let n = 1; n <= 30; n++) {
    const y = 500 - n * 5;
    for (const x of [50, 300]) items.push({ str: enc(n, encA), x, y, w: 3, h: 2.5, f: "A" });
    for (const x of [400, 650]) items.push({ str: enc(n, encB), x, y: y + 3, w: 3, h: 2.5, f: "B" });
  }
  items.push({ str: "(", x: 100, y: 100, w: 3, h: 10, f: "A" }); // 본문 괄호는 그대로
  const d = decodeSymbolDigits(items);
  expect(d.filter((i) => i.x === 50).map((i) => i.str).slice(0, 3)).toEqual(["1", "2", "3"]);
  expect(d.filter((i) => i.x === 400).map((i) => i.str).slice(-2)).toEqual(["29", "30"]);
  expect(d.find((i) => i.x === 100)!.str).toBe("(");
  expect(findCharts(d, 800).map((c) => [c.nMin, c.nMax])).toEqual([[1, 30], [1, 30]]);
  // 멀쩡한 숫자 페이지는 손대지 않는다
  const plain = Array.from({ length: 30 }, (_, k) => ({ str: String(k + 1), x: 50, y: 500 - k * 5, w: 3, h: 2.5 }));
  expect(decodeSymbolDigits(plain)).toBe(plain);
});

it("면에 따라 다른 기호 설명에서 이 단 쪽만 고른다", async () => {
  const { sideMeaning } = await import("../src/model");
  const v = "1단(WS) = 안면에서 안뜨기 (Purl), 2단(RS) = 겉면에서 실을 뒤에 두고 안뜨기 방향으로 1코 걸러뜨기 (Slip 1)";
  expect(sideMeaning(v, "WS")).toBe("안면에서 안뜨기 (Purl)");
  expect(sideMeaning(v, "RS")).toBe("겉면에서 실을 뒤에 두고 안뜨기 방향으로 1코 걸러뜨기 (Slip 1)");
  expect(sideMeaning("(RS) 겉뜨기 / (WS) 안뜨기", "WS")).toBe("안뜨기");
  expect(sideMeaning("(WS) 안뜨기 (RS) 실을 뒤에 두고 걸러뜨기", "RS")).toBe("실을 뒤에 두고 걸러뜨기");
  expect(sideMeaning("K2tog, 왼코 모아 겉뜨기", "WS")).toBeNull();
});

it("코 지시 없는 설명 문장은 묶음이 아니라 안내로", async () => {
  const { splitNarrative } = await import("../src/chunks");
  const r = splitNarrative("뒷면의 사이즈별 차트를 참고해 독일식 경사뜨기 진행: 차트에 표기된 기호까지 뜬 뒤 화살표가 나오면 편물을 뒤집고, 실을 앞에 둔 채 DS 만들기. 총 6번 진행");
  expect(r.chunks).toEqual([]);
  expect(r.notes.length).toBe(1);
  expect(splitNarrative("겉2, 안2, 겉2").chunks).toEqual(["겉2", "안2", "겉2"]);
});

it("깨진 글자가 섞인 기호 이름을 정리한다", async () => {
  const { cleanBroken } = await import("../src/symbols");
  const B = "\uFFFD";
  expect(cleanBroken(`M${B}L [Make ${B} Left] : 왼코${B}늘리기`)).toBe("M1L [Make 1 Left] : 왼코 늘리기");
  expect(cleanBroken(`K${B}tog [Knit ${B} Stitches Together] : ${B}코${B}왼코${B}모아${B}겉뜨기`)).toBe("K2tog [Knit 2 Stitches Together] : 2코 왼코 모아 겉뜨기");
  expect(cleanBroken(`${B}/${B}RC, 왼코${B}위 1코${B}교차뜨기`)).toBe("1/1RC, 왼코 위 1코 교차뜨기");
  expect(cleanBroken("겉뜨기")).toBe("겉뜨기");
});

import { stitchAxis, chartCaption, partTitleScore } from "../src/pdfgeom";
describe("위로 넓어지는 차트 (앞판 어깨)", () => {
  // 단 1~40, 단 높이 5. 아래 번호는 좁은 부분(코 1~10), 위 번호는 넓은 부분(코 1~30)
  const c = { a: 300, b: -5, nMin: 1, nMax: 40, axes: [20, 330], x0: 10, x1: 340 };
  const num = (v: number, x: number, y: number): TItem => ({ str: String(v), x: x - 2, y, w: 4, h: 3 });
  const items: TItem[] = [
    ...Array.from({ length: 10 }, (_, i) => num(i + 1, 300 - i * 5, 302 + 5)),
    ...Array.from({ length: 30 }, (_, i) => num(i + 1, 300 - i * 5, 300 - 5 * 40 - 5)),
    { str: "왼쪽 앞판", x: 150, y: 320, w: 30, h: 4 },
  ];
  it("아래쪽 단은 아래 번호, 위쪽 단은 위 번호", () => {
    expect(stitchAxis(items, c, 5)?.max).toBe(10);
    expect(stitchAxis(items, c, 35)?.max).toBe(30);
    expect(stitchAxis(items, c)?.max).toBe(10);
  });
  it("차트 아래 이름표로 파트 고르기", () => {
    expect(chartCaption(items, c)).toBe("왼쪽 앞판");
    expect(partTitleScore("왼쪽 어깨·앞판", chartCaption(items, c))).toBeGreaterThan(partTitleScore("오른쪽 어깨·앞판", chartCaption(items, c)));
  });
});

import { wsIncrease, rowText } from "../src/symbols";
describe("안면 단 늘림", () => {
  it("M1L ↔ M1LP, M1R ↔ M1RP", () => {
    expect(wsIncrease("M1L")).toBe("M1LP");
    expect(wsIncrease("M1RP")).toBe("M1R");
    expect(wsIncrease("K2tog")).toBeNull();
  });
  it("차트 글 풀기: 안면 단은 M1LP로", () => {
    const st = [{ sym: "M1L", name: "M1L, 왼코 늘림_겉" }, { sym: "|", name: "겉뜨기" }] as any;
    expect(rowText(st, true)).toContain("M1LP");
    expect(rowText(st, false)).toContain("M1L");
    expect(rowText(st, false)).not.toContain("M1LP");
  });
});

describe("걸러뜨기 이름", () => {
  it("Sl [Slip] 설명에 '뒤에'가 있으면 sl1 wyib", () => {
    expect(rowText([{ sym: "", name: "Sl [Slip] : 실을 뒤에 두고 안뜨기 방향으로 걸러뜨기" }] as any, false)).toBe("sl1 wyib");
  });
});

import { normalize } from "../src/model";
describe("코줍기 표시 정리", () => {
  it("1단 서술에 뜨는 코가 있으면 castOn을 지운다", () => {
    const p = normalize({ id: "x", rows: [
      { s: "A", n: 1, t: "준비: 23코 줍기\n안7, 겉1, 안8", st: null, side: "WS", pg: null, ch: null, span: null, castOn: true },
      { s: "B", n: 1, t: "감아코로 60코 잡기", st: null, side: null, pg: null, ch: null, span: null, castOn: true },
    ] } as any);
    expect(p.rows[0].castOn).toBeUndefined();
    expect(p.rows[1].castOn).toBe(true);
  });
});

it("준비 설명과 '모든 코 안뜨기' 한 줄이 같이 있으면 안뜨기는 코 지시로", () => {
  const r = splitNarrative("준비 (단수에 세지 않음): 98코 코줍기\n모든 코 안뜨기 (98코)");
  expect(r.notes).toEqual(["준비 (단수에 세지 않음): 98코 코줍기"]);
  expect(r.chunks).toEqual(["모든 코 안뜨기 (98코)"]);
});

it("'준비: 코줍기' 다음 줄에 뜨는 지시가 있으면 코줍기 단으로 보지 않는다 (없으면 그대로 코줍기 단)", () => {
  const p = normalize({ id: "z", rows: [
    { s: "B", n: 1, t: "준비 (단수에 세지 않음): 98코 코줍기\n모든 코 안뜨기 (98코)", st: null, side: null, pg: null, ch: null, span: null, castOn: true },
    { s: "B", n: 2, t: "끝까지 겉뜨기", st: null, side: null, pg: null, ch: null, span: null },
    { s: "A", n: 1, t: "98코 코줍기. 모든 코 안뜨기", st: null, side: null, pg: null, ch: null, span: null },
    { s: "A", n: 2, t: "끝까지 겉뜨기", st: null, side: null, pg: null, ch: null, span: null },
  ] } as any);
  expect(p.rows[0].castOn).toBeFalsy();
  expect(p.rows[2].castOn).toBe(true);
});

it("마커 조작·'마커까지 겉뜨기'·'MC로 겉2' 줄은 코 지시로, 앞 이름표는 안내로", () => {
  const a = splitNarrative("Sheep 차트 1단: MC로 겉2, 차트 1~26코를 2번, 1~8코를 1번, 1~25코를 1번 뜨기, MC로 겉2");
  expect(a.notes).toEqual(["Sheep 차트 1단"]);
  expect(a.chunks[0]).toBe("MC로 겉2");
  const b = splitNarrative("[마커 2코 전까지 겉뜨기, M1R, 겉2, SM, 겉2, M1L] 4번 반복, 끝까지 겉뜨기 (8코 늘림)");
  expect(b.notes).toEqual([]);
  expect(b.chunks).toContain("겉2 · SM"); // PM·SM은 코가 아니라 앞 묶음에 붙는다
  expect(b.chunks).not.toContain("SM");
});

it("색 이름으로 쓴 배색 지시도 코 지시 ('황토색으로 겉2')", () => {
  const a = splitNarrative("Sheep 차트 1단: 황토색으로 겉2, 차트 1~26코를 2번, 황토색으로 겉2");
  expect(a.notes).toEqual(["Sheep 차트 1단"]);
  expect(a.chunks[0]).toBe("황토색으로 겉2");
});

it("마커는 묶음에서 떼어 타원 밖 글자로 (splitMarks)", async () => {
  const { splitMarks } = await import("../src/chunks");
  expect(splitMarks("안3 · PM")).toEqual({ lead: [], core: "안3", tail: ["PM"] });
  expect(splitMarks("PM · 겉2")).toEqual({ lead: ["PM"], core: "겉2", tail: [] });
  expect(splitMarks("겉2")).toEqual({ lead: [], core: "겉2", tail: [] });
});

it("색 바꾸기: 모든 단에서 / 이 단만", async () => {
  const { recolorYarnEverywhere, recolorYarnInRow, renameColorInText } = await import("../src/model");
  expect(renameColorInText("MC로 겉2, MC는 자르기", "MC", "황토색")).toBe("황토색으로 겉2, 황토색은 자르기");
  expect(renameColorInText("황토색으로 겉2", "황토색", "노랑")).toBe("노랑으로 겉2");
  const mk = () => ({ colors: [{ code: "황토색", name: null, hex: "#c8923a" }, { code: "하얀색", name: null, hex: "#ffffff" }], info: "황토색 175yd",
    rows: [{ s: "몸통", n: 1, t: "황토색으로 겉2", co: ["황토색"] }, { s: "몸통", n: 2, t: "황토색으로 안2", co: ["황토색"] }] }) as any;
  const a = mk();
  recolorYarnEverywhere(a, "황토색", "겨자색", "#d4a017");
  expect(a.rows.map((r: any) => r.t)).toEqual(["겨자색으로 겉2", "겨자색으로 안2"]);
  expect(a.rows[1].co).toEqual(["겨자색"]);
  expect(a.colors[0]).toMatchObject({ code: "겨자색", hex: "#d4a017", chartHex: "#c8923a" });
  expect(a.info).toBe("겨자색 175yd");
  const b = mk();
  recolorYarnInRow(b, b.rows[0], "황토색", "하얀색", null);
  expect(b.rows[0]).toMatchObject({ t: "하얀색으로 겉2", co: ["하얀색"] });
  expect(b.rows[1]).toMatchObject({ t: "황토색으로 안2", co: ["황토색"] });
  const c = mk();
  recolorYarnInRow(c, c.rows[1], "황토색", "분홍색", "#ff99aa");
  expect(c.colors.map((y: any) => y.code)).toEqual(["황토색", "하얀색", "분홍색"]);
  expect(c.rows[1].co).toEqual(["분홍색"]);
});

it("색 이름이 '색'으로 안 끝나도 ('핑크로 겉5(띠)') 코 지시", () => {
  const a = splitNarrative("Sheep 차트 1단: 핑크로 겉5(띠), 겉2, 차트 1~26코를 2번, 겉2, 겉5(띠)");
  expect(a.notes).toEqual(["Sheep 차트 1단"]);
  expect(a.chunks[0]).toBe("핑크로 겉5(띠)");
});

describe("코줍기·줄임 단계", () => {
  it("'…에서 N코 줍기'와 'N코 줄이기'를 코 단계로 나눈다", () => {
    const a = splitNarrative("준비 설명: 4.5mm 바늘로 3단에 2코 규칙\n감아코 중앙부터 3코 줍기, 뒷판에서 33코 줍기, 앞판에서 51코 줍기, 나머지 감아코 3코 줍기\n모두 90코", null);
    expect(a.chunks).toEqual(["감아코 중앙부터 3코 줍기", "뒷판에서 33코 줍기", "앞판에서 51코 줍기", "나머지 감아코 3코 줍기"]);
    const b = splitNarrative("소매 줄임\n평단에서 1코 줄이기, SM, 대칭 위치에서 1코 줄이기", null);
    expect(b.chunks).toEqual(["평단에서 1코 줄이기 · SM", "대칭 위치에서 1코 줄이기"]);
    expect(splitNarrative("코줍기 설명 문장입니다 여기\n앞판 옆선에서 57코 줍기, 모든 코 kfb", null).chunks).toEqual(["앞판 옆선에서 57코 줍기", "모든 코 kfb"]);
    expect(splitNarrative("설명 문장입니다 여기 길게\n[겉1, sl1 wyif]를 코막음 자리까지 반복, 감아코 6코 (5군데 모두)", null).notes).toEqual(["설명 문장입니다 여기 길게"]);
  });
});

export type Side = "RS" | "WS";

export type Row = {
  s: string; // 파트 이름
  n: number; // 파트 안 단 번호 (차트 단 번호와 같게)
  t: string; // 서술 원문
  st: string | null; // 그 단 끝 콧수 "206코"
  side: Side | null;
  pg: number | null; // 서술이 있는 PDF 쪽(사진이면 몇 번째)
  ch: number | null; // 이 단에 쓰는 차트 PDF 쪽
  span: [number, number] | null; // 범위 지시였으면 원래 범위
  x?: string; // 차트→서술 풀이(점검 결과 포함)
  castOn?: boolean; // 코잡기 자체가 이 단 ("코잡기가 1단") — 뜨는 단이 아님
  auto?: boolean; // 그린 배색에서 자동으로 만든 서술 (격자를 고치면 다시 만든다)
  co?: string[]; // 배색: 이 단에 쓰는 색 기호 (예: ["A","B"])
  lnFrom?: number; // 길이로 푼 단: 원래 한 단이던 번호
  ed?: boolean; // 서술을 바꾼 단 (차트와 달라서 바뀐 서술로 차트를 그려 보여 준다)
  cn?: number; // 차트에서 이 단으로 볼 차트 단 번호 (없으면 n) — 단을 끼워 넣어 번호가 밀린 경우
  refs?: ChartRef[]; // 이 단에서 함께 볼 차트 부분 (코줍기 위치 등): 쪽과 잘라 볼 영역
  ln?: string; // 길이로 정한 반복("for 2\" [5 cm]")을 게이지로 단 수로 푼 단: 그 안내
};

/** 단 카드에 잘라 보여 줄 PDF 영역 (PDF 포인트 단위, 왼쪽 위 기준) */
export type ChartRef = { pg: number; label: string; box: [number, number, number, number] };

/** 배색 도안의 색 (도안 표기 그대로) */
export type Yarn = { code: string; name: string | null; hex: string | null; chartHex?: string | null }; // chartHex: 도안 차트에 칠해진 색 (내 실 색과 다르게 뜰 때 차트 읽기용)

export type SecInfo = { ch?: number | null; round?: boolean; odd?: Side };

export type LogEntry = { a: number; b: number; s: string; from: number; to: number };

export type Legend =
  | { page: number; x0: number; y0: number; x1: number; y1: number; auto?: boolean; v?: number }
  | { none: true };

export type Pattern = {
  id: string;
  name: string;
  size: string;
  notes: string; // 앱이 남기는 안내 (어떻게 읽었는지 등)
  info: string; // 도안 정보: 사이즈별 치수·여유분, 실·바늘, 게이지, 주의 사항 (단 목록과 따로)
  rows: Row[];
  secs: Record<string, SecInfo>;
  tab: string;
  pos: Record<string, number>; // 파트별 현재 단 (rows 안 파트별 인덱스가 아니라 단 번호 n)
  done: Record<string, number>; // "파트#단" → 완료 시각
  fin: Record<string, number>; // 파트 완료 시각
  part: Record<string, { i: number; t: number }>; // 묶음 진행
  log: LogEntry[];
  legend?: Legend;
  colors: Yarn[];
  draw: Record<string, Drawing>; // 파트별 직접 그린 배색 격자
  gauges: GaugeSet[]; // 무늬별 게이지 (도안 · 세탁 전 · 세탁 후)
  work?: { on: number | null; spans: [number, number][] };
  shape?: Record<string, PartShape>; // 파트별 무늬 단위 (기장 조절 추천용)
  rep?: Record<string, Rep>; // 파트별 기장 조절 구간: 한 번 더 뜨기(times>0) · 빼기(times<0) // 뜨개 시작·중지 버튼: 켜 둔 시간만 뜬 시간
  src: "pdf" | "images" | "text" | null;
  srcPages: number | null;
  readPages: number[];
  pdfHash?: string;
  photo?: string | null; // 완성 사진 썸네일 (JPEG data URL) · null = 도안에서 찾아봤지만 없음
  /** 글자를 못 읽는 PDF(숫자 글꼴이 깨진 것)의 차트 테두리를 손으로 적어 둔 것: 쪽 → 격자 바깥선 (pt, 위에서부터) */
  chartBox?: Record<string, ChartBox>;
  remote?: { type: "pdf" | "images"; ids: string[]; sig: string }; // 원본 파일을 아티팩트 저장소에 올린 것 (같은 계정 다른 기기에서 받기)
  rev: number;
  updatedAt: number;
  example?: boolean;
};

/** Claude가 돌려주는 구조 (§4-1) */
export type AiRow = {
  from: number;
  to: number;
  side?: Side | null;
  text: string;
  stitches?: string | null;
  page?: number | null;
  chart?: number | null;
  colors?: string[] | null;
};
export type AiSection = { name: string; chart?: number | null; round?: boolean; rows: AiRow[] };
export type AiResult = { title?: string | null; sections: AiSection[]; notes?: string | null; colors?: Yarn[] | null };

/**
 * 직접 그린 배색 격자. cells는 아래 단부터 한 줄씩(왼→오), 한 글자 = 한 코.
 * "." = 빈칸, "0-9a-z" = colors 배열 인덱스.
 */
export type Drawing = { w: number; h: number; start: number; cells: string; opt?: DrawOpt };

/** 격자 보기·표시 설정 (편집기 ⚙ 설정) */
export type DrawOpt = {
  gauge?: { st: number; rows: number } | null; // 10cm 안 콧수·단수 → 칸 비율
  view?: "grid" | "stitch"; // 칸 그리기: 격자 / 코 모양(V)
  legend?: boolean; // 색 범례 보이기
  outline?: boolean; // 색 경계선 굵게
  rep?: { c0: number; r0: number; c1: number; r1: number } | null; // 반복 단위 표시
  bold?: number; // 굵은 선 간격 (기본 10)
  numEvery?: number; // 번호 간격 (기본: 칸 크기에 따라)
  colsFromLeft?: boolean; // 코 번호 왼쪽부터 (기본 오른쪽부터)
};

/** 기장 조절 구간: from~to단을 times번 더 뜨거나(+) 뺀다(-1). pass: 지금까지 시작한 추가 반복 횟수 */
/** 파트의 무늬 단위 (기기에서 차트·서술을 읽어 찾음): P단마다 되풀이, shaping = 줄임·늘림 단 */
export type PartShape = { units: { P: number; cols: number }[]; shaping: number[]; src: "chart" | "text" | "plain"; at?: number };

export type Rep = { from: number; to: number; times: number; pass?: number; label?: string; keep?: boolean; shift?: { label: string; by: number; P: number }; text?: Record<string, string> }; // text: 추가 회차("x37")·그 뒤 단("61")에 쓸 서술 (줄임 생략·무늬 위치를 맞춰 미리 풀어 둔 것) // shift: 추가 회차부터 끝까지 이 무늬는 차트 n+by단(주기 P)을 보고 떠서 이음매 없이 // keep: 추가 회차에는 줄임·늘림을 하지 않고 콧수 유지

/** 10cm(기본) 안 콧수·단수 */
export type Gauge = { st: number; rows: number };
export type GaugeSet = {
  label: string; // 예: "메리야스", "무늬"
  needle?: string; // 도안 바늘 예: "4.5mm"
  myNeedle?: string; // 내가 스와치를 뜬 바늘
  pattern: Gauge | null; // 도안 게이지
  before: Gauge | null; // 내 스와치 세탁 전
  after: Gauge | null; // 내 스와치 세탁 후
  at?: number; // 마지막 수정 시각
  swatch?: Swatch; // 무늬 스와치: 이 콧수·단수로 떠서 전체 크기를 잰다 (예: 42코 30단 → 19×13cm)
};
/** 스와치를 정해진 콧수·단수로 뜨고 전체 너비·길이(cm)를 재는 게이지 */
export type Swatch = { st: number; rows: number; w: number; h: number };

/** 차트 격자 바깥선 (pt, 쪽 위에서부터): nMin단이 아래(yBot), nMax단이 위(yTop) */
export type ChartBox = { nMin: number; nMax: number; x0: number; x1: number; yTop: number; yBot: number };

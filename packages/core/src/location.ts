/**
 * 复盘本纯入场位置分析引擎（零 IO、零券商依赖）。
 *
 * 根据前一个交易日和当日已收盘的 5 分钟 K 线（不偷看未来），还原入场时刻的：
 * - 交易时段（亚盘 / 欧盘 / 美盘 / 美盘尾）
 * - 前日高低收（PDH / PDL / PDC）与成交量分布（POC / VAH / VAL）
 * - 当日开盘价、亚盘高低点
 * - 当日锚定 VWAP、±1σ / ±2σ 带与近 1 小时斜率
 * - 入场前 2 小时内的流动性扫荡
 * - 与最近关键位的 ATR 距离
 *
 * 适用于 7×24 加密货币（如 Bybit）以及存在周末休市与 Tick 成交量的外汇/黄金/CFD（如 Exness）。
 */

export const AUTO_LOCATION_TAG = /^(位置|时段)·/;
export const LOCATION_ALGO_VERSION = 2;

const M5 = 300_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

export interface LocationBar {
  /** UTC K 线开盘毫秒时间戳 */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** 成交量或 Tick 成交量 */
  v: number;
}

export interface LocationLevels {
  pdh: number | null;
  pdl: number | null;
  pdc: number | null;
  poc: number | null;
  vah: number | null;
  val: number | null;
  open: number | null;
  asiaHigh: number | null;
  asiaLow: number | null;
  vwap: number | null;
  sigma: number | null;
  /** VWAP 最近 1 小时的变化，以 σ 为单位 */
  vwapSlope: number | null;
  /** 最近 14 根 5 分钟 K 线的平均波幅 */
  atr: number | null;
}

export interface LocationContext {
  v: number;
  key: string;
  provider: string;
  symbol: string;
  direction: "long" | "short";
  entryAt: string;
  entry: number;
  computedAt: string;
  /** 使用的前一交易日 UTC 日期（YYYY-MM-DD），外汇跨周末时通常为上周五 */
  prevDayDate?: string | null;
  /** 成交量口径：traded（真实成交量）或 tick（外汇/CFD Tick 成交量） */
  volumeBasis?: "traded" | "tick";
  levels: LocationLevels | null;
  tags: string[];
  notes: string[];
}

export interface AnalyzeLocationOptions {
  /** 前一日最少 5m K 线根数（默认 48；外汇休市日短时可适当降为 24） */
  minPrevBars?: number;
  /** 额外提示（例如 Exness 使用 Tick 成交量、前日跳过周末） */
  extraNotes?: string[];
}

export const utcDayStart = (ms: number): number => Math.floor(ms / DAY) * DAY;

const vwapOf = (bars: LocationBar[]) => {
  let pv = 0;
  let pv2 = 0;
  let vol = 0;
  for (const b of bars) {
    if (!(b.v > 0)) continue;
    const tp = (b.h + b.l + b.c) / 3;
    pv += tp * b.v;
    pv2 += tp * tp * b.v;
    vol += b.v;
  }
  if (vol <= 0) return null;
  const vwap = pv / vol;
  return { vwap, sigma: Math.sqrt(Math.max(0, pv2 / vol - vwap * vwap)) };
};

/** 成交量分布：每根 K 线的量平均摊到覆盖的价格格子里，70% 价值区按 POC 向两侧扩展 */
export const computeVolumeProfile = (bars: LocationBar[], bins = 60) => {
  if (bars.length === 0) return null;
  let hi = -Infinity;
  let lo = Infinity;
  for (const b of bars) {
    if (b.h > hi) hi = b.h;
    if (b.l < lo) lo = b.l;
  }
  if (!(hi > lo)) return null;
  const step = (hi - lo) / bins;
  const vol = new Array<number>(bins).fill(0);
  const cell = (p: number) => Math.min(bins - 1, Math.max(0, Math.floor((p - lo) / step)));
  let total = 0;
  for (const b of bars) {
    if (!(b.v > 0)) continue;
    const a = cell(b.l);
    const z = cell(b.h);
    const share = b.v / (z - a + 1);
    for (let i = a; i <= z; i++) vol[i]! += share;
    total += b.v;
  }
  if (total <= 0) return null;
  let poc = 0;
  for (let i = 1; i < bins; i++) {
    if (vol[i]! > vol[poc]!) poc = i;
  }
  let up = poc;
  let dn = poc;
  let acc = vol[poc]!;
  while (acc < total * 0.7 && (up < bins - 1 || dn > 0)) {
    const above = up < bins - 1 ? vol[up + 1]! : -1;
    const below = dn > 0 ? vol[dn - 1]! : -1;
    if (above >= below) acc += vol[++up]!;
    else acc += vol[--dn]!;
  }
  return {
    poc: lo + (poc + 0.5) * step,
    vah: lo + (up + 1) * step,
    val: lo + dn * step,
  };
};

export const sessionTagOf = (entryAtMs: number): string => {
  const h = new Date(entryAtMs).getUTCHours();
  return h < 8 ? "时段·亚盘" : h < 13 ? "时段·欧盘" : h < 20 ? "时段·美盘" : "时段·美盘尾";
};

/**
 * 分析单笔交易入场时的市场结构位置。
 * @param prev 前一有效交易日的全部 5 分钟 K 线（按时间升序）
 * @param day 入场当日的 5 分钟 K 线（可含入场之后的，会自动截断）
 */
export function analyzeEntryLocation(
  prev: LocationBar[],
  day: LocationBar[],
  entryAt: number,
  entry: number,
  direction: "long" | "short",
  options: AnalyzeLocationOptions = {},
): { levels: LocationLevels; tags: string[]; notes: string[] } {
  const tags = [sessionTagOf(entryAt)];
  const notes = [...(options.extraNotes ?? [])];
  const minPrevBars = options.minPrevBars ?? 48;

  const dayStart = utcDayStart(entryAt);
  const entryBar = Math.floor(entryAt / M5) * M5;
  const today = day.filter((b) => b.t >= dayStart && b.t < entryBar);
  const openBar =
    day.find((b) => b.t === dayStart) ?? day.find((b) => b.t >= dayStart && b.t <= entryBar);
  const before = [...prev, ...today];

  const levels: LocationLevels = {
    pdh: null,
    pdl: null,
    pdc: null,
    poc: null,
    vah: null,
    val: null,
    open: openBar?.o ?? null,
    asiaHigh: null,
    asiaLow: null,
    vwap: null,
    sigma: null,
    vwapSlope: null,
    atr: null,
  };

  if (prev.length >= minPrevBars) {
    let pdh = -Infinity;
    let pdl = Infinity;
    for (const b of prev) {
      if (b.h > pdh) pdh = b.h;
      if (b.l < pdl) pdl = b.l;
    }
    levels.pdh = pdh;
    levels.pdl = pdl;
    levels.pdc = prev[prev.length - 1]!.c;
    const vp = computeVolumeProfile(prev);
    if (vp) Object.assign(levels, vp);
    else notes.push("前一日 K 线无有效成交量，未计算价值区（VAH / POC / VAL）");
  } else {
    notes.push("前一日 K 线不足，未计算前日高低点和价值区");
  }

  // 亚盘（UTC 00:00–08:00）只在入场时已经走完才计算
  if (entryAt >= dayStart + 8 * HOUR) {
    const asia = today.filter((b) => b.t < dayStart + 8 * HOUR);
    if (asia.length >= 24) {
      let hi = -Infinity;
      let lo = Infinity;
      for (const b of asia) {
        if (b.h > hi) hi = b.h;
        if (b.l < lo) lo = b.l;
      }
      levels.asiaHigh = hi;
      levels.asiaLow = lo;
    }
  }

  // 当日锚定 VWAP
  if (today.length >= 6) {
    const now = vwapOf(today);
    if (now && now.sigma > 0) {
      levels.vwap = now.vwap;
      levels.sigma = now.sigma;
      if (today.length >= 18) {
        const ago = vwapOf(today.slice(0, today.length - 12));
        if (ago) levels.vwapSlope = (now.vwap - ago.vwap) / now.sigma;
      }
    } else if (!now) {
      notes.push("当日 K 线无有效成交量，未计算 VWAP");
    }
  } else {
    notes.push("当日开盘不到 30 分钟，VWAP 尚不稳定，未标注 VWAP 位置");
  }

  if (before.length >= 14) {
    const last = before.slice(-14);
    levels.atr = last.reduce((s, b) => s + (b.h - b.l), 0) / last.length;
  }

  // 开盘 / 入场相对前日价值区
  const { vah, val, poc } = levels;
  if (vah != null && val != null && poc != null && vah > val) {
    if (levels.open != null) {
      tags.push(
        levels.open > vah
          ? "位置·开盘在前日价值区上方"
          : levels.open < val
            ? "位置·开盘在前日价值区下方"
            : "位置·开盘在前日价值区内",
      );
    }
    const near = (vah - val) * 0.15;
    tags.push(
      Math.abs(entry - vah) <= near
        ? "位置·入场靠前日 VAH"
        : Math.abs(entry - val) <= near
          ? "位置·入场靠前日 VAL"
          : Math.abs(entry - poc) <= near
            ? "位置·入场靠前日 POC"
            : entry > vah
              ? "位置·入场在前日价值区上方"
              : entry < val
                ? "位置·入场在前日价值区下方"
                : "位置·入场在前日价值区中间",
    );
  }

  // VWAP 带与斜率
  if (levels.vwap != null && levels.sigma) {
    const z = (entry - levels.vwap) / levels.sigma;
    tags.push(
      Math.abs(z) <= 1
        ? "位置·VWAP ±1σ 内"
        : z > 2
          ? "位置·VWAP 上方 2σ 外"
          : z > 1
            ? "位置·VWAP 上方 1–2σ"
            : z < -2
              ? "位置·VWAP 下方 2σ 外"
              : "位置·VWAP 下方 1–2σ",
    );
    if (levels.vwapSlope != null) {
      const s = levels.vwapSlope;
      tags.push(
        Math.abs(s) < 0.2
          ? "位置·VWAP 走平"
          : s > 0 === (direction === "long")
            ? "位置·顺 VWAP 斜率"
            : "位置·逆 VWAP 斜率",
      );
    }
  }

  // 入场前 2 小时内的流动性扫荡：刺破后收回且后续未再收在外部
  if (levels.pdh != null && levels.pdl != null) {
    const win = before.slice(-24);
    const swept = (lvl: number | null, below: boolean) => {
      if (lvl == null) return false;
      const idx = win.findIndex((b) => (below ? b.l < lvl && b.c > lvl : b.h > lvl && b.c < lvl));
      return idx >= 0 && win.slice(idx).every((b) => (below ? b.c > lvl : b.c < lvl));
    };
    const found =
      direction === "long"
        ? [
            swept(levels.pdl, true) && "位置·扫前日低点后做多",
            swept(levels.asiaLow, true) && "位置·扫亚盘低点后做多",
          ]
        : [
            swept(levels.pdh, false) && "位置·扫前日高点后做空",
            swept(levels.asiaHigh, false) && "位置·扫亚盘高点后做空",
          ];
    const hits = found.filter((x): x is string => Boolean(x));
    tags.push(...(hits.length ? hits : ["位置·入场前无扫荡"]));
  }

  // 关键位：入场价在 1.5 倍 ATR 以内的最近一个
  if (levels.atr) {
    const cands: [string, number | null][] = [
      ["前日高点", levels.pdh],
      ["前日低点", levels.pdl],
      ["前日收盘", levels.pdc],
      ["当日开盘价", levels.open],
      ["亚盘高点", levels.asiaHigh],
      ["亚盘低点", levels.asiaLow],
    ];
    let best: [string, number] | null = null;
    for (const [name, p] of cands) {
      if (p == null) continue;
      const d = Math.abs(entry - p);
      if (d <= levels.atr * 1.5 && (!best || d < best[1])) best = [name, d];
    }
    tags.push(best ? `位置·靠${best[0]}` : "位置·不在关键位附近");
  }

  return { levels, tags, notes };
}

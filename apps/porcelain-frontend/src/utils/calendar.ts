import { ZONES } from "@/data/games";
import type {
  Activity,
  CalendarDay,
  CalendarWeek,
  CalendarWindow,
  GameCalendarModel,
  GameConfig,
  GlobalSummary,
  ZoneBuckets,
  ZoneId,
  ZoneItem,
} from "@/types";

export const DAY_MS = 86_400_000;
export const UTC8_OFFSET_MS = 8 * 3_600_000;
export const WINDOW_DAYS = 28;
const LONG_EVENT_MS = 30 * DAY_MS;

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const pad2 = (value: number): string => String(value).padStart(2, "0");

export const utc8DayStart = (ms: number): number =>
  Math.floor((ms + UTC8_OFFSET_MS) / DAY_MS) * DAY_MS - UTC8_OFFSET_MS;

export const utc8Ordinal = (ms: number): number =>
  Math.floor((ms + UTC8_OFFSET_MS) / DAY_MS);

const utc8Date = (ms: number): Date => new Date(ms + UTC8_OFFSET_MS);

export const formatDay = (ms: number): string => {
  const date = utc8Date(ms);
  return `${pad2(date.getUTCMonth() + 1)}.${pad2(date.getUTCDate())}`;
};

export const formatTime = (ms: number): string => {
  const date = utc8Date(ms);
  return `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
};

export const formatFullDate = (ms: number): string => {
  const date = utc8Date(ms);
  return `${date.getUTCFullYear()}.${formatDay(ms)} ${formatTime(ms)}`;
};

export const formatRangeShort = (activity: Activity): string => {
  const startOrdinal = utc8Ordinal(activity.startMs);
  const endOrdinal = utc8Ordinal(Math.max(activity.endMs - 1, activity.startMs));
  if (startOrdinal === endOrdinal) return formatDay(activity.startMs);
  return `${formatDay(activity.startMs)} → ${formatDay(activity.endMs)}`;
};

export const formatRangeFull = (activity: Activity): string => {
  const startOrdinal = utc8Ordinal(activity.startMs);
  const endOrdinal = utc8Ordinal(Math.max(activity.endMs - 1, activity.startMs));
  if (startOrdinal === endOrdinal) {
    return `${formatDay(activity.startMs)} ${formatTime(activity.startMs)}–${formatTime(activity.endMs)}`;
  }
  return `${formatDay(activity.startMs)} ${formatTime(activity.startMs)} → ${formatDay(activity.endMs)} ${formatTime(activity.endMs)}`;
};

export const createCalendarWindow = (nowMs: number): CalendarWindow => {
  const todayStart = utc8DayStart(nowMs);
  const weekday = utc8Date(nowMs).getUTCDay();
  const daysSinceMonday = (weekday + 6) % 7;
  const currentMonday = todayStart - daysSinceMonday * DAY_MS;
  const startMs = currentMonday - 7 * DAY_MS;
  const endMs = startMs + WINDOW_DAYS * DAY_MS;
  const startOrdinal = utc8Ordinal(startMs);
  const todayIndex = 7 + daysSinceMonday;

  const days: CalendarDay[] = Array.from({ length: WINDOW_DAYS }, (_, index) => {
    const ordinal = startOrdinal + index;
    const date = utc8Date(startMs + index * DAY_MS);
    const dayOfWeek = date.getUTCDay();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();

    return {
      index,
      ordinal,
      weekday: dayOfWeek,
      weekdayLabel: WEEKDAY_LABELS[dayOfWeek],
      month,
      day,
      isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
      isToday: index === todayIndex,
      isMonthStart: index === 0 || day === 1,
    };
  });

  const weeks: CalendarWeek[] = Array.from({ length: 4 }, (_, index) => {
    const first = days[index * 7];
    const last = days[index * 7 + 6];
    return {
      index,
      label: `W${index + 1}`,
      from: `${pad2(first.month)}.${pad2(first.day)}`,
      to: `${pad2(last.month)}.${pad2(last.day)}`,
      hasToday: todayIndex >= index * 7 && todayIndex <= index * 7 + 6,
    };
  });

  return {
    startMs,
    endMs,
    startOrdinal,
    todayIndex,
    nowRatio: clamp((nowMs - startMs) / (WINDOW_DAYS * DAY_MS), 0, 1),
    days,
    weeks,
    labelFrom: formatDay(startMs),
    labelTo: formatDay(endMs - 1),
    todayLabel: formatDay(nowMs),
    nowTimeLabel: formatTime(nowMs),
  };
};

const classifyActivity = (
  activity: Activity,
  nowMs: number,
): ZoneId | null => {
  const endMs = Math.max(activity.endMs, activity.startMs);
  if (endMs <= nowMs) return "past";
  if (activity.startMs > nowMs) return "up";
  if (endMs - activity.startMs > LONG_EVENT_MS) return "long";
  return "live";
};

const getStatusText = (zone: ZoneId): string => {
  if (zone === "past") return "已结束";
  if (zone === "up") return "即将开始";
  if (zone === "long") return "常驻开放";
  return "进行中";
};

const getRemainingText = (
  activity: Activity,
  zone: ZoneId,
  nowMs: number,
): string => {
  if (zone === "past") {
    return `已于 ${formatDay(activity.endMs)} 结束`;
  }

  if (zone === "up") {
    return `${formatDay(activity.startMs)} ${formatTime(activity.startMs)} 开始`;
  }

  const diff = Math.max(0, activity.endMs - nowMs);
  if (diff < 3_600_000) {
    return `剩 ${Math.max(1, Math.round(diff / 60_000))} 分钟`;
  }
  if (diff < DAY_MS) {
    return `剩 ${Math.floor(diff / 3_600_000)} 小时`;
  }

  const days = Math.floor(diff / DAY_MS);
  if (zone === "long" && days > 365) return "长期开放";
  return `剩 ${days} 天`;
};

const sortZone = (zone: ZoneId, items: ZoneItem[]): void => {
  if (zone === "live" || zone === "long") {
    items.sort(
      (a, b) =>
        a.activity.endMs - b.activity.endMs ||
        a.activity.startMs - b.activity.startMs,
    );
    return;
  }

  if (zone === "up") {
    items.sort(
      (a, b) =>
        a.activity.startMs - b.activity.startMs ||
        a.activity.endMs - b.activity.endMs,
    );
    return;
  }

  items.sort((a, b) => b.activity.endMs - a.activity.endMs);
};

export const buildGameCalendarModel = (
  activities: Activity[],
  window: CalendarWindow,
  nowMs: number,
  rawCount = activities.length,
): GameCalendarModel => {
  const buckets: ZoneBuckets = {
    live: [],
    up: [],
    long: [],
    past: [],
  };
  const windowEndOrdinal = window.startOrdinal + WINDOW_DAYS - 1;

  for (const activity of activities) {
    const effectiveEnd = Math.max(activity.endMs, activity.startMs);
    const overlapsWindow =
      effectiveEnd > window.startMs && activity.startMs < window.endMs;
    if (!overlapsWindow) continue;

    const zone = classifyActivity(activity, nowMs);
    if (!zone) continue;

    const activityStartOrdinal = utc8Ordinal(activity.startMs);
    const activityEndOrdinal = utc8Ordinal(
      Math.max(effectiveEnd - 1, activity.startMs),
    );
    const startIndex = clamp(
      activityStartOrdinal - window.startOrdinal,
      0,
      WINDOW_DAYS - 1,
    );
    const endIndex = clamp(
      activityEndOrdinal - window.startOrdinal,
      0,
      WINDOW_DAYS - 1,
    );
    const span = endIndex - startIndex + 1;

    buckets[zone].push({
      activity,
      zone,
      startIndex,
      endIndex,
      span,
      left: (startIndex / WINDOW_DAYS) * 100,
      width: (span / WINDOW_DAYS) * 100,
      contL: activityStartOrdinal < window.startOrdinal,
      contR: activityEndOrdinal > windowEndOrdinal,
      status: getStatusText(zone),
      remaining: getRemainingText(activity, zone, nowMs),
      rangeShort: formatRangeShort(activity),
      rangeFull: formatRangeFull(activity),
      size: span <= 2 ? "d1" : span <= 5 ? "d2" : "d3",
    });
  }

  for (const zone of ZONES) {
    sortZone(zone.id, buckets[zone.id]);
  }

  const counts = {
    live: buckets.live.length,
    up: buckets.up.length,
    long: buckets.long.length,
    past: buckets.past.length,
  };

  return {
    buckets,
    counts,
    total: counts.live + counts.up + counts.long + counts.past,
    rawCount,
  };
};

export const createGlobalSummary = (
  games: GameConfig[],
  models: Map<string, GameCalendarModel>,
  loadedGames: number,
  failedGames: number,
): GlobalSummary => {
  const summary: GlobalSummary = {
    loadedGames,
    failedGames,
    totalRecords: 0,
    inWindow: 0,
    liveGames: 0,
    activeGames: 0,
    feeds: games.filter((game) => game.ical).length,
    live: 0,
    up: 0,
    long: 0,
    past: 0,
    endingSoon: [],
  };

  for (const game of games) {
    const model = models.get(game.id);
    if (!model) continue;

    summary.totalRecords += model.rawCount;
    summary.inWindow += model.total;
    summary.live += model.counts.live;
    summary.up += model.counts.up;
    summary.long += model.counts.long;
    summary.past += model.counts.past;

    if (model.counts.live + model.counts.up + model.counts.long > 0) {
      summary.liveGames += 1;
    }
    if (model.counts.live + model.counts.long > 0) {
      summary.activeGames += 1;
    }

    for (const item of model.buckets.live) {
      summary.endingSoon.push({ game, item });
    }
  }

  summary.endingSoon.sort(
    (a, b) =>
      a.item.activity.endMs - b.item.activity.endMs ||
      a.item.activity.startMs - b.item.activity.startMs,
  );

  return summary;
};

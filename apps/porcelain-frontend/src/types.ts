export type ThemeMode = "light" | "dark";

export type ZoneId = "live" | "up" | "long" | "past";

export interface GameConfig {
  id: string;
  shortName: string;
  fullName: string;
  accent: string;
  icon: string;
  ical: boolean;
  aliases: string[];
}

export interface Activity {
  id: string;
  gameId: string;
  title: string;
  startMs: number;
  endMs: number;
  tag: string;
  banner?: string;
  linkUrl?: string;
  description?: string;
}

export interface GameData {
  activities: Activity[];
  rawCount: number;
}

export type GameLoadStatus = "idle" | "loading" | "ready" | "error";

export interface GameLoadState {
  status: GameLoadStatus;
  data?: GameData;
  error?: string;
}

export interface CalendarDay {
  index: number;
  ordinal: number;
  weekday: number;
  weekdayLabel: string;
  month: number;
  day: number;
  isWeekend: boolean;
  isToday: boolean;
  isMonthStart: boolean;
}

export interface CalendarWeek {
  index: number;
  label: string;
  from: string;
  to: string;
  hasToday: boolean;
}

export interface CalendarWindow {
  startMs: number;
  endMs: number;
  startOrdinal: number;
  todayIndex: number;
  nowRatio: number;
  days: CalendarDay[];
  weeks: CalendarWeek[];
  labelFrom: string;
  labelTo: string;
  todayLabel: string;
  nowTimeLabel: string;
}

export interface ZoneItem {
  activity: Activity;
  zone: ZoneId;
  startIndex: number;
  endIndex: number;
  span: number;
  left: number;
  width: number;
  contL: boolean;
  contR: boolean;
  status: string;
  remaining: string;
  rangeShort: string;
  rangeFull: string;
  size: "d1" | "d2" | "d3";
}

export type ZoneBuckets = Record<ZoneId, ZoneItem[]>;

export interface GameCalendarModel {
  buckets: ZoneBuckets;
  counts: Record<ZoneId, number>;
  total: number;
  rawCount: number;
}

export interface EndingSoonItem {
  game: GameConfig;
  item: ZoneItem;
}

export interface GlobalSummary {
  loadedGames: number;
  failedGames: number;
  totalRecords: number;
  inWindow: number;
  liveGames: number;
  activeGames: number;
  feeds: number;
  live: number;
  up: number;
  long: number;
  past: number;
  endingSoon: EndingSoonItem[];
}

export interface ZoneDefinition {
  id: ZoneId;
  label: string;
  english: string;
  hint: string;
}

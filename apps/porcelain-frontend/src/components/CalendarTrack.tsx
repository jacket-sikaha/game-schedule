import {
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { useState, type ReactElement } from "react";
import { ZONES } from "@/data/games";
import type {
  CalendarWindow,
  GameCalendarModel,
  GameConfig,
  GameLoadState,
  ZoneId,
  ZoneItem,
} from "@/types";
import { ActivityTitleBanner } from "@/components/ActivityTitleBanner";

interface CalendarTrackProps {
  window: CalendarWindow;
  game: GameConfig;
  model?: GameCalendarModel;
  state: GameLoadState;
  onRetry: () => void;
}

const MAX_VISIBLE: Record<ZoneId, number> = {
  live: 6,
  up: 5,
  long: 6,
  past: 4,
};

const pad2 = (value: number): string => String(value).padStart(2, "0");

const formatZoneCount = (count: number): string => pad2(count);

const getEmptyCopy = (
  game: GameConfig,
  window: CalendarWindow,
  state: GameLoadState,
): { title: string; body: string; retry?: boolean } => {
  if (state.status === "loading" || state.status === "idle") {
    return {
      title: `正在读取《${game.shortName}》的活动`,
      body: "接口返回后，28 天档期会自动排好。",
    };
  }

  if (state.status === "error") {
    return {
      title: `《${game.shortName}》暂时没有加载出来`,
      body: state.error ?? "接口请求失败，可以稍后再试。",
      retry: true,
    };
  }

  const rawCount = state.data?.rawCount ?? 0;
  if (rawCount > 0) {
    return {
      title: `这 28 天里没有《${game.shortName}》的活动`,
      body: `接口返回了 ${rawCount} 条记录，但都不在 ${window.labelFrom}–${window.labelTo} 这个窗口内。`,
    };
  }

  return {
    title: `《${game.shortName}》暂时没有活动数据`,
    body: game.ical
      ? "接口目前返回 0 条活动记录。"
      : "接口目前返回 0 条活动记录，该游戏也暂未提供 iCal 订阅。",
  };
};

const renderActivityRow = (
  item: ZoneItem,
  index: number,
): ReactElement => {
  const activity = item.activity;

  return (
    <article
      key={activity.id}
      className={`activity-row activity-row-${item.size}${
        item.contL ? " cont-l" : ""
      }${item.contR ? " cont-r" : ""}`}
    >
      <div className="activity-info">
        <span className="activity-no mono">{pad2(index)}</span>
        <div className="activity-main">
          <div className="activity-title-line">
            <ActivityTitleBanner
              title={activity.title}
              banner={activity.banner}
            />
          </div>
        </div>
        <span className="activity-remaining mono">{item.remaining}</span>
        <div className="activity-meta">
          {activity.tag && (
            <span className="activity-tag">{activity.tag}</span>
          )}
          <span className="activity-range mono">{item.rangeShort}</span>
          {activity.linkUrl && (
            <a
              className="activity-link"
              href={activity.linkUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              活动详情
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          )}
        </div>
      </div>

      <div className="activity-track">
        <div
          className={`activity-bar activity-bar-${item.size}${
            item.contL ? " cont-l" : ""
          }${item.contR ? " cont-r" : ""}`}
          style={{ left: `${item.left}%`, width: `${item.width}%` }}
          title={`${activity.title} · ${item.rangeFull} · ${item.remaining}`}
        >
          <span className="activity-bar-title">{activity.title}</span>
          {item.span >= 3 && (
            <span className="activity-bar-range mono">{item.rangeShort}</span>
          )}
        </div>
      </div>
    </article>
  );
};

export function CalendarTrack({
  window,
  game,
  model,
  state,
  onRetry,
}: CalendarTrackProps) {
  const [collapsed, setCollapsed] = useState<Partial<Record<ZoneId, boolean>>>(
    {},
  );
  const [expanded, setExpanded] = useState<Partial<Record<ZoneId, boolean>>>(
    {},
  );

  const hasRows = Boolean(model && model.total > 0);
  const emptyCopy = getEmptyCopy(game, window, state);

  const toggleZone = (zoneId: ZoneId) => {
    setCollapsed((current) => ({
      ...current,
      [zoneId]: !current[zoneId],
    }));
  };

  const revealZone = (zoneId: ZoneId) => {
    setExpanded((current) => ({
      ...current,
      [zoneId]: true,
    }));
  };

  let rowNumber = 0;

  return (
    <div className="calendar-scroll">
      <div
        className="calendar-guide"
        aria-busy={state.status === "loading" || state.status === "idle"}
      >
        <header className="guide-head">
          <div className="guide-corner">
            <span className="guide-corner-title mono">ACTIVITY · 分区</span>
            <span className="guide-corner-range mono">
              4 WEEKS / 28 DAYS
            </span>
          </div>

          <div className="guide-cal">
            <div className="week-head">
              {window.weeks.map((week) => (
                <div
                  key={week.index}
                  className={`week-cell${week.hasToday ? " is-today" : ""}`}
                >
                  <b className="mono">{week.label}</b>
                  <span className="mono">
                    {week.from} – {week.to}
                  </span>
                  {week.hasToday && <i>本周</i>}
                </div>
              ))}
            </div>

            <div className="day-head">
              {window.days.map((day) => (
                <div
                  key={day.index}
                  className={`day-cell${day.isToday ? " is-today" : ""}${
                    day.isWeekend ? " is-weekend" : ""
                  }${day.isMonthStart ? " is-month-start" : ""}`}
                >
                  <b className="mono">{pad2(day.day)}</b>
                  <span>{day.isToday ? "今天" : `周${day.weekdayLabel}`}</span>
                </div>
              ))}
            </div>
          </div>
        </header>

        <div className="guide-body">
          {hasRows && (
            <div className="guide-bg" aria-hidden="true">
              {window.days.map((day) => (
                <i
                  key={day.index}
                  className={`${day.isWeekend ? "is-weekend" : ""}${
                    day.isToday ? " is-today" : ""
                  }`}
                />
              ))}
            </div>
          )}

          {hasRows && model ? (
            <div className="zones">
              {ZONES.map((zone) => {
                const items = model.buckets[zone.id];
                if (!items.length) return null;

                const isCollapsed = Boolean(collapsed[zone.id]);
                const isExpanded = Boolean(expanded[zone.id]);
                const visibleItems = isExpanded
                  ? items
                  : items.slice(0, MAX_VISIBLE[zone.id]);
                const hiddenCount = items.length - visibleItems.length;

                return (
                  <section
                    key={zone.id}
                    className={`zone zone-${zone.id}${
                      isCollapsed ? " is-collapsed" : ""
                    }`}
                    aria-label={`${zone.label}，${items.length} 条`}
                  >
                    <header className="zone-head">
                      <div className="zone-head-info">
                        <button
                          type="button"
                          className="zone-toggle"
                          aria-expanded={!isCollapsed}
                          onClick={() => toggleZone(zone.id)}
                        >
                          <span className="zone-dot" aria-hidden="true" />
                          <b className="zone-label">{zone.label}</b>
                          <span className="zone-en mono">{zone.english}</span>
                          <span className="zone-count mono">
                            {formatZoneCount(items.length)}
                          </span>
                          <span className="zone-caret">
                            {isCollapsed ? "展开 ▾" : "收起 ▴"}
                          </span>
                        </button>
                      </div>
                      <div className="zone-head-track">
                        <span className="zone-hint">{zone.hint}</span>
                      </div>
                    </header>

                    {!isCollapsed && (
                      <div className="zone-body">
                        {visibleItems.map((item) => {
                          rowNumber += 1;
                          return renderActivityRow(item, rowNumber);
                        })}
                      </div>
                    )}

                    {!isCollapsed && hiddenCount > 0 && (
                      <button
                        type="button"
                        className="zone-more"
                        onClick={() => revealZone(zone.id)}
                      >
                        展开其余 {hiddenCount} 条 ▾
                      </button>
                    )}
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="calendar-empty" role="status">
              <b>{emptyCopy.title}</b>
              <span>{emptyCopy.body}</span>
              {emptyCopy.retry && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={onRetry}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  重新读取
                </button>
              )}
            </div>
          )}

          {hasRows && (
            <div className="guide-today-layer" aria-hidden="true">
              <span
                className="today-line"
                style={{ left: `${window.nowRatio * 100}%` }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

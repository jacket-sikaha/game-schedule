import {
  ArrowDown,
  CalendarDays,
  Clock3,
  Moon,
  RefreshCw,
  Sun,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
} from "react";
import { CalendarTrack } from "@/components/CalendarTrack";
import { GameRack } from "@/components/GameRack";
import { ICalCard } from "@/components/ICalCard";
import { GAMES, ZONES } from "@/data/games";
import { useGameCatalog } from "@/hooks/useGameCatalog";
import { useTheme } from "@/hooks/useTheme";
import type { GameCalendarModel } from "@/types";
import {
  buildGameCalendarModel,
  createCalendarWindow,
  createGlobalSummary,
  pad2,
} from "@/utils/calendar";
import { getOnAccent } from "@/utils/color";

const ICalDialog = lazy(() =>
  import("@/components/ICalDialog").then((module) => ({
    default: module.ICalDialog,
  })),
);

const shortenRemaining = (remaining: string): string =>
  remaining.replace(/^剩\s*/, "");

function App() {
  const { theme, setTheme } = useTheme();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [icalOpen, setIcalOpen] = useState(false);
  const [icalMounted, setIcalMounted] = useState(false);
  const {
    selectedGame,
    loadStates,
    loadGame,
    selectGame,
    prefetchGame,
  } = useGameCatalog();

  const openIcal = () => {
    setIcalMounted(true);
    setIcalOpen(true);
  };

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const calendarWindow = useMemo(() => createCalendarWindow(nowMs), [nowMs]);

  const selectedIndex =
    Math.max(
      0,
      GAMES.findIndex((game) => game.id === selectedGame.id),
    ) + 1;

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--accent", selectedGame.accent);
    root.style.setProperty("--on-accent", getOnAccent(selectedGame.accent));
    root.dataset.game = selectedGame.id;
  }, [selectedGame]);

  const modelState = useMemo(() => {
    const models = new Map<string, GameCalendarModel>();
    let loadedGames = 0;
    let failedGames = 0;

    for (const game of GAMES) {
      const state = loadStates[game.id];
      if (state?.status === "ready" && state.data) {
        loadedGames += 1;
        models.set(
          game.id,
          buildGameCalendarModel(
            state.data.activities,
            calendarWindow,
            nowMs,
            state.data.rawCount,
          ),
        );
      } else if (state?.status === "error") {
        failedGames += 1;
      }
    }

    return {
      models,
      summary: createGlobalSummary(GAMES, models, loadedGames, failedGames),
    };
  }, [calendarWindow, loadStates, nowMs]);

  const { models, summary } = modelState;
  const selectedState =
    loadStates[selectedGame.id] ?? ({ status: "loading" } as const);
  const selectedModel = models.get(selectedGame.id);
  const today = calendarWindow.days[calendarWindow.todayIndex];
  const endingSoon = summary.endingSoon[0];
  const selectedRawCount = selectedModel?.rawCount ?? 0;
  const summaryComplete =
    summary.loadedGames + summary.failedGames >= GAMES.length;
  const summaryProgress = `${summary.loadedGames}/${GAMES.length}`;
  const endingSoonValue = endingSoon
    ? shortenRemaining(endingSoon.item.remaining)
    : summaryComplete
      ? "暂无"
      : "待汇总";
  const endingSoonDetail = endingSoon
    ? `${endingSoon.game.shortName} · ${endingSoon.item.activity.title}`
    : summaryComplete
      ? "暂无进行中活动"
      : `已载入 ${summaryProgress} 款游戏`;
  const plaqueLength = Array.from(selectedGame.shortName).length;

  const selectedIdentityText =
    selectedState.status === "loading" || selectedState.status === "idle"
      ? "正在读取活动"
      : selectedState.status === "error"
        ? "活动读取失败"
        : `${selectedRawCount} 条记录`;

  const selectedIcalText = selectedGame.ical ? "iCal 已接入" : "暂未提供 iCal";
  const selectedGameMeta = `${selectedIdentityText} · ${selectedIcalText}`;
  const selectedCalendarMeta =
    selectedState.status === "loading" || selectedState.status === "idle"
      ? `正在读取活动 · ${selectedIcalText}`
      : selectedState.status === "error"
        ? `活动读取失败 · ${selectedIcalText}`
        : `原始记录 ${selectedRawCount} 条 · ${selectedIcalText}`;

  return (
    <div className="porcelain-app">
        <a className="skip-link" href="#calendar">
          跳到 28 天日历
        </a>

        <div className="kiln-bed" aria-hidden="true">
          <span className="kiln-medallion kiln-medallion-a" />
          <span className="kiln-medallion kiln-medallion-b" />
          <span className="kiln-crackle kiln-crackle-a" />
          <span className="kiln-crackle kiln-crackle-b" />
        </div>

        <header className="topbar">
          <a className="brand" href="#top" aria-label="GEBC PORCELAIN 游戏活动日历">
            <span className="brand-mark" aria-hidden="true">
              {Array.from({ length: 8 }, (_, index) => (
                <i key={index} />
              ))}
            </span>
            <span className="brand-text">
              <b>
                GEBC <em>PORCELAIN</em>
              </b>
              <small>青花瓷 · 多游戏档期</small>
            </span>
          </a>

          <nav className="nav" aria-label="页面导航">
            <a href="#top">
              <i className="mono">01</i>
              游戏总览
            </a>
            <a href="#calendar">
              <i className="mono">02</i>
              28 天日历
            </a>
            <a href="#subscribe">
              <i className="mono">03</i>
              iCal 订阅
            </a>
          </nav>

          <div className="topbar-actions">
            <div className="theme-switch" role="group" aria-label="配色模式">
              <button
                type="button"
                aria-pressed={theme === "light"}
                onClick={() => setTheme("light")}
              >
                <Sun size={14} aria-hidden="true" />
                浅色
              </button>
              <button
                type="button"
                aria-pressed={theme === "dark"}
                onClick={() => setTheme("dark")}
              >
                <Moon size={14} aria-hidden="true" />
                深色
              </button>
            </div>
            <span className="live-chip mono">
              <i aria-hidden="true" />
              UTC+8
            </span>
            <a className="btn btn-cobalt btn-sm top-subscribe" href="#subscribe">
              <CalendarDays size={15} aria-hidden="true" />
              <span className="top-subscribe-label">订阅 iCal</span>
              <span className="top-subscribe-compact">iCal</span>
            </a>
          </div>
        </header>

        <main>
          <section className="hero" id="top">
            <div className="hero-bg" aria-hidden="true">
              <span className="hero-medallion hero-medallion-a" />
              <span className="hero-medallion hero-medallion-b" />
              <span className="hero-medallion hero-medallion-c" />
              <span className="hero-lattice" />
              <span className="hero-crackle hero-crackle-a" />
              <span className="hero-crackle hero-crackle-b" />
            </div>
            <div className="hero-inner">
              <div className="hero-copy">
                <div className="kicker mono">
                  <span className="kicker-seal" aria-hidden="true">
                    <b />
                    <b />
                    <b />
                  </span>
                  <span>GEBC PORCELAIN</span>
                  <i>/</i>
                  <span>2026 WINTER</span>
                  <i>/</i>
                  <span>UTC+8</span>
                </div>

                <p className="hero-note mono">
                  {calendarWindow.todayLabel} {today?.weekdayLabel} ·{" "}
                  {calendarWindow.nowTimeLabel} · {GAMES.length} 款游戏 ·{" "}
                  {summary.feeds} 条 iCal 源
                </p>

                <h1 className="hero-title">
                  <span>每款游戏，</span>
                  <span>
                    一种<em>釉色</em>。
                  </span>
                </h1>

                <div
                  className={`game-plaque${
                    plaqueLength > 6
                      ? " is-xlong"
                      : plaqueLength > 4
                        ? " is-long"
                        : ""
                  }`}
                >
                  <div className="plaque-lattice" aria-hidden="true">
                    {Array.from({ length: 12 }, (_, index) => (
                      <i key={index} />
                    ))}
                  </div>
                  <span className="plaque-stamp mono">当前窑印</span>
                  <span className="plaque-medallion" aria-hidden="true" />
                  <div
                    className="plaque-word"
                    aria-label={selectedGame.shortName}
                  >
                    {Array.from(selectedGame.shortName).map((char, index) => (
                      <span
                        key={`${char}-${index}`}
                        className="plaque-char"
                        style={
                          {
                            "--char-index": index,
                          } as CSSProperties
                        }
                      >
                        {char}
                      </span>
                    ))}
                  </div>
                  <span className="plaque-crack plaque-crack-a" aria-hidden="true" />
                  <span className="plaque-crack plaque-crack-b" aria-hidden="true" />
                </div>

                <div className="current-game">
                  <span className="current-game-icon">
                    <img
                      src={selectedGame.icon}
                      alt=""
                      width={160}
                      height={160}
                      loading="lazy"
                      decoding="async"
                    />
                  </span>
                  <div className="current-game-copy">
                    <div className="current-game-names">
                      <b>{selectedGame.shortName}</b>
                      <span>{selectedGame.fullName}</span>
                    </div>
                    <p className="mono">{selectedGameMeta}</p>
                  </div>
                </div>

                {selectedState.status === "error" && (
                  <div className="hero-error" role="alert">
                    <RefreshCw size={16} aria-hidden="true" />
                    <span>{selectedState.error ?? "活动读取失败"}</span>
                    <button
                      type="button"
                      onClick={() => void loadGame(selectedGame)}
                    >
                      重试
                    </button>
                  </div>
                )}

                <p className="hero-lead">
                  选择游戏后，窑印、日历和 iCal
                  卡片会一起换成这款游戏的釉色。往下查看当前游戏的 28
                  天档期，或订阅它的独立 iCal。
                </p>

                <div className="hero-actions">
                  <a className="btn btn-cobalt btn-lg" href="#calendar">
                    <CalendarDays size={17} aria-hidden="true" />
                    查看 28 天日历
                    <ArrowDown size={16} aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    className="btn btn-paper btn-lg"
                    onClick={openIcal}
                  >
                    <Clock3 size={17} aria-hidden="true" />
                    订阅 iCal
                  </button>
                </div>

                <dl className="hero-stats">
                  <div className="stat-card">
                    <dt className="mono">今日在办</dt>
                    <dd>
                      <b>{pad2(summary.liveGames)}</b>
                      <small>
                        {summaryComplete
                          ? `${summary.live} 档进行中 · 覆盖 ${summary.liveGames} 款游戏`
                          : `已载入 ${summaryProgress} 款 · ${summary.live} 档进行中`}
                      </small>
                    </dd>
                  </div>
                  <div className="stat-card">
                    <dt className="mono">最近结束</dt>
                    <dd>
                      <b>{endingSoonValue}</b>
                      <small>{endingSoonDetail}</small>
                    </dd>
                  </div>
                  <div className="stat-card">
                    <dt className="mono">28 天视图</dt>
                    <dd>
                      <b className="stat-range">
                        {calendarWindow.labelFrom} – {calendarWindow.labelTo}
                      </b>
                      <small>
                        {summaryComplete
                          ? `${summary.inWindow} 条在档 · ${GAMES.length} 款游戏 · ${summary.feeds} 条 iCal`
                          : `${summary.inWindow} 条在档 · 已载入 ${summaryProgress} 款 · ${summary.feeds} 条 iCal`}
                      </small>
                    </dd>
                  </div>
                </dl>
              </div>

              <GameRack
                variant="hero"
                games={GAMES}
                selectedId={selectedGame.id}
                models={models}
                loadStates={loadStates}
                onSelect={selectGame}
                onPrefetch={prefetchGame}
              />
            </div>
          </section>

          <div className="ticker" aria-hidden="true">
            <div className="ticker-track">
              {[0, 1].map((group) => (
                <div className="ticker-group" key={group}>
                  <span>GEBC PORCELAIN</span>
                  <i />
                  <span>{GAMES.length} GAMES</span>
                  <i />
                  <span>28 DAYS</span>
                  <i />
                  <span>ONE iCal PER GAME</span>
                  <i />
                  <span>UTC+8</span>
                  <i />
                </div>
              ))}
            </div>
          </div>

          <section className="calendar-section" id="calendar">
            <div className="wrap">
              <header className="section-head">
                <div className="section-heading">
                  <span className="section-no mono">02</span>
                  <div>
                    <div className="eyebrow mono">28-DAY VIEW / 28 天档期</div>
                    <h2>
                      28 天档期，<em>四个分区</em>
                    </h2>
                  </div>
                </div>
                <div className="section-side">
                  <span className="today-tag mono">
                    今天 {calendarWindow.todayLabel}
                  </span>
                  <span className="window-note mono">
                    {calendarWindow.labelFrom} – {calendarWindow.labelTo} · UTC+8
                  </span>
                </div>
              </header>

              <div className="calendar-game-bar">
                <div className="calendar-game-id">
                  <span className="calendar-game-icon">
                    <img
                      src={selectedGame.icon}
                      alt=""
                      width={160}
                      height={160}
                      loading="lazy"
                      decoding="async"
                    />
                  </span>
                  <div className="calendar-game-copy">
                    <small className="mono">
                      CH.{pad2(selectedIndex)} / {GAMES.length}
                    </small>
                    <h3>{selectedGame.fullName}</h3>
                    <p>{selectedCalendarMeta}</p>
                  </div>
                </div>

                <div className="calendar-game-stats" aria-label="当前游戏分区统计">
                  {ZONES.map((zone) => (
                    <div
                      key={zone.id}
                      className={`zone-stat zone-stat-${zone.id}`}
                    >
                      <b className="mono">
                        {pad2(selectedModel?.counts[zone.id] ?? 0)}
                      </b>
                      <span>{zone.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              <GameRack
                variant="picker"
                games={GAMES}
                selectedId={selectedGame.id}
                models={models}
                loadStates={loadStates}
                onSelect={selectGame}
                onPrefetch={prefetchGame}
              />

              <CalendarTrack
                window={calendarWindow}
                game={selectedGame}
                model={selectedModel}
                state={selectedState}
                onRetry={() => void loadGame(selectedGame, { force: true })}
              />

              <div className="legend" aria-label="档期图例">
                <span className="legend-item">
                  <i className="legend-swatch legend-live" />
                  进行中
                  <small className="mono">ON AIR</small>
                </span>
                <span className="legend-item">
                  <i className="legend-swatch legend-up" />
                  即将开始
                  <small className="mono">UP NEXT</small>
                </span>
                <span className="legend-item">
                  <i className="legend-swatch legend-long" />
                  常驻
                  <small className="mono">ALWAYS ON</small>
                </span>
                <span className="legend-item">
                  <i className="legend-swatch legend-past" />
                  已结束
                  <small className="mono">EXPIRED</small>
                </span>
                <span className="legend-tip">
                  <i className="legend-today" />
                  红线表示今天此刻
                </span>
              </div>
            </div>
          </section>

          <section className="subscribe-section" id="subscribe">
            <div className="wrap subscribe-inner">
              <header className="subscribe-head">
                <div className="section-heading">
                  <span className="section-no mono">03</span>
                  <div>
                    <div className="eyebrow mono">iCal 订阅</div>
                    <h2>
                      订阅当前游戏的
                      <br />
                      <em>活动日历。</em>
                    </h2>
                  </div>
                </div>
                <p className="subscribe-lead">
                  每款游戏一条 iCal 地址。切换后自动更新，服务端定时刷新。
                </p>
              </header>

              <ICalCard
                game={selectedGame}
                gameIndex={selectedIndex}
                totalGames={GAMES.length}
                feedCount={summary.feeds}
                onOpenDialog={openIcal}
              />
            </div>
          </section>
        </main>

        <footer className="footer">
          <div className="footer-brand">
            <b className="mono">GEBC / PORCELAIN</b>
            <span>多游戏活动日历 · 青花瓷主题 · 每款游戏一种釉色</span>
          </div>
          <div className="footer-meta mono">
            <span>28 天视图</span>
            <span>UTC+8</span>
            <span>iCal 订阅</span>
          </div>
        </footer>

        {icalMounted && (
          <Suspense fallback={null}>
            <ICalDialog
              open={icalOpen}
              game={selectedGame}
              theme={theme}
              onClose={() => setIcalOpen(false)}
            />
          </Suspense>
        )}
    </div>
  );
}

export default App;

import { ChevronDown, ChevronUp, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  GameCalendarModel,
  GameConfig,
  GameLoadState,
} from "@/types";
import { getGameStyle } from "@/utils/color";

interface GameRackProps {
  variant: "hero" | "picker";
  games: GameConfig[];
  selectedId: string;
  models: Map<string, GameCalendarModel>;
  loadStates: Record<string, GameLoadState | undefined>;
  onSelect: (gameId: string) => void;
  onPrefetch: (gameId: string) => void;
}

const PICKER_VISIBLE_COUNT = 12;

const pad2 = (value: number): string => String(value).padStart(2, "0");

const getStatusText = (
  model: GameCalendarModel | undefined,
  state: GameLoadState | undefined,
): string => {
  if (!state || state.status === "idle") return "按需读取";
  if (state.status === "loading") return "读取中";
  if (state.status === "error") return "读取失败";
  if (!model) return "读取中";
  return model.total > 0 ? `${model.total} 条在档` : "暂无档期";
};

const matchesQuery = (game: GameConfig, query: string): boolean => {
  if (!query) return true;
  const haystack = [
    game.id,
    game.shortName,
    game.fullName,
    ...game.aliases,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
};

export function GameRack({
  variant,
  games,
  selectedId,
  models,
  loadStates,
  onSelect,
  onPrefetch,
}: GameRackProps) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const prefetchTimerRef = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      if (prefetchTimerRef.current) {
        window.clearTimeout(prefetchTimerRef.current);
      }
    },
    [],
  );

  const schedulePrefetch = (gameId: string) => {
    if (prefetchTimerRef.current) {
      window.clearTimeout(prefetchTimerRef.current);
    }
    prefetchTimerRef.current = window.setTimeout(() => {
      onPrefetch(gameId);
    }, 160);
  };

  const cancelPrefetch = () => {
    if (prefetchTimerRef.current) {
      window.clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = undefined;
    }
  };

  const getGamePresentation = (game: GameConfig) => {
    const state = loadStates[game.id];
    const model = models.get(game.id);
    return {
      state,
      model,
      status: getStatusText(model, state),
      active: game.id === selectedId,
      isEmpty:
        state?.status === "error" ||
        (state?.status === "ready" && (model?.total ?? 0) === 0),
    };
  };

  const filteredGames = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return games.filter((game) => matchesQuery(game, normalized));
  }, [games, query]);

  const visibleGames =
    variant === "picker" && !query.trim() && !expanded
      ? filteredGames.slice(0, PICKER_VISIBLE_COUNT)
      : filteredGames;

  if (variant === "hero") {
    return (
      <aside className="game-rack game-rack-hero" aria-label="游戏总览">
        <header className="rack-head">
          <div className="rack-title">
            <span className="eyebrow mono">KILN INDEX / 游戏总览</span>
            <strong>
              <b>{pad2(games.length)}</b> GAMES
            </strong>
          </div>
          <span className="rack-hint mono">
            点选切换
            <br />
            <i>↕</i> 上下滚动
          </span>
        </header>

        <div className="rack-band" aria-hidden="true">
          {Array.from({ length: 8 }, (_, index) => (
            <i key={index} />
          ))}
        </div>

        <div className="rack-meta mono" aria-hidden="true">
          <span>游戏釉章</span>
          <span>上下滚动</span>
          <span>点选换色</span>
        </div>

        <div className="rack-grid rack-grid-hero" role="group" aria-label="选择游戏">
          {games.map((game, index) => {
            const { status, active, isEmpty } = getGamePresentation(game);

            return (
              <button
                key={game.id}
                type="button"
                className={`game-tile${active ? " is-active" : ""}${
                  isEmpty ? " is-empty" : ""
                }`}
                style={getGameStyle(game.accent)}
                aria-pressed={active}
                aria-label={`${game.fullName}，${status}`}
                title={`${game.fullName} · ${status}`}
                onPointerEnter={() => schedulePrefetch(game.id)}
                onPointerLeave={cancelPrefetch}
                onFocus={() => onPrefetch(game.id)}
                onClick={() => {
                  cancelPrefetch();
                  onSelect(game.id);
                }}
              >
                <span className="game-tile-icon">
                  <img
                    src={game.icon}
                    alt=""
                    width={160}
                    height={160}
                    loading="lazy"
                    decoding="async"
                  />
                </span>
                <span className="game-tile-copy">
                  <b>{game.shortName}</b>
                  <small className="sr-only">{status}</small>
                </span>
                <span className="game-tile-index mono">
                  {pad2(index + 1)}
                </span>
              </button>
            );
          })}
        </div>

        <footer className="rack-foot">
          <span className="rack-seals" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
          <span className="mono">点选游戏 → 整页换色</span>
        </footer>
      </aside>
    );
  }

  const hasQuery = Boolean(query.trim());
  const showToggle = !hasQuery && games.length > PICKER_VISIBLE_COUNT;

  return (
    <section className="game-picker" aria-label="选择游戏">
      <div className="picker-head">
        <div className="picker-title">
          <span className="eyebrow">游戏选择</span>
          <b>{games.length} 款</b>
        </div>

        <div className="picker-tools">
          <label className="search-box">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索游戏、简称或别名"
              aria-label="搜索游戏"
              autoComplete="off"
            />
          </label>

          {showToggle && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              aria-expanded={expanded}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? "收起目录" : `展开全部 ${games.length} 款`}
              {expanded ? (
                <ChevronUp size={15} aria-hidden="true" />
              ) : (
                <ChevronDown size={15} aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>

      {visibleGames.length > 0 ? (
        <div
          className={`rack-grid rack-grid-picker${
            !expanded && !query.trim() ? " is-collapsed" : ""
          }`}
          role="group"
          aria-label="选择游戏"
        >
          {visibleGames.map((game) => {
            const { state, model, status, active, isEmpty } =
              getGamePresentation(game);

            return (
              <button
                key={game.id}
                type="button"
                className={`game-pick${active ? " is-active" : ""}${
                  isEmpty ? " is-empty" : ""
                }`}
                style={getGameStyle(game.accent)}
                aria-pressed={active}
                aria-label={`${game.fullName}，${status}`}
                title={`${game.fullName} · ${status}`}
                onPointerEnter={() => schedulePrefetch(game.id)}
                onPointerLeave={cancelPrefetch}
                onFocus={() => onPrefetch(game.id)}
                onClick={() => {
                  cancelPrefetch();
                  onSelect(game.id);
                }}
              >
                <span className="game-pick-icon">
                  <img
                    src={game.icon}
                    alt=""
                    width={160}
                    height={160}
                    loading="lazy"
                    decoding="async"
                  />
                </span>
                <span className="game-pick-copy">
                  <b>{game.shortName}</b>
                  <small>{status}</small>
                </span>
                <span className="game-pick-count mono">
                  {state?.status === "ready" ? pad2(model?.total ?? 0) : "--"}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="rack-empty">没有匹配“{query.trim()}”的游戏。</p>
      )}

      {hasQuery && (
        <p className="picker-result mono">
          匹配 {filteredGames.length} / {games.length} 款
        </p>
      )}
    </section>
  );
}

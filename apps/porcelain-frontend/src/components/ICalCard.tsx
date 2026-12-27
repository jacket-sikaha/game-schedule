import { CalendarPlus, Check, Copy, Info } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { GameConfig } from "@/types";
import {
  copyText,
  getIcsSubscribeUrl,
  getWebcalSubscribeUrl,
} from "@/utils/ical";

interface ICalCardProps {
  game: GameConfig;
  gameIndex: number;
  totalGames: number;
  feedCount: number;
  onOpenDialog: () => void;
}

type CopyState = "idle" | "copied" | "failed";

export function ICalCard({
  game,
  gameIndex,
  totalGames,
  feedCount,
  onOpenDialog,
}: ICalCardProps) {
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const timeoutRef = useRef<number | undefined>(undefined);
  const url = game.ical ? getIcsSubscribeUrl(game.id) : "";
  const webcalUrl = game.ical ? getWebcalSubscribeUrl(game.id) : "";

  useEffect(() => {
    setCopyState("idle");
    return () => {
      if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
    };
  }, [game.id]);

  const handleCopy = async () => {
    if (!url) return;
    const ok = await copyText(url);
    setCopyState(ok ? "copied" : "failed");
    if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
    timeoutRef.current = window.setTimeout(() => setCopyState("idle"), 2200);
  };

  const copyLabel =
    copyState === "copied"
      ? "已复制"
      : copyState === "failed"
        ? "复制失败"
        : "复制订阅链接";

  return (
    <article className={`ical-card${game.ical ? "" : " is-off"}`}>
      <span className="ical-stamp ical-stamp-tl" aria-hidden="true" />
      <span className="ical-stamp ical-stamp-br" aria-hidden="true" />
      <span className="ical-crack ical-crack-a" aria-hidden="true" />
      <span className="ical-crack ical-crack-b" aria-hidden="true" />

      <div className="ical-chip">
        <div className="ical-chip-top">
          <span className="mono">iCal 订阅</span>
          <span className="ical-chip-no mono">
            NO. {String(gameIndex).padStart(2, "0")}
          </span>
        </div>
        <div className="ical-chip-main">
          <span className="ical-chip-icon">
            <img
              src={game.icon}
              alt=""
              width={160}
              height={160}
              loading="lazy"
              decoding="async"
            />
          </span>
          <div>
            <small className="mono">当前游戏</small>
            <b>{game.fullName}</b>
          </div>
        </div>
        <div className="ical-chip-foot">
          <span className="mono">
            FEED {String(gameIndex).padStart(2, "0")} /{" "}
            {String(totalGames).padStart(2, "0")}
          </span>
          <b className="ical-lock mono">
            {game.ical ? "LOCKED ON" : "NO FEED"}
          </b>
        </div>
      </div>

      <div className="ical-body">
        <div className="ical-meta">
          <span className="mono">
            FEED {String(gameIndex).padStart(2, "0")} /{" "}
            {String(totalGames).padStart(2, "0")} ·{" "}
            {game.id.toUpperCase()}
          </span>
          <span className="mono">iCAL 2.0 · UTC+8</span>
        </div>

        <div className="ical-url">
          <span className="mono">订阅地址</span>
          <code>{url || "该游戏暂未提供 iCal 订阅"}</code>
        </div>

        {!game.ical && (
          <p className="ical-warning">
            该游戏暂未提供 iCal 订阅，仍可查看当前 28 天档期。
          </p>
        )}

        <div className="ical-actions">
          <button
            type="button"
            className="btn btn-cobalt"
            onClick={handleCopy}
            disabled={!game.ical}
          >
            {copyState === "copied" ? (
              <Check size={15} aria-hidden="true" />
            ) : (
              <Copy size={15} aria-hidden="true" />
            )}
            {copyLabel}
          </button>
          <span className="sr-only" role="status">
            {copyState === "copied"
              ? "订阅链接已复制"
              : copyState === "failed"
                ? "复制失败，请手动复制订阅地址"
                : ""}
          </span>

          {game.ical && (
            <a className="btn btn-outline" href={webcalUrl}>
              <CalendarPlus size={15} aria-hidden="true" />
              添加到日历
            </a>
          )}

          <button
            type="button"
            className="btn btn-outline"
            onClick={onOpenDialog}
          >
            <Info size={15} aria-hidden="true" />
            订阅步骤
          </button>

          <span className="ical-platforms" aria-label="支持的日历平台">
            <i>Apple 日历</i>
            <i>Google 日历</i>
            <i>Outlook</i>
          </span>
        </div>
      </div>

      <div className="ical-facts">
        <div className="ical-fact">
          <span className="mono">GAMES</span>
          <b className="mono">{totalGames}</b>
        </div>
        <div className="ical-fact">
          <span className="mono">FEEDS</span>
          <b className="mono">{feedCount}</b>
        </div>
        <div className="ical-fact ical-fact-wide">
          <span className="mono">
            {totalGames} GAMES / {feedCount} FEEDS
          </span>
          <div className="ical-kiln-sign" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </div>
        </div>
      </div>
    </article>
  );
}

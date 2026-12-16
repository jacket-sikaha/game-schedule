import { useEffect, useId, useRef, useState } from "react";
import {
  copyText,
  getIcsSubscribeUrl,
  getWebcalSubscribeUrl,
} from "@/utils/ical";

interface IcsSubscribeBannerProps {
  gameKey: IcsGameKey;
  gameName: string;
  gameIcon?: string;
}

const PLATFORM_GUIDES = [
  {
    platform: "iPhone / iPad / Mac",
    steps: "点「添加到日历」，在系统日历中确认订阅。",
  },
  {
    platform: "Windows / Outlook",
    steps:
      "点「添加到日历」；若无反应，复制链接，在 Outlook 的「添加日历 → 从 Web 订阅」中粘贴。",
  },
  {
    platform: "Google 日历 / Android",
    steps:
      "复制订阅链接，在 Google 日历网页版的「其他日历 → 通过网址添加」中粘贴。",
  },
] as const;

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2";

type CopyState = "idle" | "copied" | "error";

function IcsSubscribeBanner({
  gameKey,
  gameName,
  gameIcon,
}: IcsSubscribeBannerProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const [iconFailed, setIconFailed] = useState(false);
  const resetTimer = useRef<number | undefined>(undefined);
  const headingId = useId();
  const panelId = useId();

  const icsUrl = getIcsSubscribeUrl(gameKey);
  const webcalUrl = getWebcalSubscribeUrl(gameKey);

  useEffect(
    () => () => {
      window.clearTimeout(resetTimer.current);
    },
    []
  );

  const handleCopy = async () => {
    const copied = await copyText(icsUrl);
    setCopyState(copied ? "copied" : "error");
    if (!copied) {
      setPanelOpen(true);
    }
    window.clearTimeout(resetTimer.current);
    resetTimer.current = window.setTimeout(
      () => setCopyState("idle"),
      copied ? 2400 : 4000
    );
  };

  const copyLabel =
    copyState === "copied"
      ? "已复制"
      : copyState === "error"
        ? "复制失败"
        : "复制链接";

  return (
    <section
      aria-labelledby={headingId}
      className="relative mb-4 overflow-hidden rounded-xl border border-slate-200 bg-gradient-to-r from-sky-50 via-white to-indigo-50 shadow-sm"
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-sky-400 via-sky-500 to-indigo-500"
      />

      <div className="flex flex-col gap-4 px-4 py-4 pl-5 sm:gap-5 sm:px-5 sm:pl-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-start gap-3 sm:gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
            {gameIcon && !iconFailed ? (
              <img
                src={gameIcon}
                alt=""
                className="h-full w-full object-cover"
                referrerPolicy="no-referrer"
                onError={() => setIconFailed(true)}
              />
            ) : (
              <svg
                aria-hidden="true"
                className="h-5 w-5 text-sky-500"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
                <path d="M8 3v4M16 3v4M3.5 10h17" />
              </svg>
            )}
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-none">
              <span className="font-mono font-semibold tracking-[0.08em] text-sky-600">
                iCal
              </span>
              <span className="font-medium text-slate-500">日历订阅</span>
              <span aria-hidden="true" className="text-slate-300">
                /
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-500">
                <span
                  aria-hidden="true"
                  className="relative flex h-1.5 w-1.5"
                >
                  <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-70 motion-safe:animate-pulse" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
                </span>
                自动同步
              </span>
            </div>

            <h2
              id={headingId}
              className="mt-1.5 text-balance text-sm font-semibold tracking-tight text-slate-900 sm:text-base"
            >
              把<span className="whitespace-nowrap">《{gameName}》</span>
              的活动加入你的日历
            </h2>
            <p className="mt-1 text-pretty text-xs leading-relaxed text-slate-500 sm:text-[13px]">
              订阅一次，新活动会自动同步到你的手机或电脑日历。
            </p>
          </div>
        </div>

        {/* 撕票线：右侧是可撕下的操作存根 */}
        <div className="flex shrink-0 flex-col gap-2 border-t border-dashed border-slate-300/80 pt-3 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
            <a
              href={webcalUrl}
              className={`col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-500 to-indigo-500 px-3.5 py-2 text-[13px] font-medium text-white shadow-sm shadow-sky-500/20 transition duration-150 hover:brightness-105 motion-safe:hover:-translate-y-0.5 motion-reduce:transition-none sm:col-span-1 ${FOCUS_RING}`}
            >
              <svg
                aria-hidden="true"
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
                <path d="M8 3v4M16 3v4M3.5 10h17M12 13v5M9.5 15.5h5" />
              </svg>
              添加到日历
            </a>

            <button
              type="button"
              onClick={() => void handleCopy()}
              className={`inline-flex min-w-[88px] items-center justify-center gap-1.5 rounded-lg border bg-white px-3.5 py-2 text-[13px] font-medium transition duration-150 motion-reduce:transition-none ${FOCUS_RING} ${
                copyState === "copied"
                  ? "border-emerald-200 text-emerald-700"
                  : copyState === "error"
                    ? "border-rose-200 text-rose-600"
                    : "border-slate-200 text-slate-700 hover:border-sky-300 hover:text-sky-700"
              }`}
            >
              {copyState === "copied" ? (
                <svg
                  aria-hidden="true"
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m5 12.5 4.5 4.5L19 7.5" />
                </svg>
              ) : (
                <svg
                  aria-hidden="true"
                  className="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="9" y="9" width="11" height="11" rx="2" />
                  <path d="M5 15V6a2 2 0 0 1 2-2h9" />
                </svg>
              )}
              {copyLabel}
            </button>

            <button
              type="button"
              aria-expanded={panelOpen}
              aria-controls={panelId}
              onClick={() => setPanelOpen((open) => !open)}
              className={`inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-2 text-[13px] font-medium text-slate-500 transition-colors duration-150 hover:bg-white/70 hover:text-slate-800 motion-reduce:transition-none ${FOCUS_RING}`}
            >
              订阅方法
              <svg
                aria-hidden="true"
                className={`h-3.5 w-3.5 transition-transform duration-200 motion-reduce:transition-none ${
                  panelOpen ? "rotate-180" : ""
                }`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          </div>

          <span className="sr-only" role="status" aria-live="polite">
            {copyState === "copied"
              ? "订阅链接已复制"
              : copyState === "error"
                ? "复制失败，请展开订阅方法手动复制订阅地址"
                : ""}
          </span>
        </div>
      </div>

      {panelOpen && (
        <div
          id={panelId}
          className="border-t border-dashed border-slate-300/80 bg-white/40 px-4 pb-4 pl-5 pt-4 sm:px-5 sm:pl-6"
        >
          <div className="grid gap-2.5 md:grid-cols-3">
            {PLATFORM_GUIDES.map((guide) => (
              <div
                key={guide.platform}
                className="rounded-lg border border-slate-200/80 bg-white/80 px-3 py-2.5"
              >
                <div className="text-xs font-semibold text-slate-700">
                  {guide.platform}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">
                  {guide.steps}
                </p>
              </div>
            ))}
          </div>

          <div className="mt-3 flex flex-col gap-1.5 rounded-lg border border-slate-200/80 bg-white/80 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3">
            <span className="shrink-0 text-[11px] font-semibold tracking-wide text-slate-500">
              订阅地址
            </span>
            <code className="min-w-0 select-all break-all font-mono text-[11px] leading-relaxed text-slate-600 sm:text-xs">
              {icsUrl}
            </code>
          </div>

          <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
            服务端定时刷新订阅源，具体同步时间由你的日历应用决定。
          </p>
        </div>
      )}
    </section>
  );
}

export default IcsSubscribeBanner;

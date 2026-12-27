import { Check, Copy, X } from "lucide-react";
import { ConfigProvider, Modal, theme as antdTheme } from "antd";
import { useEffect, useRef, useState } from "react";
import type { GameConfig, ThemeMode } from "@/types";
import {
  copyText,
  getIcsSubscribeUrl,
  getWebcalSubscribeUrl,
} from "@/utils/ical";

interface ICalDialogProps {
  open: boolean;
  game: GameConfig;
  theme: ThemeMode;
  onClose: () => void;
}

type PlatformKey = "apple" | "google" | "outlook";
type CopyState = "idle" | "copied" | "failed";

const PLATFORMS: Array<{
  id: PlatformKey;
  label: string;
  steps: Array<{ title: string; body: string }>;
}> = [
  {
    id: "apple",
    label: "Apple 日历",
    steps: [
      {
        title: "复制订阅地址，或直接点“添加到日历”",
        body: "iPhone、iPad 和 Mac 的系统日历都识别 webcal 订阅地址。",
      },
      {
        title: "打开系统日历新建订阅",
        body: "Mac 在“文件 → 新建日历订阅”；iPhone 在“设置 → 日历 → 账户 → 添加订阅日历”。",
      },
      {
        title: "粘贴地址并保存",
        body: "按需开启自动刷新，确认活动已经进入日历。",
      },
    ],
  },
  {
    id: "google",
    label: "Google 日历",
    steps: [
      {
        title: "复制订阅地址",
        body: "保持弹窗打开，下一步直接粘贴。",
      },
      {
        title: "打开 Google 日历网页版",
        body: "在“其他日历”旁点加号，选择“通过网址添加”。",
      },
      {
        title: "粘贴并添加日历",
        body: "Android 登录同一个 Google 账号后会自动同步。",
      },
    ],
  },
  {
    id: "outlook",
    label: "Outlook",
    steps: [
      {
        title: "复制订阅地址，或点“添加到日历”",
        body: "桌面版如果被系统拦截，使用复制链接最稳妥。",
      },
      {
        title: "打开 Outlook 添加日历",
        body: "选择“添加日历 → 从 Web 订阅”。",
      },
      {
        title: "粘贴地址并保存",
        body: "建议命名为“游戏活动 · 游戏名”，方便之后单独关闭。",
      },
    ],
  },
];

export function ICalDialog({
  open,
  game,
  theme,
  onClose,
}: ICalDialogProps) {
  const [platform, setPlatform] = useState<PlatformKey>("apple");
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const timeoutRef = useRef<number | undefined>(undefined);

  const url = game.ical ? getIcsSubscribeUrl(game.id) : "";
  const webcalUrl = game.ical ? getWebcalSubscribeUrl(game.id) : "";
  const activePlatform =
    PLATFORMS.find((item) => item.id === platform) ?? PLATFORMS[0];

  useEffect(() => {
    if (!open) return;
    setPlatform("apple");
    setCopyState("idle");
  }, [open, game.id]);

  useEffect(
    () => () => {
      if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
    },
    [],
  );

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
        : "复制链接";

  return (
    <ConfigProvider
      theme={{
        algorithm:
          theme === "dark"
            ? antdTheme.darkAlgorithm
            : antdTheme.defaultAlgorithm,
      }}
    >
      <Modal
        open={open}
        onCancel={onClose}
        footer={null}
        width={780}
        centered
        closable={false}
        mask={{ closable: true }}
        keyboard
        className="ical-modal"
        rootClassName="ical-modal-root"
      >
        <div className="ical-modal-shell">
          <div className="ical-modal-bar">
            <span className="ical-modal-kicker mono">
              <i aria-hidden="true" />
              iCal 订阅
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="关闭订阅弹窗"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <div className="ical-modal-body">
            <h2>
              {game.ical ? (
                <>
                  订阅 <span>{game.shortName}</span> 的活动日历
                </>
              ) : (
                <>
                  {game.shortName} · iCal 订阅
                </>
              )}
            </h2>
            <p className="ical-modal-sub">
              {game.ical
                ? "每款游戏一条独立地址，不会混入其他游戏。"
                : "该游戏暂未提供订阅源，仍可查看当前 28 天档期。"}
            </p>

            {!game.ical && (
              <div className="ical-warning ical-warning-box">
                <b>该游戏暂未提供 iCal 订阅</b>
                <span>订阅源就绪后会出现在这里，不会给你一个空地址。</span>
              </div>
            )}

            {game.ical && (
              <>
                <div
                  className="platform-tabs"
                  role="tablist"
                  aria-label="选择日历平台"
                >
                  {PLATFORMS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={platform === item.id}
                      aria-controls={`ical-panel-${item.id}`}
                      className={`platform-tab${
                        platform === item.id ? " is-active" : ""
                      }`}
                      onClick={() => setPlatform(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <ol
                  id={`ical-panel-${activePlatform.id}`}
                  className="ical-steps"
                  role="tabpanel"
                >
                  {activePlatform.steps.map((step, index) => (
                    <li key={step.title}>
                      <span className="mono">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <div>
                        <b>{step.title}</b>
                        <p>{step.body}</p>
                      </div>
                    </li>
                  ))}
                </ol>

                <div className="ical-url-block">
                  <label className="mono" htmlFor="ical-dialog-url">
                    订阅地址
                  </label>
                  <div className="ical-url-row">
                    <input
                      id="ical-dialog-url"
                      type="text"
                      readOnly
                      value={url}
                      aria-label="iCal 订阅地址"
                    />
                    <button
                      type="button"
                      className="btn btn-cobalt"
                      onClick={handleCopy}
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
                        ? "订阅地址已复制"
                        : copyState === "failed"
                          ? "复制失败，请手动复制订阅地址"
                          : ""}
                    </span>
                  </div>
                </div>

                <div className="ical-modal-actions">
                  <a className="btn btn-cobalt" href={webcalUrl}>
                    添加到日历
                  </a>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={onClose}
                  >
                    完成
                  </button>
                </div>
              </>
            )}

            {!game.ical && (
              <div className="ical-modal-actions">
                <button
                  type="button"
                  className="btn btn-cobalt"
                  onClick={onClose}
                >
                  完成
                </button>
              </div>
            )}

            <p className="ical-modal-note">
              服务端定时刷新订阅源，具体同步时间由你的日历应用决定。取消订阅时，在对应日历里删除即可。
            </p>
          </div>
        </div>
      </Modal>
    </ConfigProvider>
  );
}

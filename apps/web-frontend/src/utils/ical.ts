import { BACKEND_URL } from "@/services/note";

/** 与 Worker 的 /ics/:game 路由保持一致 */
export const getIcsSubscribeUrl = (gameKey: IcsGameKey): string =>
  `${BACKEND_URL.replace(/\/+$/, "")}/ics/${gameKey}`;

/** webcal:// 会交给系统日历应用处理，适合 iPhone / Mac / Outlook 一键订阅 */
export const getWebcalSubscribeUrl = (gameKey: IcsGameKey): string =>
  getIcsSubscribeUrl(gameKey).replace(/^https?:\/\//i, "webcal://");

const copyWithTextarea = (text: string): boolean => {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "0";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return document.execCommand("copy");
  } finally {
    document.body.removeChild(textarea);
  }
};

/** 优先使用 Clipboard API；在非安全上下文或权限被拒时退回 execCommand */
export const copyText = async (text: string): Promise<boolean> => {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续尝试兼容方案
  }
  try {
    return copyWithTextarea(text);
  } catch {
    return false;
  }
};

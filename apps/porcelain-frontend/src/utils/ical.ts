import { BACKEND_URL } from "@/services/gameApi";

export const getIcsSubscribeUrl = (gameKey: string): string =>
  `${BACKEND_URL.replace(/\/+$/, "")}/ics/${gameKey}`;

export const getWebcalSubscribeUrl = (gameKey: string): string =>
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

export const copyText = async (text: string): Promise<boolean> => {
  if (!text) return false;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back for non-secure contexts and denied clipboard permissions.
  }

  try {
    return copyWithTextarea(text);
  } catch {
    return false;
  }
};

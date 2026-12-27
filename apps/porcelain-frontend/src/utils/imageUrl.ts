import { API_BASE } from "@/services/gameApi";

const MIHOYO_IMAGE_HOSTS = new Set([
  "sdk-webstatic.mihoyo.com",
  "webstatic.mihoyo.com",
]);

/**
 * 米哈游图片 CDN 在部分网络下会被限速，统一改走 Worker 图片代理。
 * 传入 width 时对公告横幅做等比缩放并转 WebP；不传则保留原图。
 */
export const optimizeImageUrl = (url: string, width?: number): string => {
  const absolute = url.startsWith("//") ? `https:${url}` : url;
  try {
    const parsed = new URL(absolute);
    if (
      parsed.protocol !== "https:" ||
      !MIHOYO_IMAGE_HOSTS.has(parsed.hostname)
    ) {
      return url;
    }

    if (width && parsed.pathname.startsWith("/upload/ann/")) {
      parsed.searchParams.set(
        "x-oss-process",
        `image/resize,w_${width}/format,webp`,
      );
    }
    return `${API_BASE}/mihoyo-img?url=${encodeURIComponent(parsed.toString())}`;
  } catch {
    return "";
  }
};

// import request from "../utils/request";

// export const BACKEND_URL = "https://aaa.sikara.asia";
export const BACKEND_URL =
  'https://gebc.lee-sikaha.cloudns.ch';

const MIHOYO_IMAGE_HOSTS = new Set([
  'sdk-webstatic.mihoyo.com',
  'webstatic.mihoyo.com'
]);
const GAMEKEE_IMAGE_HOSTS = new Set([
  'cdnimg-v2.gamekee.com',
  'cdnimg.gamekee.com'
]);
const MIHOYO_BANNER_WIDTH = 480;

/**
 * 米哈游图片 CDN 在部分网络下会被限速，改走 Worker 图片代理。
 * 公告横幅统一缩放到 480px WebP；其它路径仅代理不缩放。
 */
export const toMihoyoImageProxyUrl = (imageUrl?: string) => {
  if (!imageUrl) return imageUrl;
  const absolute = imageUrl.startsWith('//') ? `https:${imageUrl}` : imageUrl;
  try {
    const parsed = new URL(absolute);
    if (
      parsed.protocol !== 'https:' ||
      !MIHOYO_IMAGE_HOSTS.has(parsed.hostname)
    ) {
      return imageUrl;
    }
    if (parsed.pathname.startsWith('/upload/ann/')) {
      parsed.searchParams.set(
        'x-oss-process',
        `image/resize,w_${MIHOYO_BANNER_WIDTH}/format,webp`
      );
    }
    return `${BACKEND_URL}/mihoyo-img?url=${encodeURIComponent(parsed.toString())}`;
  } catch {
    return undefined;
  }
};

export const toGamekeeImageProxyUrl = (imageUrl?: string) => {
  if (!imageUrl) return imageUrl;
  const absolute = imageUrl.startsWith('//') ? `https:${imageUrl}` : imageUrl;
  try {
    const parsed = new URL(absolute);
    if (
      parsed.protocol !== 'https:' ||
      !GAMEKEE_IMAGE_HOSTS.has(parsed.hostname)
    ) {
      return imageUrl;
    }
    return `${BACKEND_URL}/gamekee-img?url=${encodeURIComponent(parsed.toString())}`;
  } catch {
    return undefined;
  }
};

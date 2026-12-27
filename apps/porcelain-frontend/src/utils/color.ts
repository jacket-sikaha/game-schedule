import type { CSSProperties } from "react";

export type GameCssVars = CSSProperties & {
  "--gc": string;
  "--gci": string;
};

const parseHex = (hex: string): [number, number, number] => {
  const clean = hex.replace("#", "").trim();
  const value =
    clean.length === 3
      ? clean
          .split("")
          .map((part) => part + part)
          .join("")
      : clean;

  if (!/^[0-9a-f]{6}$/i.test(value)) return [128, 128, 128];

  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
};

const toLinear = (channel: number): number => {
  const value = channel / 255;
  return value <= 0.03928
    ? value / 12.92
    : ((value + 0.055) / 1.055) ** 2.4;
};

const getLuminance = (hex: string): number => {
  const [red, green, blue] = parseHex(hex);
  return (
    0.2126 * toLinear(red) +
    0.7152 * toLinear(green) +
    0.0722 * toLinear(blue)
  );
};

const getContrastRatio = (foreground: string, background: string): number => {
  const foregroundLuminance = getLuminance(foreground);
  const backgroundLuminance = getLuminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
};

const LIGHT_TEXT = "#ffffff";
const DARK_TEXT = "#030c18";

export const getOnAccent = (hex: string): string => {
  return getContrastRatio(hex, LIGHT_TEXT) >=
    getContrastRatio(hex, DARK_TEXT)
    ? LIGHT_TEXT
    : DARK_TEXT;
};

export const getGameStyle = (accent: string): GameCssVars => ({
  "--gc": accent,
  "--gci": getOnAccent(accent),
});

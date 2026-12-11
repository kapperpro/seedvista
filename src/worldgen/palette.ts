import type { DimensionConfig, Rgb } from './types.ts';

export interface Theme {
  /** Ascending elevation stops, as absolute Y. */
  stops: { y: number; color: string }[];
  sky: string;
  /** Null when the dimension has no visible sea. */
  fluid: { y: number } | null;
}

// Relative to sea level.
const OVERWORLD: [number, string][] = [
  [-60, '#0b1d4a'],
  [-30, '#1b4b8c'],
  [-8, '#3f88ba'],
  [-2, '#c8b67c'],
  [1, '#dccb92'],
  [3, '#8fb75f'],
  [8, '#76a84e'],
  [40, '#4a8741'],
  [65, '#6f7a68'],
  [80, '#82827f'],
  [115, '#9c9d9e'],
  [135, '#f2f6fa'],
];

const NETHER: [number, string][] = [
  [-20, '#2b0f10'],
  [0, '#5a1f1c'],
  [30, '#7d322c'],
  [60, '#a2524a'],
  [95, '#c98f80'],
];

// Absolute Y.
const END: [number, string][] = [
  [0, '#4b4666'],
  [30, '#8f8a7c'],
  [55, '#d6d69c'],
  [80, '#f6f7d4'],
];

const toStops = (stops: [number, string][], base: number) => stops.map(([y, color]) => ({ y: y + base, color }));

export function themeFor(config: DimensionConfig): Theme {
  const hasSea = config.fluid !== 'none' && config.seaLevel > config.minY;
  // Without a sea (floating islands), place the gradient in the lower part of the world.
  const base = hasSea ? config.seaLevel : Math.round(config.minY + config.height / 4);
  if (config.fluid === 'lava') {
    return {
      stops: toStops(NETHER, base),
      sky: '#1d0d0f',
      fluid: hasSea ? { y: config.seaLevel } : null,
    };
  }
  if (config.fluid === 'none') {
    return { stops: toStops(END, 0), sky: '#15121f', fluid: null };
  }
  return {
    stops: toStops(OVERWORLD, base),
    sky: '#a9c6dc',
    fluid: hasSea ? { y: config.seaLevel } : null,
  };
}

export function hexToRgb(hex: string): Rgb {
  const value = parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

/** Elevation colors (sRGB, 0–255), one per block of height starting at `minY`. */
export function buildColorTable(theme: Theme, minY: number, height: number): Rgb[] {
  const stops = theme.stops.map(({ y, color }) => ({ y, rgb: hexToRgb(color) }));
  return Array.from({ length: height + 1 }, (_, i) => {
    const y = minY + i;
    const upper = stops.findIndex(stop => stop.y >= y);
    if (upper === 0) return stops[0].rgb;
    if (upper === -1) return stops[stops.length - 1].rgb;
    const [a, b] = [stops[upper - 1], stops[upper]];
    const t = (y - a.y) / (b.y - a.y);
    return a.rgb.map((v, c) => Math.round(v + (b.rgb[c] - v) * t)) as unknown as Rgb;
  });
}

const LINEAR = Uint8Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return Math.round(255 * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
});

/** sRGB to linear, as vertex colors need. */
export function toLinear(rgb: Rgb): Rgb {
  return [LINEAR[Math.round(rgb[0])], LINEAR[Math.round(rgb[1])], LINEAR[Math.round(rgb[2])]];
}

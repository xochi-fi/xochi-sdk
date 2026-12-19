/**
 * Jazzicon, the generated identicon MetaMask shows for an account, as data.
 *
 * A port of @metamask/jazzicon 2.0.0 (ISC, Copyright (c) 2020 MetaMask) and
 * the MT19937 generator it draws from (mersenne-twister 1.1.0, after Makoto
 * Matsumoto and Takuji Nishimura's reference C code, BSD-3-Clause). Notices:
 * licenses/jazzicon-ISC.txt and licenses/mt19937-BSD-3-Clause.txt. The upstream
 * package builds DOM nodes imperatively and pulls color@0.11; this returns the
 * same shapes as plain data for React to draw. The output for an address
 * matches MetaMask's (seed = first four address bytes), held to recorded
 * upstream output by jazzicon.test.ts.
 *
 * Decorative only: 32 bits of the address choose the picture, so a look-alike
 * address can be ground to the same icon. Never offer it as a way to confirm
 * an address.
 */

const PALETTE = [
  "#01888C",
  "#FC7500",
  "#034F5D",
  "#F73F01",
  "#FC1960",
  "#C7144C",
  "#F3C100",
  "#1598F2",
  "#2465E1",
  "#F19E02",
] as const;
const SHAPE_COUNT = 3;
const WOBBLE = 30;
/** The upstream diameter; the drawing scales through its viewBox. */
export const JAZZICON_SIZE = 100;

export interface JazziconShape {
  readonly transform: string;
  readonly fill: string;
}

export interface Jazzicon {
  readonly background: string;
  readonly shapes: readonly JazziconShape[];
}

const N = 624;
const M = 397;

/** MT19937 with init_genrand seeding; `next()` is mersenne-twister's random(). */
function mersenneTwister(seed: number): () => number {
  const state = new Uint32Array(N);
  state[0] = seed >>> 0;
  for (let i = 1; i < N; i++) {
    const s = state[i - 1]! ^ (state[i - 1]! >>> 30);
    state[i] = Math.imul(s, 1812433253) + i;
  }
  let index = N;
  const twist = (): void => {
    for (let k = 0; k < N; k++) {
      const y = (state[k]! & 0x80000000) | (state[(k + 1) % N]! & 0x7fffffff);
      state[k] = state[(k + M) % N]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
    }
    index = 0;
  };
  return () => {
    if (index >= N) twist();
    let y = state[index++]!;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return (y >>> 0) / 4294967296;
  };
}

type Rgb = readonly [number, number, number];

function hexToRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

// color-convert's rgb.hsl and hsl.rgb, with color@0.11's rounding: every
// channel is rounded after each conversion, so a hue shift lands on the same
// integer RGB upstream produces.
function rgbToHsl([red, green, blue]: Rgb): Rgb {
  const r = red / 255;
  const g = green / 255;
  const b = blue / 255;
  const min = Math.min(r, g, b);
  const max = Math.max(r, g, b);
  const delta = max - min;
  let hue = 0;
  if (max !== min) {
    if (r === max) hue = (g - b) / delta;
    else if (g === max) hue = 2 + (b - r) / delta;
    else hue = 4 + (r - g) / delta;
  }
  hue = Math.min(hue * 60, 360);
  if (hue < 0) hue += 360;
  const lightness = (min + max) / 2;
  const saturation =
    max === min ? 0 : lightness <= 0.5 ? delta / (max + min) : delta / (2 - max - min);
  return [Math.round(hue), Math.round(saturation * 100), Math.round(lightness * 100)];
}

function hslToRgb([hue, saturation, lightness]: Rgb): Rgb {
  const h = hue / 360;
  const s = saturation / 100;
  const l = lightness / 100;
  if (s === 0) {
    const grey = Math.round(l * 255);
    return [grey, grey, grey];
  }
  const t2 = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const t1 = 2 * l - t2;
  const channel = (offset: number): number => {
    let t3 = h + offset;
    if (t3 < 0) t3++;
    if (t3 > 1) t3--;
    const value =
      6 * t3 < 1
        ? t1 + (t2 - t1) * 6 * t3
        : 2 * t3 < 1
          ? t2
          : 3 * t3 < 2
            ? t1 + (t2 - t1) * (2 / 3 - t3) * 6
            : t1;
    return Math.round(Math.min(255, Math.max(0, value * 255)));
  };
  return [channel(1 / 3), channel(0), channel(-1 / 3)];
}

function rotateHue(hex: string, degrees: number): string {
  const [hue, saturation, lightness] = rgbToHsl(hexToRgb(hex));
  const shifted = (hue + degrees) % 360;
  const capped = Math.min(360, Math.max(0, shifted < 0 ? 360 + shifted : shifted));
  const rgb = hslToRgb([Math.round(capped), saturation, lightness]);
  return `#${rgb.map((channel) => channel.toString(16).toUpperCase().padStart(2, "0")).join("")}`;
}

/**
 * MetaMask's seed for an address: its first four bytes. Anything else (a
 * stealth meta-address, a zk.money alias) seeds from a 32-bit FNV-1a hash.
 */
export function jazziconSeed(value: string): number {
  if (/^0x[0-9a-f]{8}/i.test(value)) return Number.parseInt(value.slice(2, 10), 16);
  let hash = 0x811c9dc5;
  for (const char of value) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return hash >>> 0;
}

export function jazzicon(seed: number): Jazzicon {
  const random = mersenneTwister(seed);
  const amount = random() * 30 - WOBBLE / 2;
  const remaining = PALETTE.map((hex) => rotateHue(hex, amount));
  const takeColor = (): string => {
    random();
    return remaining.splice(Math.floor(remaining.length * random()), 1)[0]!;
  };
  const background = takeColor();
  const center = JAZZICON_SIZE / 2;
  const shapes = Array.from({ length: SHAPE_COUNT }, (_, i) => {
    const firstRot = random();
    const angle = Math.PI * 2 * firstRot;
    const velocity = (JAZZICON_SIZE / SHAPE_COUNT) * random() + (i * JAZZICON_SIZE) / SHAPE_COUNT;
    const tx = Math.cos(angle) * velocity;
    const ty = Math.sin(angle) * velocity;
    const rotation = firstRot * 360 + random() * 180;
    return {
      transform: `translate(${tx} ${ty}) rotate(${rotation.toFixed(1)} ${center} ${center})`,
      fill: takeColor(),
    };
  });
  return { background, shapes };
}

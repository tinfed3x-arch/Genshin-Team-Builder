// Reads owned characters (with constellations) and weapons (with
// refinements) from screenshots of two game screens:
//   - Characters → Attributes, with the portrait list on the left.
//   - Inventory → Weapons, the weapon grid.
// Everything runs in the browser:
//   1. Find the cards by their light "Lv. NN" label strips. Which screen it
//      is follows from where the cards are (weapon grids are wider).
//   2. Identify each card by comparing its art with every character's or
//      weapon's icon. The card shows that art unscaled over a rarity
//      background, so only the icon's opaque pixels are compared.
//   3. Read the badge in the card's corner:
//      characters, bottom-left: none = C0, gold box = C6, else a digit;
//      weapons, top-left: orange box = R5, else a digit.

import { getAllWeaponNames, getCharacterData, getCharacterNames, getWeaponData } from "./genshin";

const ENKA_UI = "https://enka.network/ui";
const N = 32; // card/icon comparison size
export const TRAVELER = "Traveler";

/** Mean per-pixel RGB difference (sum of 3 channels) at or below which a match is trusted. */
export const SURE_SCORE = 45;
/** Above this, the card is treated as unrecognised. */
export const MAX_SCORE = 75;

export type ScanKind = "character" | "weapon";
type Ref = { name: string; px: Uint8ClampedArray; rarity: number; hist?: Float32Array };
type Area = { x0: number; x1: number; y0: number; y1: number };

export type ScanCard = {
  id: string;
  kind: ScanKind;
  source: string;
  thumb: string;
  /** Best guess: an app character/weapon name or "Traveler"; null if unrecognised. */
  name: string | null;
  score: number;
  alternatives: { name: string; score: number }[];
  /** Constellation (characters) or refinement (weapons). */
  rank: number;
  rankSure: boolean;
  /** Characters: set by mergeScans when the screenshot showed no constellation badges at all. */
  badgesHidden?: boolean;
  /** Weapons: how many copies were merged into this entry. */
  copies?: number;
  /** Weapons: the badge is orange, i.e. this copy is at its highest refinement. */
  maxed?: boolean;
  /** Weapons: refinements of spare copies, and the refinement combining them would reach. */
  spares?: number[];
  refineTo?: number;
};

// Per-screen geometry, as fractions of the card's width. The icon square
// starts `iconTop` below the point one card width above the label strip.
const LAYOUT: Record<ScanKind, { iconTop: number; mask: Area; minPx: number; box: Area; digit: Area }> = {
  character: {
    iconTop: 0,
    // Centre column: the corners hold the element, star and badge overlays.
    mask: { x0: 0.22, x1: 0.78, y0: 0.04, y1: 0.96 },
    minPx: 60,
    box: { x0: 0.045, x1: 0.135, y0: 0.8, y1: 0.92 },
    digit: { x0: 0.035, x1: 0.145, y0: 0.795, y1: 0.95 },
  },
  weapon: {
    // Measured from the strip edge below the rarity stars.
    iconTop: -0.01,
    // Skips the refinement/lock badges, the wielder's face, "New" and stars.
    mask: { x0: 0.19, x1: 0.81, y0: 0.16, y1: 0.81 },
    minPx: 25,
    box: { x0: 0.05, x1: 0.16, y0: 0.03, y1: 0.14 },
    digit: { x0: 0.02, x1: 0.19, y0: -0.01, y1: 0.175 },
  },
};

// ---------------------------------------------------------------------------
// Reference icons
// ---------------------------------------------------------------------------

const refsPromise: Partial<Record<ScanKind, Promise<Ref[]>>> = {};

type IconItem = { name: string; file: string; rarity: number };

// Enka's character list names every outfit's icon. Fetched when scanning
// (not bundled), so new outfits are recognised without an app update.
const ENKA_AVATARS = "https://raw.githubusercontent.com/EnkaNetwork/API-docs/master/store/gi/avatars.json";

/** Outfit icons by the character's icon key ("Charlotte" → ["UI_AvatarIcon_CharlotteCostumeDong"]). */
const costumeIcons = async (): Promise<Map<string, string[]>> => {
  const map = new Map<string, string[]>();
  try {
    const res = await fetch(ENKA_AVATARS);
    if (!res.ok) return map;
    const data = (await res.json()) as Record<string, { SideIconName?: string; Costumes?: Record<string, { Icon?: string }> }>;
    const file = (path: string) => path.replace(/^.*\//, "").replace(/\.png$/, "");
    for (const v of Object.values(data)) {
      const key = v.SideIconName ? file(v.SideIconName).replace("UI_AvatarIcon_Side_", "") : null;
      const icons = Object.values(v.Costumes ?? {})
        .map((c) => (c.Icon ? file(c.Icon) : null))
        .filter((f): f is string => !!f);
      if (key && icons.length) map.set(key, [...(map.get(key) ?? []), ...icons]);
    }
  } catch {
    // Without the list, outfits just aren't recognised.
  }
  return map;
};

const iconList = async (kind: ScanKind): Promise<IconItem[]> => {
  const out: IconItem[] = [];
  const add = (name: string, data: unknown, keys: string[]) => {
    const d = data as { images?: Record<string, unknown>; rarity?: unknown } | null;
    for (const k of keys) {
      const file = d?.images?.[k];
      if (typeof file === "string" && file) out.push({ name, file, rarity: Number(d?.rarity) || 0 });
    }
  };
  if (kind === "character") {
    const costumes = await costumeIcons();
    const withOutfits = (name: string, file: string, rarity: number) => {
      out.push({ name, file, rarity });
      for (const c of costumes.get(file.replace("UI_AvatarIcon_", "")) ?? []) out.push({ name, file: c, rarity });
    };
    withOutfits(TRAVELER, "UI_AvatarIcon_PlayerBoy", 5);
    withOutfits(TRAVELER, "UI_AvatarIcon_PlayerGirl", 5);
    for (const name of getCharacterNames()) {
      if (name.startsWith("Traveler (")) continue;
      const d = getCharacterData(name) as { images?: Record<string, unknown>; rarity?: unknown } | null;
      // The newest characters can lack an icon name in the data; the game's
      // naming is predictable enough to try.
      const known = d?.images?.filename_icon;
      const file = typeof known === "string" && known ? known : `UI_AvatarIcon_${name.replace(/[^A-Za-z]/g, "")}`;
      withOutfits(name, file, Number(d?.rarity) || 0);
    }
  } else {
    // Weapons switch to their "awakened" art after the second ascension.
    for (const name of getAllWeaponNames()) {
      // 1–2★ weapons are never worth tracking; their cards are skipped too.
      if (Number((getWeaponData(name) as { rarity?: unknown } | null)?.rarity) < 3) continue;
      add(name, getWeaponData(name), ["filename_icon", "filename_awakenIcon"]);
    }
  }
  return out;
};

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });

const makeCanvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return { c, ctx };
};

// Resize to 4N first, then halve twice. Screenshot crops (~150 px) and icons
// (256 px) then go through the same final steps and blur alike. The work
// canvases are reused: matching calls this thousands of times.
let stages: ReturnType<typeof makeCanvas>[] | null = null;
export const downscale = (src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number): Uint8ClampedArray => {
  stages ??= [makeCanvas(N * 4, N * 4), makeCanvas(N * 2, N * 2), makeCanvas(N, N)];
  const [a, b, c] = stages;
  a.ctx.clearRect(0, 0, N * 4, N * 4);
  a.ctx.drawImage(src, sx, sy, sw, sh, 0, 0, N * 4, N * 4);
  b.ctx.clearRect(0, 0, N * 2, N * 2);
  b.ctx.drawImage(a.c, 0, 0, N * 2, N * 2);
  c.ctx.clearRect(0, 0, N, N);
  c.ctx.drawImage(b.c, 0, 0, N, N);
  return c.ctx.getImageData(0, 0, N, N).data;
};

export const loadReferences = (
  kind: ScanKind,
  onProgress?: (done: number, total: number) => void,
): Promise<Ref[]> => {
  const cached = refsPromise[kind];
  if (cached) return cached;
  const promise = (async () => {
    const list = await iconList(kind);
    const refs: Ref[] = [];
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const item = list[next++];
        try {
          const img = await loadImage(`${ENKA_UI}/${item.file}.png`);
          const px = downscale(img, 0, 0, img.naturalWidth, img.naturalHeight);
          refs.push({
            name: item.name,
            px,
            rarity: item.rarity,
            hist: kind === "weapon" ? iconHistogram(px) : undefined,
          });
        } catch {
          // A missing icon only means that one can't be recognised.
        }
        onProgress?.(++done, list.length);
      }
    };
    await Promise.all(Array.from({ length: 12 }, worker));
    if (refs.length < list.length / 2) {
      delete refsPromise[kind];
      throw new Error(`Couldn't download the ${kind} icons. Check your connection and try again.`);
    }
    return refs;
  })();
  refsPromise[kind] = promise;
  return promise;
};

// ---------------------------------------------------------------------------
// Card detection
// ---------------------------------------------------------------------------

/** top: strip edge measured over its left part; edgeTop: at its very left, clear of weapon stars. */
type Strip = { x: number; top: number; edgeTop: number; w: number };
type Rect = { x: number; y: number; w: number };

// The label strips are one flat warm grey, rgb(233, 229, 220). White hair and
// clothing in the art is brighter or cooler, so a tight match keeps it out.
const isLabel = (d: Uint8ClampedArray, i: number) =>
  Math.abs(d[i] - 233) <= 12 && Math.abs(d[i + 1] - 229) <= 12 && Math.abs(d[i + 2] - 220) <= 14 && d[i] >= d[i + 2] + 4;

/** Finds the "Lv. NN" label strips under the cards. */
export const findStrips = (img: ImageData): Strip[] => {
  const { width: W, height: H, data } = img;
  const xMax = Math.floor(W * 0.7);
  const minStrip = H * 0.09;
  const maxStrip = H * 0.2;

  // Rows that contain a lot of label colour form horizontal bands.
  const rowMin = (minStrip / 2) * 0.6;
  const bands: [number, number][] = [];
  let start = -1;
  for (let y = 0; y <= H; y++) {
    let c = 0;
    if (y < H) for (let x = 0; x < xMax; x += 2) if (isLabel(data, (y * W + x) * 4)) c++;
    const hit = y < H && c >= rowMin;
    if (hit && start < 0) start = y;
    if (!hit && start >= 0) {
      if (y - start >= Math.max(4, H * 0.008)) bands.push([start, y]);
      start = -1;
    }
  }

  const found: Strip[] = [];
  for (const [b0, b1] of bands) {
    // Columns with label colour in some of the band's rows. The "Lv. 90"
    // letters leave short gaps; cards are further apart than that.
    const runs: [number, number][] = [];
    let s = -1;
    let gap = 0;
    for (let x = 0; x <= xMax; x++) {
      let c = 0;
      if (x < xMax) for (let y = b0; y < b1; y++) if (isLabel(data, (y * W + x) * 4)) c++;
      const on = x < xMax && c >= (b1 - b0) * 0.15;
      if (on) {
        if (s < 0) s = x;
        gap = 0;
      } else if (s >= 0 && ++gap > H * 0.011) {
        runs.push([s, x - gap + 1]);
        s = -1;
        gap = 0;
      }
    }
    for (const [x0, x1] of runs) {
      const w = x1 - x0;
      if (w < minStrip || w > maxStrip) continue;
      // The top edge isn't straight everywhere (curved portrait corners,
      // stars sitting on it), so measure it over the strip's left part.
      const lx0 = x0 + Math.round(w * 0.1), lx1 = x0 + Math.round(w * 0.35);
      let top = b0;
      for (let y = b0; y < b1; y++) {
        let c = 0;
        for (let x = lx0; x < lx1; x++) if (isLabel(data, (y * W + x) * 4)) c++;
        if (c >= (lx1 - lx0) * 0.6) {
          top = y;
          break;
        }
      }
      // Weapon cards' 4–5 stars sit on that part of the edge; just inside the
      // left end is clear of them.
      const ex0 = x0 + Math.round(w * 0.03), ex1 = x0 + Math.round(w * 0.12);
      let edgeTop = top;
      for (let y = Math.max(0, top - Math.round(w * 0.1)); y <= top; y++) {
        let c = 0;
        for (let x = ex0; x < ex1; x++) if (isLabel(data, (y * W + x) * 4)) c++;
        if (c >= (ex1 - ex0) * 0.6) {
          edgeTop = y;
          break;
        }
      }
      if (top - w >= 0) found.push({ x: x0, top, edgeTop, w });
    }
  }
  if (!found.length) return [];
  // Keep the strips whose width agrees with the majority (drops buttons).
  const widths = found.map((r) => r.w).sort((a, b) => a - b);
  const median = widths[Math.floor(widths.length / 2)];
  return found.filter((r) => Math.abs(r.w - median) <= median * 0.08);
};

/** Which screen a screenshot shows, from where its cards are. */
export const detectKind = (strips: Strip[], width: number): ScanKind =>
  strips.filter((s) => s.x > width * 0.42).length >= 2 ? "weapon" : "character";

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

export const compare = (por: Uint8ClampedArray, ref: Uint8ClampedArray, kind: ScanKind): number => {
  const { mask, minPx } = LAYOUT[kind];
  let d = 0;
  let n = 0;
  for (let y = Math.floor(N * mask.y0); y < Math.floor(N * mask.y1); y++) {
    for (let x = Math.floor(N * mask.x0); x < Math.floor(N * mask.x1); x++) {
      const i = (y * N + x) * 4;
      if (ref[i + 3] <= 230) continue;
      d += Math.abs(por[i] - ref[i]) + Math.abs(por[i + 1] - ref[i + 1]) + Math.abs(por[i + 2] - ref[i + 2]);
      n++;
    }
  }
  return n > minPx ? d / n : 999;
};

const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

// --- Weapons -----------------------------------------------------------------
// The weapon grid frames each weapon's art its own way (some are shown
// larger or shifted), so a fixed placement doesn't work. Instead:
//   1. Keep weapons of the card's rarity (its background colour).
//   2. Shortlist the ones whose colours match the card's art.
//   3. Search scale and position for the shortlist only.

const HIST_BINS = 64; // 4 levels per channel
const histBin = (r: number, g: number, b: number) => ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);

const iconHistogram = (px: Uint8ClampedArray): Float32Array => {
  const h = new Float32Array(HIST_BINS);
  let n = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] <= 230) continue;
    h[histBin(px[i], px[i + 1], px[i + 2])]++;
    n++;
  }
  if (n) for (let i = 0; i < HIST_BINS; i++) h[i] /= n;
  return h;
};

/** Card art colours, leaving out the background and the corner overlays. */
const cardHistogram = (por: Uint8ClampedArray, bg: [number, number, number]): Float32Array => {
  const h = new Float32Array(HIST_BINS);
  let n = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!cleanArt((x + 0.5) / N, (y + 0.5) / N)) continue;
      const i = (y * N + x) * 4;
      const r = por[i], g = por[i + 1], b = por[i + 2];
      if (Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) < 60) continue;
      h[histBin(r, g, b)]++;
      n++;
    }
  }
  if (n) for (let i = 0; i < HIST_BINS; i++) h[i] /= n;
  return h;
};

const histOverlap = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < HIST_BINS; i++) s += Math.min(a[i], b[i]);
  return s;
};

/** Card background colour, from the middle of its left and right edges. */
export const cardBackground = (img: ImageData, card: Rect): [number, number, number] => {
  const pts: [number, number, number][] = [];
  for (const fx of [0.03, 0.05, 0.95, 0.97]) {
    for (const fy of [0.4, 0.5, 0.6]) {
      const x = Math.min(img.width - 1, Math.max(0, Math.round(card.x + card.w * fx)));
      const y = Math.min(img.height - 1, Math.max(0, Math.round(card.y + card.w * fy)));
      const i = (y * img.width + x) * 4;
      pts.push([img.data[i], img.data[i + 1], img.data[i + 2]]);
    }
  }
  pts.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  return pts[pts.length >> 1];
};

/** Rarity from the background: orange 5★, purple 4★, blue 3★, green 2★, grey 1★. */
export const rarityOf = ([r, g, b]: [number, number, number]): number | null => {
  if (r > 150 && b < 100 && r - b > 70) return 5;
  if (b > 130 && r > g + 15 && b > g + 30) return 4;
  if (b > r + 30 && g > r + 10) return 3;
  if (g > r + 15 && g > b + 5) return 2;
  if (Math.max(r, g, b) - Math.min(r, g, b) < 25) return 1;
  return null;
};

type Fit = { name: string; score: number; px: Uint8ClampedArray };

/**
 * Whether a point (in card-width units, from the card square's top-left) is
 * clean weapon art: on this card, and clear of the refinement badge and
 * lock (top-left), the wielder's portrait and "New" tag (top-right) and the
 * stars (bottom).
 */
const cleanArt = (u: number, v: number) =>
  u > 0.04 && u < 0.96 && v > 0.03 && v < 0.8 && !(u < 0.22 && v < 0.33) && !(u > 0.6 && v < 0.27);

/** Like compare(), but only over pixels whose spot on the card is clean art. */
export const compareMasked = (por: Uint8ClampedArray, ref: Uint8ClampedArray, valid: Uint8Array): number => {
  let d = 0;
  let n = 0;
  for (let k = 0; k < N * N; k++) {
    if (!valid[k]) continue;
    const i = k * 4;
    if (ref[i + 3] <= 230) continue;
    d += Math.abs(por[i] - ref[i]) + Math.abs(por[i + 1] - ref[i + 1]) + Math.abs(por[i + 2] - ref[i + 2]);
    n++;
  }
  return n > 25 ? d / n : 999;
};

/** Clean-art mask for an S-wide crop whose top-left is (x, y), relative to the card. */
export const cleanMask = (card: Rect, x: number, y: number, S: number): Uint8Array => {
  const m = new Uint8Array(N * N);
  for (let py = 0; py < N; py++) {
    for (let px = 0; px < N; px++) {
      const u = (x + ((px + 0.5) / N) * S - card.x) / card.w;
      const v = (y + ((py + 0.5) / N) * S - card.y) / card.w;
      m[py * N + px] = cleanArt(u, v) ? 1 : 0;
    }
  }
  return m;
};

export const matchWeapon = (src: HTMLCanvasElement, img: ImageData, card: Rect, refs: Ref[]): Fit[] | null => {
  const bg = cardBackground(img, card);
  const rarity = rarityOf(bg);
  // 1–2★ weapons (green or grey cards) are skipped.
  if (rarity !== null && rarity < 3) return null;
  const pool = rarity ? refs.filter((r) => r.rarity === rarity) : refs;
  const best = new Map<string, Fit & { s: number; cx: number; cy: number }>();
  const tryFit = (s: number, cx: number, cy: number, cands: Ref[]) => {
    const S = card.w * s;
    const x = card.x + card.w / 2 + cx * card.w - S / 2;
    const y = card.y + card.w / 2 + cy * card.w - S / 2;
    const p = downscale(src, x, y, S, S);
    const valid = cleanMask(card, x, y, S);
    for (const r of cands) {
      const score = compareMasked(p, r.px, valid);
      if (score < (best.get(r.name)?.score ?? Infinity)) best.set(r.name, { name: r.name, score, px: r.px, s, cx, cy });
    }
  };
  const refine = (count: number, ds: number, dc: number) => {
    for (const f of [...best.values()].sort((a, b) => a.score - b.score).slice(0, count)) {
      const cands = pool.filter((r) => r.name === f.name);
      for (let s = f.s - 2 * ds; s <= f.s + 2.01 * ds; s += ds)
        for (let cx = f.cx - 2 * dc; cx <= f.cx + 2.01 * dc; cx += dc)
          for (let cy = f.cy - 2 * dc; cy <= f.cy + 2.01 * dc; cy += dc) tryFit(s, cx, cy, cands);
    }
  };
  const bestScore = () => Math.min(...[...best.values()].map((f) => f.score), 999);

  // 1. Fast: shortlist by colours and by a direct comparison at the two
  //    commonest framings, then search scale and position for the shortlist.
  //    Long weapons are usually shown smaller than their icon and shifted.
  const shortNames = new Set<string>();
  const takeTop = (ranked: Ref[], count: number) => {
    let added = 0;
    for (const r of ranked) {
      if (added >= count) break;
      if (!shortNames.has(r.name)) {
        shortNames.add(r.name);
        added++;
      }
    }
  };
  const plain = downscale(src, card.x, card.y, card.w, card.w);
  const hist = cardHistogram(plain, bg);
  takeTop([...pool].sort((a, b) => histOverlap(hist, b.hist!) - histOverlap(hist, a.hist!)), 15);
  for (const s of [1, 1.25]) {
    const S = card.w * s;
    const x = card.x + card.w / 2 - S / 2, y = card.y + card.w / 2 - S / 2;
    const p = downscale(src, x, y, S, S);
    const valid = cleanMask(card, x, y, S);
    const scores = new Map(pool.map((r) => [r, compareMasked(p, r.px, valid)]));
    takeTop([...pool].sort((a, b) => scores.get(a)! - scores.get(b)!), 8);
  }
  const short = pool.filter((r) => shortNames.has(r.name));
  for (let s = 1; s <= 1.61; s += 0.15)
    for (let cx = -0.24; cx <= 0.241; cx += 0.06)
      for (let cy = -0.24; cy <= 0.241; cy += 0.06) tryFit(s, cx, cy, short);
  refine(3, 0.025, 0.02);

  // 2. Thorough, only when that isn't convincing: every weapon of this
  //    rarity, including art shown larger than its icon (some books), then
  //    narrow in on the leaders.
  if (bestScore() > SURE_SCORE) {
    // Matches are sharp: a few pixels off and the right weapon scores badly,
    // so positions are stepped finely.
    for (const s of [0.65, 0.85, 1.05, 1.25, 1.45])
      for (let cx = -0.2; cx <= 0.201; cx += 0.05)
        for (let cy = -0.2; cy <= 0.201; cy += 0.05) tryFit(s, cx, cy, pool);
    refine(6, 0.05, 0.025);
    refine(3, 0.02, 0.012);
  }
  return [...best.values()].map(({ name, score, px }) => ({ name, score, px })).sort((a, b) => a.score - b.score);
};

// ---------------------------------------------------------------------------
// Badge digits
// ---------------------------------------------------------------------------

type Glyph = { grid: Uint8Array; aspect: number; h?: number };
const GW = 12, GH = 16;

export const glyphFromMask = (mask: Uint8Array, mw: number, mh: number): Glyph | null => {
  // Largest 4-connected component.
  const seen = new Uint8Array(mask.length);
  let best: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue;
    const comp: number[] = [];
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      comp.push(p);
      const x = p % mw, y = (p / mw) | 0;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= mw || ny >= mh) continue;
        const q = ny * mw + nx;
        if (mask[q] && !seen[q]) {
          seen[q] = 1;
          stack.push(q);
        }
      }
    }
    if (comp.length > best.length) best = comp;
  }
  if (best.length < 6) return null;
  let bx0 = mw, bx1 = 0, by0 = mh, by1 = 0;
  for (const p of best) {
    const x = p % mw, y = (p / mw) | 0;
    bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x);
    by0 = Math.min(by0, y); by1 = Math.max(by1, y);
  }
  const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
  if (bh < 5) return null;
  const only = new Uint8Array(mask.length);
  for (const p of best) only[p] = 1;
  // Scale to GH rows high, keep the aspect ratio, centre horizontally.
  const gw = Math.min(GW, Math.max(1, Math.round((bw * GH) / bh)));
  const off = Math.floor((GW - gw) / 2);
  const grid = new Uint8Array(GW * GH);
  for (let gy = 0; gy < GH; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const sx0 = bx0 + Math.floor((gx / gw) * bw), sx1 = bx0 + Math.max(Math.floor(((gx + 1) / gw) * bw), Math.floor((gx / gw) * bw) + 1);
      const sy0 = by0 + Math.floor((gy / GH) * bh), sy1 = by0 + Math.max(Math.floor(((gy + 1) / GH) * bh), Math.floor((gy / GH) * bh) + 1);
      let on = 0, all = 0;
      for (let y = sy0; y < sy1; y++) for (let x = sx0; x < sx1; x++) { all++; on += only[y * mw + x]; }
      grid[gy * GW + gx + off] = on * 2 >= all ? 1 : 0;
    }
  }
  return { grid, aspect: bw / bh, h: bh };
};

// Digits read from real badges (12×16 grids, rows separated by "/").
const GAME_DIGITS: { digit: number; aspect: number; rows: string }[] = [
  {
    digit: 1,
    aspect: 0.39,
    rows: "000000111000/000001111000/000111111000/000001111000/000000111000/000000111000/000000111000/000000111000/000000111000/000000111000/000000111000/000000111000/000000111000/000000111000/000000111000/000000111000",
  },
  {
    digit: 2,
    aspect: 0.68,
    rows: "000111111000/011111111100/011110111110/111100011110/111100001110/111000011110/000000011110/000000111100/000001111000/000011110000/001111000000/011110000000/011110000000/111111111110/111111111110/111111111100",
  },
  {
    digit: 3,
    aspect: 0.67,
    rows: "001111111100/011100011110/111000001110/111000001110/000000001110/000000001110/000000011110/000011111100/000000011110/000000001110/000000000110/110000000110/111000000110/111000001110/011100011110/001111111100",
  },
  {
    digit: 4,
    aspect: 0.78,
    rows: "000000011000/000000111100/000001111100/000001111100/000001111100/000011111100/000010111100/001110111100/001000111100/011000111100/111000111110/111111111111/111111111111/000000111110/000000111100/000000011100",
  },
  {
    digit: 5,
    aspect: 0.68,
    rows: "000111111100/001111111110/001111111100/001110000000/011100000000/011100000000/011111110000/011111111100/001000111110/000000011110/000000001110/110000001110/111000001110/111000011110/011100111110/001111111100",
  },
  // From weapon refinement badges (same typeface, drawn smaller).
  {
    digit: 1,
    aspect: 0.29,
    rows: "000000110000/000011110000/000111110000/000001110000/000001110000/000001110000/000001110000/000001110000/000001110000/000001110000/000001110000/000001110000/000001110000/000001110000/000001110000/000001110000",
  },
  {
    digit: 2,
    aspect: 0.67,
    rows: "000011110000/001110011100/011100001110/011000000110/111000000110/111000000110/000000000110/000000001110/000000111100/000001110000/000011000000/000111000000/011110000000/011110000000/111110000000/111111111110",
  },
  {
    digit: 3,
    aspect: 0.71,
    rows: "001111111100/011000001110/111000001110/010000000110/000000000110/000000001110/000000001100/000001111100/000000011100/000000001110/000000000110/000000000110/110000000110/110000000110/011000001110/011111111100",
  },
  {
    digit: 4,
    aspect: 0.78,
    rows: "000000011000/000000111100/000001111100/000001111100/000000111100/000000111100/000000111100/001000111100/001000111100/011000111100/111000111100/111111111111/111111111111/000000111100/000000111100/000000111000",
  },
];

let digitTemplates: { digit: number; glyph: Glyph }[] | null = null;

const getDigitTemplates = () => {
  if (digitTemplates) return digitTemplates;
  digitTemplates = GAME_DIGITS.map(({ digit, aspect, rows }) => ({
    digit,
    glyph: { aspect, grid: Uint8Array.from(rows.replace(/\//g, ""), (ch) => (ch === "1" ? 1 : 0)) },
  }));
  const fonts = ['bold 64px "Arial", sans-serif', 'bold 64px "Helvetica Neue", "Segoe UI", sans-serif', "bold 64px sans-serif"];
  for (const font of fonts) {
    for (let digit = 1; digit <= 5; digit++) {
      const { ctx } = makeCanvas(64, 80);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, 64, 80);
      ctx.fillStyle = "#fff";
      ctx.font = font;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillText(String(digit), 32, 42);
      const d = ctx.getImageData(0, 0, 64, 80).data;
      const mask = new Uint8Array(64 * 80);
      for (let i = 0; i < mask.length; i++) mask[i] = d[i * 4] > 128 ? 1 : 0;
      const glyph = glyphFromMask(mask, 64, 80);
      if (glyph) digitTemplates.push({ digit, glyph });
    }
  }
  return digitTemplates;
};

export const classifyDigit = (g: Glyph, allowed = [1, 2, 3, 4, 5]): { digit: number; sure: boolean } => {
  const scores = new Map<number, number>();
  for (const t of getDigitTemplates()) {
    if (!allowed.includes(t.digit)) continue;
    let inter = 0, uni = 0;
    for (let i = 0; i < g.grid.length; i++) {
      inter += g.grid[i] & t.glyph.grid[i];
      uni += g.grid[i] | t.glyph.grid[i];
    }
    const s = (uni ? inter / uni : 0) - Math.abs(Math.log(g.aspect / t.glyph.aspect)) * 0.3;
    scores.set(t.digit, Math.max(scores.get(t.digit) ?? -9, s));
  }
  const ranked = [...scores].sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  return { digit: best[0], sure: best[1] >= 0.5 && best[1] - (second?.[1] ?? 0) >= 0.08 };
};

const areaPx = (card: Rect, a: Area, W: number, H: number) => ({
  x0: Math.max(0, card.x + Math.floor(card.w * a.x0)),
  x1: Math.min(W, card.x + Math.ceil(card.w * a.x1)),
  y0: Math.max(0, card.y + Math.floor(card.w * a.y0)),
  y1: Math.min(H, card.y + Math.ceil(card.w * a.y1)),
});

/** Share of the area's pixels that pass `test`. */
const share = (img: ImageData, a: ReturnType<typeof areaPx>, test: (r: number, g: number, b: number) => boolean) => {
  let hit = 0, all = 0;
  for (let y = a.y0; y < a.y1; y++) {
    for (let x = a.x0; x < a.x1; x++) {
      const i = (y * img.width + x) * 4;
      all++;
      if (test(img.data[i], img.data[i + 1], img.data[i + 2])) hit++;
    }
  }
  return all ? hit / all : 0;
};

const readDigit = (img: ImageData, card: Rect, kind: ScanKind, allowed: number[], yellow = false) => {
  const a = areaPx(card, LAYOUT[kind].digit, img.width, img.height);
  const mw = a.x1 - a.x0, mh = a.y1 - a.y0;
  const mask = new Uint8Array(mw * mh);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const i = ((a.y0 + y) * img.width + a.x0 + x) * 4;
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
      mask[y * mw + x] = yellow
        ? // Pale yellow digit on an orange box.
          r > 200 && lum(r, g, b) > 180 ? 1 : 0
        : Math.min(r, g, b) > 165 && Math.max(r, g, b) - Math.min(r, g, b) < 50 ? 1 : 0;
    }
  }
  const glyph = glyphFromMask(mask, mw, mh);
  if (!glyph) return null;
  // A badge digit is about a tenth of the card wide-tall and upright; white
  // bits of the art behind an empty corner rarely are.
  const plausible = glyph.h! >= card.w * 0.055 && glyph.h! <= card.w * 0.15 && glyph.aspect >= 0.18 && glyph.aspect <= 0.95;
  return { ...classifyDigit(glyph, allowed), plausible };
};

/**
 * Weapon refinement from the badge digit. The box is orange (with a yellow
 * digit) when the weapon is at its highest refinement: R5 for most, but R1
 * for weapons that can't be refined, so the digit is read either way.
 */
const readRefinement = (img: ImageData, card: Rect): { rank: number; sure: boolean; maxed: boolean } => {
  const box = areaPx(card, LAYOUT.weapon.box, img.width, img.height);
  // The box is see-through orange, so on a blue card it comes out muted.
  const orange = share(img, box, (r, g, b) => r > 160 && r - b > 60 && g < r - 25) > 0.35;
  const d = readDigit(img, card, "weapon", orange ? [1, 5] : [1, 2, 3, 4], orange);
  if (!d) return { rank: orange ? 5 : 1, sure: false, maxed: orange };
  return { rank: d.digit, sure: d.sure && d.plausible, maxed: orange };
};

/** Character constellation: no badge = C0, gold box = C6, else a white digit 1–5. */
const readConstellation = (
  img: ImageData,
  card: Rect,
  por: Uint8ClampedArray,
  ref: Uint8ClampedArray | null,
): { rank: number; sure: boolean } => {
  const { width: W, data } = img;
  const box = areaPx(card, LAYOUT.character.box, W, img.height);

  const gold = share(img, box, (r, g, b) => r > 200 && g > 150 && b < 120 && r - b > 100);
  if (gold > 0.35) return { rank: 6, sure: true };

  // Dark box? The badge darkens whatever is behind it to roughly a third.
  // Compare with what the icon art (or the card background) would show there.
  let seen = 0, expected = 0, count = 0, white = 0, darkPx = 0;
  let bg = 0, bgN = 0;
  if (ref) {
    for (let y = 0; y < N * 0.6; y++) {
      for (let x = Math.floor(N * 0.3); x < N * 0.7; x++) {
        const i = (y * N + x) * 4;
        if (ref[i + 3] < 20) { bg += lum(por[i], por[i + 1], por[i + 2]); bgN++; }
      }
    }
  }
  const bgLum = bgN ? bg / bgN : 120;
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      const i = (y * W + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (Math.min(r, g, b) > 185) { white++; continue; }
      seen += lum(r, g, b);
      count++;
      if (lum(r, g, b) < 100) darkPx++;
      if (ref) {
        const rx = Math.min(N - 1, Math.floor(((x - card.x) / card.w) * N));
        const ry = Math.min(N - 1, Math.floor(((y - card.y) / card.w) * N));
        const j = (ry * N + rx) * 4;
        expected += ref[j + 3] > 200 ? lum(ref[j], ref[j + 1], ref[j + 2]) : bgLum;
      }
    }
  }
  if (!count) return { rank: 0, sure: false };
  const ratio = ref && expected > 0 ? seen / expected : seen / count / 130;
  // A badge is a digit-shaped white mark on a box much darker than the art
  // behind it. Without a proper digit there is no badge: C0.
  const d = white > 0 ? readDigit(img, card, "character", [1, 2, 3, 4, 5]) : null;
  const digit = d?.plausible ? d : null;
  if (!digit) return { rank: 0, sure: ratio > 0.6 };
  // The badge box is dark: most of what isn't the digit is below mid-grey.
  // A digit-like mark without that is white art in an empty corner.
  const darkFrac = darkPx / count;
  if (digit.sure && darkFrac >= 0.4) return { rank: digit.digit, sure: true };
  if (darkFrac >= 0.4 || ratio < 0.7) return { rank: digit.digit, sure: false };
  return { rank: 0, sure: darkFrac < 0.15 };
};

// ---------------------------------------------------------------------------
// Traveler element and sort order
// ---------------------------------------------------------------------------

/**
 * Element from the icon in the card's top-left corner, by the hue of its
 * bright pixels. Pixels that match the portrait art are left out (the
 * Traveler's blond hair would otherwise read as Geo), and so is the orange
 * 5★ background, which is darker than any icon.
 */
export const readElement = (img: ImageData, card: Rect, ref: Uint8ClampedArray): string | null => {
  const hues: number[] = [];
  let satSum = 0;
  const x1 = card.x + Math.round(card.w * 0.22), y1 = card.y + Math.round(card.w * 0.22);
  for (let y = Math.max(0, card.y); y < y1; y++) {
    for (let x = card.x; x < x1; x++) {
      const i = (y * img.width + x) * 4;
      const r = img.data[i] / 255, g = img.data[i + 1] / 255, b = img.data[i + 2] / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const sat = max ? (max - min) / max : 0;
      // Cryo's icon is pale, so the saturation bar is low.
      if (max < 0.78 || sat < 0.22) continue;
      const rx = Math.min(N - 1, Math.floor(((x - card.x) / card.w) * N));
      const ry = Math.min(N - 1, Math.floor(((y - card.y) / card.w) * N));
      const j = (ry * N + rx) * 4;
      if (ref[j + 3] > 200) {
        const diff = Math.abs(img.data[i] - ref[j]) + Math.abs(img.data[i + 1] - ref[j + 1]) + Math.abs(img.data[i + 2] - ref[j + 2]);
        if (diff < 90) continue;
      }
      const d = max - min;
      let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
      hues.push(h);
      satSum += sat;
    }
  }
  if (hues.length < 15) return null;
  hues.sort((a, b) => a - b);
  const h = hues[hues.length >> 1];
  const sat = satSum / hues.length;
  if (h < 30 || h >= 335) return "Pyro";
  if (h < 60) return "Geo";
  if (h < 140) return "Dendro";
  // Measured: Anemo hue ~150–155, Cryo ~177–190 (both pale), Hydro ~187–193
  // but far more saturated.
  if (h < 220) return sat >= 0.6 ? "Hydro" : h < 166 ? "Anemo" : "Cryo";
  if (h >= 250 && h < 305) return "Electro";
  return null;
};

/**
 * Whether the sort menu under the list shows a two-line label, which in the
 * English client is "Constellation Unlock Level" (the sort that shows badges).
 */
export const sortLabelHasTwoLines = (img: ImageData, strips: Strip[]): boolean => {
  if (!strips.length) return false;
  const cardW = strips[0].w;
  const left = Math.min(...strips.map((s) => s.x));
  const y0 = Math.max(...strips.map((s) => s.top)) + Math.round(cardW * 0.15);
  // The menu is a wide label-coloured pill below the last row of cards.
  for (let y = y0; y < img.height; y++) {
    let run = 0, best = 0, bestEnd = 0;
    for (let x = 0; x < Math.min(img.width, left + cardW * 4); x++) {
      if (isLabel(img.data, (y * img.width + x) * 4)) {
        if (++run > best) { best = run; bestEnd = x; }
      } else run = 0;
    }
    if (best < cardW * 1.3) continue;
    // Found the pill; count text lines (rows with dark pixels) inside it.
    const px0 = bestEnd - best + Math.round(best * 0.08), px1 = bestEnd - Math.round(best * 0.25);
    let lines = 0, inLine = false, gapRows = 0;
    for (let yy = y; yy < Math.min(img.height, y + cardW * 0.6); yy++) {
      let dark = 0;
      for (let x = px0; x < px1; x++) {
        const i = (yy * img.width + x) * 4;
        if (!isLabel(img.data, i) && lum(img.data[i], img.data[i + 1], img.data[i + 2]) < 120) dark++;
      }
      if (dark > (px1 - px0) * 0.9) break; // below the pill
      if (dark >= 2) {
        if (!inLine) lines++;
        inLine = true;
        gapRows = 0;
      } else if (++gapRows >= 2) inLine = false;
    }
    return lines >= 2;
  }
  return false;
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

let nextId = 0;

export type ScreenshotScan = { kind: ScanKind; cards: ScanCard[] };

/** Scans one screenshot: works out which screen it is and reads every card. */
export const scanScreenshot = async (
  file: File,
  getRefs: (kind: ScanKind) => Promise<Ref[]>,
): Promise<ScreenshotScan> => {
  const bitmap = await createImageBitmap(file);
  const { c, ctx } = makeCanvas(bitmap.width, bitmap.height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const img = ctx.getImageData(0, 0, c.width, c.height);
  let strips = findStrips(img);
  const kind = detectKind(strips, c.width);
  // On the character screen everything right of the list is the 3D model.
  if (kind === "character") strips = strips.filter((s) => s.x < c.width * 0.42);
  if (!strips.length) return { kind, cards: [] };
  const refs = await getRefs(kind);
  const { iconTop } = LAYOUT[kind];
  const thumbCanvas = makeCanvas(72, 72);

  const rank = (pixels: Uint8ClampedArray, pool: Ref[]) => {
    const best = new Map<string, { score: number; px: Uint8ClampedArray }>();
    for (const ref of pool) {
      const s = compare(pixels, ref.px, kind);
      if (s < (best.get(ref.name)?.score ?? Infinity)) best.set(ref.name, { score: s, px: ref.px });
    }
    return [...best].map(([name, v]) => ({ name, ...v })).sort((a, b) => a.score - b.score);
  };

  const scanCard = (strip: Strip): ScanCard | null => {
    const w = strip.w;
    const top = kind === "weapon" ? strip.edgeTop : strip.top;
    const base: Rect = { x: strip.x, y: Math.round(top - w + iconTop * w), w };
    let card = base;
    let por = downscale(c, card.x, card.y, w, w);
    if (kind === "weapon") {
      const fits = matchWeapon(c, img, base, refs);
      return fits ? finish(card, fits, por) : null;
    }
    let ranked = rank(por, refs);
    // The strip edge can be a few pixels off; nudge the square to where the
    // leading candidates fit best.
    const names = new Set(ranked.slice(0, 5).map((k) => k.name));
    const pool = refs.filter((r) => names.has(r.name));
    const step = Math.max(1, Math.round(w / 75));
    let bestFit = { score: ranked[0]?.score ?? 999, dx: 0, dy: 0 };
    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        if (!dx && !dy) continue;
        const x = base.x + dx * step, y = base.y + dy * step;
        if (x < 0 || y < 0 || x + w > c.width || y + w > c.height) continue;
        const s = rank(downscale(c, x, y, w, w), pool)[0]?.score ?? 999;
        if (s < bestFit.score) bestFit = { score: s, dx, dy };
      }
    }
    if (bestFit.dx || bestFit.dy) {
      card = { ...base, x: base.x + bestFit.dx * step, y: base.y + bestFit.dy * step };
      por = downscale(c, card.x, card.y, w, w);
      ranked = rank(por, refs);
    }
    return finish(card, ranked, por);
  };

  const finish = (card: Rect, ranked: Fit[], por: Uint8ClampedArray): ScanCard => {
    const w = card.w;
    const top = ranked[0];
    const recognised = !!top && top.score <= MAX_SCORE;
    const badge =
      kind === "weapon" ? readRefinement(img, card) : readConstellation(img, card, por, recognised ? top.px : null);
    // The Traveler's constellations are per element; the card shows the
    // current element's icon in its top-left corner.
    let name = recognised ? top.name : null;
    let elementSure = true;
    if (name === TRAVELER) {
      const el = readElement(img, card, top.px);
      name = `Traveler (${el ?? "Anemo"})`;
      elementSure = !!el;
    }
    thumbCanvas.ctx.clearRect(0, 0, 72, 72);
    thumbCanvas.ctx.drawImage(c, card.x, Math.max(0, card.y), w, w, 0, 0, 72, 72);
    return {
      id: `scan-${nextId++}`,
      kind,
      source: file.name,
      thumb: thumbCanvas.c.toDataURL("image/jpeg", 0.8),
      name,
      score: elementSure ? (top?.score ?? 999) : Math.max(SURE_SCORE + 1, top?.score ?? 999),
      alternatives: ranked.slice(0, 5).map(({ name, score }) => ({ name, score })),
      rank: badge.rank,
      rankSure: badge.sure,
      maxed: "maxed" in badge ? (badge.maxed as boolean) : undefined,
    };
  };

  const cards: ScanCard[] = [];
  for (const strip of strips) {
    const card = scanCard(strip);
    if (card) cards.push(card);
    // Weapon matching is heavier; let the page breathe between cards.
    if (kind === "weapon") await new Promise((r) => setTimeout(r, 0));
  }
  if (kind === "character") {
    // The game only draws constellation badges when the list is sorted by
    // "Constellation Unlock Level". If any badge is on screen, or the sort
    // menu shows that two-line label, an empty corner really means C0.
    const badges = cards.some((k) => k.rank > 0) || sortLabelHasTwoLines(img, strips);
    for (const k of cards) {
      if (badges && k.rank === 0 && k.name) k.rankSure = true;
      if (!badges && cards.length >= 4) {
        k.badgesHidden = true;
        k.rankSure = false;
      }
    }
  }
  return { kind, cards };
};

/** Character screenshots (by file name) with several cards but no constellation badge on any. */
export const badgelessSources = (cards: ScanCard[]): string[] => [
  ...new Set(cards.filter((c) => c.kind === "character" && c.badgesHidden).map((c) => c.source)),
];

/**
 * Merges cards from several screenshots: one entry per character or weapon.
 * Unrecognised cards are kept individually.
 *  - Characters keep the best-matching sighting. The game only draws
 *    constellation badges when the list is sorted by "Constellation Unlock
 *    Level", so a screenshot with several cards and no badge at all was
 *    probably taken in another sort: its zeros mean "unknown", not C0.
 *  - Weapons can be owned several times; the entry keeps the highest
 *    refinement (screenshots overlap, so copies can't be counted reliably).
 */
export const mergeScans = (input: ScanCard[]): ScanCard[] => {
  const cards = input;
  const byName = new Map<string, ScanCard>();
  const unknown: ScanCard[] = [];
  for (const card of cards) {
    if (!card.name) {
      unknown.push(card);
      continue;
    }
    const key = `${card.kind}:${card.name}`;
    const prev = byName.get(key);
    if (!prev) {
      byName.set(key, { ...card, copies: 1 });
      continue;
    }
    const keep = card.score < prev.score ? card : prev;
    if (card.kind === "weapon") {
      const high = card.rank > prev.rank || (card.rank === prev.rank && card.rankSure) ? card : prev;
      byName.set(key, {
        ...keep,
        rank: high.rank,
        rankSure: high.rankSure,
        maxed: high.maxed,
        copies: (prev.copies ?? 1) + 1,
      });
      continue;
    }
    // Constellation: a sighting from a screenshot that shows badges wins.
    const cPrev = !prev.badgesHidden, cCard = !card.badgesHidden;
    const src = cPrev !== cCard ? (cCard ? card : prev) : card.rankSure && !prev.rankSure ? card : prev;
    const other = src === card ? prev : card;
    const conflict = !other.badgesHidden && !src.badgesHidden && other.rank !== src.rank;
    byName.set(key, {
      ...keep,
      rank: src.rank,
      badgesHidden: src.badgesHidden,
      rankSure: src.rankSure && !conflict,
    });
  }
  for (const entry of byName.values()) {
    if (entry.kind === "weapon") Object.assign(entry, spareCopies(cards, entry));
  }
  const known = [...byName.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.name!.localeCompare(b.name!),
  );
  return [...unknown, ...known];
};

/**
 * Spare copies of a weapon and what refining with them would reach. The same
 * copy can show up in two overlapping screenshots, so copies are only
 * trusted as separate when they appear together in one screenshot: for each
 * refinement, the count is the most seen in any single screenshot. That can
 * miss a spare split across screenshots, but never invents one. Feeding a
 * refined copy adds its own refinement (an R2 copy adds 2 ranks).
 */
const spareCopies = (cards: ScanCard[], entry: ScanCard): Pick<ScanCard, "copies" | "spares" | "refineTo"> => {
  const perSource = new Map<string, Map<number, number>>();
  for (const c of cards) {
    if (c.kind !== "weapon" || c.name !== entry.name) continue;
    const counts = perSource.get(c.source) ?? new Map<number, number>();
    counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
    perSource.set(c.source, counts);
  }
  const counts = new Map<number, number>();
  for (const src of perSource.values()) for (const [r, n] of src) counts.set(r, Math.max(counts.get(r) ?? 0, n));
  const all = [...counts].flatMap(([r, n]) => Array<number>(n).fill(r)).sort((a, b) => b - a);
  const spares = all.slice(1);
  const top = all[0] ?? entry.rank;
  const refineTo = entry.maxed || top >= 5 || !spares.length ? undefined : Math.min(5, top + spares.reduce((a, b) => a + b, 0));
  return { copies: all.length, spares, refineTo };
};

/** GOOD key: the name in PascalCase without spaces or punctuation. */
export const goodKey = (name: string): string =>
  name
    .replace(/['’]/g, "")
    .replace(/[^A-Za-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("");

/** Builds a GOOD document. Levels, ascension and talents aren't read from screenshots. */
export const buildGood = (
  characters: { name: string; constellation: number }[],
  weapons: { name: string; refinement: number }[],
) => ({
  format: "GOOD",
  version: 2,
  source: "Genshin Team Builder screenshot scan",
  characters: characters.map((e) => ({
    key: e.name === TRAVELER ? "Traveler" : goodKey(e.name),
    level: 1,
    constellation: e.constellation,
    ascension: 0,
    talent: { auto: 1, skill: 1, burst: 1 },
  })),
  weapons: weapons.map((e) => ({
    key: goodKey(e.name),
    level: 1,
    ascension: 0,
    refinement: e.refinement,
    location: "",
    lock: false,
  })),
});

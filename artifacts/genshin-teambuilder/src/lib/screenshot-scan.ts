// Reads owned characters and constellations from screenshots of the game's
// character screen (Characters → Attributes, with the portrait list on the
// left). Everything runs in the browser:
//   1. Find the cards by their light "Lv. NN" label strips.
//   2. Identify each portrait by comparing it with every character's icon
//      art. The card shows that art unscaled over a rarity background, so
//      only the icon's opaque pixels are compared.
//   3. Read the constellation badge in the portrait's bottom-left corner:
//      none = C0, gold box = C6, dark box with a white digit = C1–C5.

import { getCharacterNames, getCharacterData } from "./genshin";

const ENKA_UI = "https://enka.network/ui";
const N = 32; // portrait/icon comparison size
export const TRAVELER = "Traveler";

/** Mean per-pixel RGB difference (sum of 3 channels) at or below which a match is trusted. */
export const SURE_SCORE = 45;
/** Above this, the card is treated as unrecognised. */
export const MAX_SCORE = 75;

type Ref = { name: string; px: Uint8ClampedArray };

export type ScanCard = {
  id: string;
  source: string;
  thumb: string;
  /** Best guess: an app character name or "Traveler"; null if unrecognised. */
  name: string | null;
  score: number;
  alternatives: { name: string; score: number }[];
  constellation: number;
  constellationSure: boolean;
  /** Set by mergeScans when the screenshot showed no constellation badges at all. */
  badgesHidden?: boolean;
};

// ---------------------------------------------------------------------------
// Reference icons
// ---------------------------------------------------------------------------

let refsPromise: Promise<Ref[]> | null = null;

const iconList = (): { name: string; file: string }[] => {
  const out: { name: string; file: string }[] = [
    { name: TRAVELER, file: "UI_AvatarIcon_PlayerBoy" },
    { name: TRAVELER, file: "UI_AvatarIcon_PlayerGirl" },
  ];
  for (const name of getCharacterNames()) {
    if (name.startsWith("Traveler (")) continue;
    const images = (getCharacterData(name) as { images?: Record<string, unknown> } | null)?.images;
    const file = images?.filename_icon;
    if (typeof file === "string" && file) out.push({ name, file });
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

// Downscale in halving steps so every source pixel contributes (closer to a
// box filter than a single high-ratio drawImage, which can skip pixels).
const downscale = (
  src: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
): Uint8ClampedArray => {
  let w = sw;
  let h = sh;
  let { c, ctx } = makeCanvas(w, h);
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  while (w / 2 >= N && h / 2 >= N) {
    const next = makeCanvas(Math.round(w / 2), Math.round(h / 2));
    next.ctx.drawImage(c, 0, 0, w, h, 0, 0, next.c.width, next.c.height);
    ({ c, ctx } = next);
    w = c.width;
    h = c.height;
  }
  const out = makeCanvas(N, N);
  out.ctx.drawImage(c, 0, 0, w, h, 0, 0, N, N);
  return out.ctx.getImageData(0, 0, N, N).data;
};

export const loadReferences = (onProgress?: (done: number, total: number) => void): Promise<Ref[]> => {
  if (refsPromise) return refsPromise;
  refsPromise = (async () => {
    const list = iconList();
    const refs: Ref[] = [];
    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const item = list[next++];
        try {
          const img = await loadImage(`${ENKA_UI}/${item.file}.png`);
          refs.push({ name: item.name, px: downscale(img, 0, 0, img.naturalWidth, img.naturalHeight) });
        } catch {
          // A missing icon only means that character can't be recognised.
        }
        onProgress?.(++done, list.length);
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    if (refs.length < list.length / 2) {
      refsPromise = null;
      throw new Error("Couldn't download the character icons. Check your connection and try again.");
    }
    return refs;
  })();
  return refsPromise;
};

// ---------------------------------------------------------------------------
// Card detection
// ---------------------------------------------------------------------------

type Rect = { x: number; y: number; w: number };

// The label strips are one flat warm grey, rgb(233, 229, 220). White hair and
// clothing in the art is brighter or cooler, so a tight match keeps it out.
const isLabel = (d: Uint8ClampedArray, i: number) =>
  Math.abs(d[i] - 233) <= 12 && Math.abs(d[i + 1] - 229) <= 12 && Math.abs(d[i + 2] - 220) <= 14 && d[i] >= d[i + 2] + 4;

/** Finds card portraits: squares sitting on top of the "Lv. NN" label strips. */
export const findCards = (img: ImageData): Rect[] => {
  const { width: W, height: H, data } = img;
  const xMax = Math.floor(W * 0.5);
  const minStrip = H * 0.09;
  const maxStrip = H * 0.2;

  // Rows that contain a lot of label colour form horizontal bands.
  const rowHits = new Array<number>(H).fill(0);
  for (let y = 0; y < H; y++) {
    let c = 0;
    for (let x = 0; x < xMax; x += 2) if (isLabel(data, (y * W + x) * 4)) c++;
    rowHits[y] = c;
  }
  const bands: [number, number][] = [];
  let start = -1;
  const rowMin = (minStrip / 2) * 0.6;
  for (let y = 0; y <= H; y++) {
    const hit = y < H && rowHits[y] >= rowMin;
    if (hit && start < 0) start = y;
    if (!hit && start >= 0) {
      if (y - start >= Math.max(4, H * 0.008)) bands.push([start, y]);
      start = -1;
    }
  }

  const found: Rect[] = [];
  for (const [b0, b1] of bands) {
    // Columns that are label-coloured in a good share of the band's rows.
    // The "Lv. 90" letters leave gaps of a few pixels; cards are about twice
    // that far apart, so short gaps are bridged.
    const runs: [number, number][] = [];
    let s = -1;
    let gap = 0;
    for (let x = 0; x <= xMax; x++) {
      let c = 0;
      if (x < xMax) for (let y = b0; y < b1; y++) if (isLabel(data, (y * W + x) * 4)) c++;
      const on = x < xMax && c >= (b1 - b0) * 0.35;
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
      // The strip's top edge rises toward its right end (the portrait has a
      // curved corner), so measure it over the strip's left part.
      const lx0 = x0 + Math.round(w * 0.1), lx1 = x0 + Math.round(w * 0.35);
      let stripTop = b0;
      for (let y = b0; y < b1; y++) {
        let c = 0;
        for (let x = lx0; x < lx1; x++) if (isLabel(data, (y * W + x) * 4)) c++;
        if (c >= (lx1 - lx0) * 0.6) {
          stripTop = y;
          break;
        }
      }
      if (stripTop - w >= 0) found.push({ x: x0, y: stripTop - w, w });
    }
  }
  if (!found.length) return [];
  // Keep the cards whose width agrees with the majority (drops buttons).
  const widths = found.map((r) => r.w).sort((a, b) => a - b);
  const median = widths[Math.floor(widths.length / 2)];
  return found.filter((r) => Math.abs(r.w - median) <= median * 0.08);
};

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

const X0 = Math.floor(N * 0.22), X1 = Math.floor(N * 0.78);
const Y0 = Math.floor(N * 0.04), Y1 = Math.floor(N * 0.96);

const compare = (por: Uint8ClampedArray, ref: Uint8ClampedArray): number => {
  let d = 0;
  let n = 0;
  for (let y = Y0; y < Y1; y++) {
    for (let x = X0; x < X1; x++) {
      const i = (y * N + x) * 4;
      if (ref[i + 3] <= 230) continue;
      d += Math.abs(por[i] - ref[i]) + Math.abs(por[i + 1] - ref[i + 1]) + Math.abs(por[i + 2] - ref[i + 2]);
      n++;
    }
  }
  return n > 60 ? d / n : 999;
};

const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

// ---------------------------------------------------------------------------
// Constellation badge
// ---------------------------------------------------------------------------

// Badge box, as fractions of the portrait square.
const BOX = { x0: 0.045, x1: 0.135, y0: 0.8, y1: 0.92 };
// Slightly larger area for the digit itself, which reaches the box edges.
const DIGIT = { x0: 0.035, x1: 0.145, y0: 0.795, y1: 0.95 };

type Glyph = { grid: Uint8Array; aspect: number };
const GW = 12, GH = 16;

export const glyphFromMask = (mask: Uint8Array, mw: number, mh: number): Glyph | null => {
  // Largest 4-connected component, plus anything inside its bounding box.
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
  // Scale to GH rows high, keep the aspect ratio, centre horizontally.
  const scale = GH / bh;
  const gw = Math.min(GW, Math.max(1, Math.round(bw * scale)));
  const off = Math.floor((GW - gw) / 2);
  const grid = new Uint8Array(GW * GH);
  for (let gy = 0; gy < GH; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const sx0 = bx0 + Math.floor((gx / gw) * bw), sx1 = bx0 + Math.max(Math.floor(((gx + 1) / gw) * bw), Math.floor((gx / gw) * bw) + 1);
      const sy0 = by0 + Math.floor((gy / GH) * bh), sy1 = by0 + Math.max(Math.floor(((gy + 1) / GH) * bh), Math.floor((gy / GH) * bh) + 1);
      let on = 0, all = 0;
      for (let y = sy0; y < sy1; y++) for (let x = sx0; x < sx1; x++) { all++; on += mask[y * mw + x]; }
      grid[gy * GW + gx + off] = on * 2 >= all ? 1 : 0;
    }
  }
  return { grid, aspect: bw / bh };
};

let digitTemplates: { digit: number; glyph: Glyph }[] | null = null;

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
];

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

export const classifyDigit = (g: Glyph): { digit: number; sure: boolean } => {
  const scores = new Map<number, number>();
  for (const t of getDigitTemplates()) {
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

export const readConstellation = (
  img: ImageData,
  card: Rect,
  por: Uint8ClampedArray,
  ref: Uint8ClampedArray | null,
): { constellation: number; sure: boolean } => {
  const { width: W, data } = img;
  const px0 = card.x + Math.floor(card.w * BOX.x0), px1 = card.x + Math.ceil(card.w * BOX.x1);
  const py0 = card.y + Math.floor(card.w * BOX.y0), py1 = card.y + Math.ceil(card.w * BOX.y1);

  // Gold box: C6.
  let gold = 0, total = 0;
  for (let y = py0; y < py1; y++) {
    for (let x = px0; x < px1; x++) {
      const i = (y * W + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      total++;
      if (r > 200 && g > 150 && b < 120 && r - b > 100) gold++;
    }
  }
  if (gold / total > 0.35) return { constellation: 6, sure: true };

  // Dark box? The badge darkens whatever is behind it to roughly a third.
  // Compare with what the icon art (or the card background) would show there.
  let seen = 0, expected = 0, count = 0, white = 0;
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
  for (let y = py0; y < py1; y++) {
    for (let x = px0; x < px1; x++) {
      const i = (y * W + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (Math.min(r, g, b) > 185) { white++; continue; }
      seen += lum(r, g, b);
      count++;
      if (ref) {
        const rx = Math.min(N - 1, Math.floor(((x - card.x) / card.w) * N));
        const ry = Math.min(N - 1, Math.floor(((y - card.y) / card.w) * N));
        const j = (ry * N + rx) * 4;
        expected += ref[j + 3] > 200 ? lum(ref[j], ref[j + 1], ref[j + 2]) : bgLum;
      }
    }
  }
  if (!count) return { constellation: 0, sure: false };
  const meanSeen = seen / count;
  const ratio = ref && expected > 0 ? seen / expected : meanSeen / 130;
  // A badge shows a white digit on a box much darker than the art behind it.
  const whiteFrac = white / (white + count);
  const hasBadge = whiteFrac > 0.06 && ratio < 0.8;
  if (!hasBadge) return { constellation: 0, sure: whiteFrac < 0.02 || ratio > 0.9 };

  // White digit inside the box.
  const dx0 = card.x + Math.floor(card.w * DIGIT.x0), dx1 = card.x + Math.ceil(card.w * DIGIT.x1);
  const dy0 = card.y + Math.floor(card.w * DIGIT.y0), dy1 = card.y + Math.ceil(card.w * DIGIT.y1);
  const mw = dx1 - dx0, mh = dy1 - dy0;
  const mask = new Uint8Array(mw * mh);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const i = ((dy0 + y) * W + dx0 + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      mask[y * mw + x] = Math.min(r, g, b) > 170 && Math.max(r, g, b) - Math.min(r, g, b) < 50 ? 1 : 0;
    }
  }
  const glyph = glyphFromMask(mask, mw, mh);
  if (!glyph) return { constellation: 1, sure: false };
  const { digit, sure } = classifyDigit(glyph);
  return { constellation: digit, sure: sure && ratio < 0.8 };
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

let nextId = 0;

/** Scans one screenshot and returns every card found on it. */
export const scanScreenshot = async (file: File, refs: Ref[]): Promise<ScanCard[]> => {
  const bitmap = await createImageBitmap(file);
  const { c, ctx } = makeCanvas(bitmap.width, bitmap.height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const cards = findCards(img);
  const thumbCanvas = makeCanvas(72, 72);

  return cards.map((found) => {
    let card = found;
    let por = downscale(c, card.x, card.y, card.w, card.w);
    const rank = (pixels: Uint8ClampedArray, pool: Ref[]) => {
      const best = new Map<string, { score: number; px: Uint8ClampedArray }>();
      for (const ref of pool) {
        const s = compare(pixels, ref.px);
        if (s < (best.get(ref.name)?.score ?? Infinity)) best.set(ref.name, { score: s, px: ref.px });
      }
      return [...best].map(([name, v]) => ({ name, ...v })).sort((a, b) => a.score - b.score);
    };
    let ranked = rank(por, refs);
    // The strip edge can be a few pixels off; nudge the square to where the
    // leading candidates fit best.
    const pool = refs.filter((r) => ranked.slice(0, 5).some((k) => k.name === r.name));
    const step = Math.max(1, Math.round(card.w / 75));
    let bestFit = { score: ranked[0]?.score ?? 999, dx: 0, dy: 0 };
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        if (!dx && !dy) continue;
        const x = found.x + dx * step, y = found.y + dy * step;
        if (x < 0 || y < 0 || x + found.w > c.width || y + found.w > c.height) continue;
        const s = rank(downscale(c, x, y, found.w, found.w), pool)[0]?.score ?? 999;
        if (s < bestFit.score) bestFit = { score: s, dx, dy };
      }
    }
    if (bestFit.dx || bestFit.dy) {
      card = { ...found, x: found.x + bestFit.dx * step, y: found.y + bestFit.dy * step };
      por = downscale(c, card.x, card.y, card.w, card.w);
      ranked = rank(por, refs);
    }
    const refByName = new Map(ranked.map((r) => [r.name, r.px]));
    const top = ranked[0];
    const recognised = top && top.score <= MAX_SCORE;
    const { constellation, sure } = readConstellation(img, card, por, recognised ? refByName.get(top.name)! : null);
    thumbCanvas.ctx.clearRect(0, 0, 72, 72);
    thumbCanvas.ctx.drawImage(c, card.x, card.y, card.w, card.w, 0, 0, 72, 72);
    return {
      id: `scan-${nextId++}`,
      source: file.name,
      thumb: thumbCanvas.c.toDataURL("image/jpeg", 0.8),
      name: recognised ? top.name : null,
      score: top?.score ?? 999,
      alternatives: ranked.slice(0, 5).map(({ name, score }) => ({ name, score })),
      constellation,
      constellationSure: sure,
    };
  });
};

/**
 * Merges cards from several screenshots: one entry per character, keeping
 * the best-matching sighting. Unrecognised cards are kept individually.
 */
export const mergeScans = (input: ScanCard[]): ScanCard[] => {
  // The game only draws constellation badges when the list is sorted by
  // "Constellation Unlock Level". A screenshot with several cards and not a
  // single badge was probably taken in another sort, so its zeros mean
  // "unknown" rather than C0.
  const hidden = new Set(badgelessSources(input));
  const cards = input.map((c) =>
    hidden.has(c.source) ? { ...c, constellationSure: false, badgesHidden: true } : c,
  );
  const byName = new Map<string, ScanCard>();
  const unknown: ScanCard[] = [];
  for (const card of cards) {
    if (!card.name) {
      unknown.push(card);
      continue;
    }
    const prev = byName.get(card.name);
    if (!prev) {
      byName.set(card.name, card);
      continue;
    }
    // Constellation: a sighting from a screenshot that shows badges wins.
    const cPrev = !prev.badgesHidden, cCard = !card.badgesHidden;
    const constSource = cPrev !== cCard ? (cCard ? card : prev) : card.constellationSure && !prev.constellationSure ? card : prev;
    const constOther = constSource === card ? prev : card;
    const conflict =
      !constOther.badgesHidden && !constSource.badgesHidden && constOther.constellation !== constSource.constellation;
    const keep = card.score < prev.score ? card : prev;
    byName.set(card.name, {
      ...keep,
      constellation: constSource.constellation,
      badgesHidden: constSource.badgesHidden,
      constellationSure: constSource.constellationSure && !conflict,
    });
  }
  return [...unknown, ...[...byName.values()].sort((a, b) => a.name!.localeCompare(b.name!))];
};

/** Screenshots (by file name) that have several cards but no constellation badge on any. */
export const badgelessSources = (cards: ScanCard[]): string[] => {
  const stats = new Map<string, { cards: number; badges: number }>();
  for (const c of cards) {
    const s = stats.get(c.source) ?? { cards: 0, badges: 0 };
    s.cards++;
    if (c.constellation > 0) s.badges++;
    stats.set(c.source, s);
  }
  return [...stats].filter(([, s]) => s.cards >= 4 && s.badges === 0).map(([src]) => src);
};

/** GOOD character key: the name in PascalCase without spaces or punctuation. */
export const goodCharacterKey = (name: string): string =>
  name
    .replace(/[^A-Za-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("");

/** Builds a GOOD document. Levels and talents aren't read from screenshots. */
export const buildGood = (entries: { name: string; constellation: number }[]) => ({
  format: "GOOD",
  version: 2,
  source: "Genshin Team Builder screenshot scan",
  characters: entries.map((e) => ({
    key: e.name === TRAVELER ? "Traveler" : goodCharacterKey(e.name),
    level: 1,
    constellation: e.constellation,
    ascension: 0,
    talent: { auto: 1, skill: 1, burst: 1 },
  })),
});

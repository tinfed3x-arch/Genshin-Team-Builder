import { ARTIFACT_NAMES, MAIN_STATS, getAllWeaponNames, getCharacterNames } from "./genshin";
import {
  type LevelableTalentKey,
  type SlotState,
  type TeamState,
  decodeTeam,
  defaultSlot,
  encodeTeam,
  isSlotEmpty,
} from "./teamState";

// --- Short share links (#t=...) ---
//
// Each character, weapon and artifact set is written as a 20-bit hash of its
// name instead of the name itself, and every other field is packed into a few
// bits, so a full team fits in ~60 characters instead of ~550.
//
// Hashing the name (rather than using its position in a list) keeps old links
// valid when new characters or weapons are added. If two names ever share a
// hash, or a name can't be found again, encodeShareHash falls back to the long
// #team= format, which decodeShareHash still reads.

const VERSION = 0;
const ID_BITS = 20;
const ELEMENTS = ["Anemo", "Geo", "Electro", "Dendro", "Hydro", "Pyro", "Cryo"];
const TALENTS: LevelableTalentKey[] = ["combat1", "combat2", "combat3"];

/** FNV-1a over the UTF-8 bytes, folded to 20 bits. */
export const nameId = (name: string): number => {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(name)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h ^ (h >>> ID_BITS)) & ((1 << ID_BITS) - 1);
};

type Lookup = Map<number, string[]>;
const lookup = (names: string[]): Lookup => {
  const m: Lookup = new Map();
  for (const n of names) {
    const id = nameId(n);
    m.set(id, [...(m.get(id) ?? []), n]);
  }
  return m;
};
const lookups = () => ({
  character: lookup(getCharacterNames()),
  weapon: lookup(getAllWeaponNames()),
  artifact: lookup(ARTIFACT_NAMES),
});

/** Names in a list that share an ID with another name (should be empty). */
export const idCollisions = (): string[][] =>
  Object.values(lookups()).flatMap((m) => [...m.values()].filter((names) => names.length > 1));

class BitWriter {
  bits: number[] = [];
  write(value: number, width: number) {
    for (let i = width - 1; i >= 0; i--) this.bits.push((value >>> i) & 1);
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8));
    this.bits.forEach((b, i) => {
      if (b) out[i >> 3] |= 0x80 >> (i & 7);
    });
    // Trailing zero bytes read back as zeros anyway (empty slots cost nothing).
    let end = out.length;
    while (end > 0 && out[end - 1] === 0) end--;
    return out.slice(0, end);
  }
}

class BitReader {
  private pos = 0;
  constructor(private data: Uint8Array) {}
  read(width: number): number {
    let v = 0;
    for (let i = 0; i < width; i++, this.pos++) {
      const byte = this.data[this.pos >> 3] ?? 0;
      v = (v << 1) | ((byte >> (7 - (this.pos & 7))) & 1);
    }
    return v >>> 0;
  }
}

const toB64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64Url = (s: string): Uint8Array => {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

/** 0 = none, otherwise 1 + index in the list. */
const indexOf = (list: readonly string[], v: string | null) => (v ? list.indexOf(v) + 1 : 0);

const encodeCompact = (team: TeamState): string | null => {
  const maps = lookups();
  const w = new BitWriter();
  w.write(VERSION, 2);
  // A name we can't find again exactly would be lost: use the long format instead.
  const name = (map: Lookup, v: string | null) => {
    if (!v) return w.write(0, 1);
    const id = nameId(v);
    const hits = map.get(id);
    if (!hits || hits.length !== 1 || hits[0] !== v) throw new Error("unencodable");
    w.write(1, 1);
    w.write(id, ID_BITS);
  };
  const stat = (list: readonly string[], v: string, width: number) => {
    if (v && !list.includes(v)) throw new Error("unencodable");
    w.write(indexOf(list, v), width);
  };
  try {
    for (const s of team) {
      if (isSlotEmpty(s) && s.leveledTalents.length === 0 && !s.element) {
        w.write(0, 1);
        continue;
      }
      w.write(1, 1);
      name(maps.character, s.characterName);
      w.write(s.constellation, 3);
      name(maps.weapon, s.weaponName);
      w.write(s.weaponRefinement - 1, 3);
      w.write(s.artifactMode === "2pc" ? 1 : 0, 1);
      name(maps.artifact, s.artifactSet1);
      if (s.artifactMode === "2pc") name(maps.artifact, s.artifactSet2);
      stat(MAIN_STATS.Sands, s.sandsMain, 3);
      stat(MAIN_STATS.Goblet, s.gobletMain, 4);
      stat(MAIN_STATS.Circlet, s.circletMain, 3);
      w.write(TALENTS.reduce((m, k, i) => (s.leveledTalents.includes(k) ? m | (1 << i) : m), 0), 3);
      if (s.element && !ELEMENTS.includes(s.element)) throw new Error("unencodable");
      w.write(indexOf(ELEMENTS, s.element), 3);
    }
  } catch {
    return null;
  }
  return toB64Url(w.bytes());
};

const decodeCompact = (code: string): TeamState | null => {
  try {
    const r = new BitReader(fromB64Url(code));
    if (r.read(2) !== VERSION) return null;
    const maps = lookups();
    const name = (map: Lookup) => (r.read(1) ? (map.get(r.read(ID_BITS))?.[0] ?? null) : null);
    const pick = (list: readonly string[], width: number) => list[r.read(width) - 1] ?? "";
    const slots: SlotState[] = [];
    for (let i = 0; i < 4; i++) {
      if (!r.read(1)) {
        slots.push(defaultSlot());
        continue;
      }
      const characterName = name(maps.character);
      const constellation = Math.min(r.read(3), 6);
      const weaponName = name(maps.weapon);
      const weaponRefinement = Math.min(r.read(3) + 1, 5);
      const artifactMode = r.read(1) ? "2pc" : "4pc";
      const artifactSet1 = name(maps.artifact);
      const artifactSet2 = artifactMode === "2pc" ? name(maps.artifact) : null;
      const sandsMain = pick(MAIN_STATS.Sands, 3);
      const gobletMain = pick(MAIN_STATS.Goblet, 4);
      const circletMain = pick(MAIN_STATS.Circlet, 3);
      const mask = r.read(3);
      const element = ELEMENTS[r.read(3) - 1] ?? null;
      slots.push({
        characterName,
        constellation,
        weaponName,
        weaponRefinement,
        artifactMode,
        artifactSet1,
        artifactSet2,
        sandsMain,
        gobletMain,
        circletMain,
        leveledTalents: TALENTS.filter((_, b) => mask & (1 << b)),
        element,
      });
    }
    return slots as TeamState;
  } catch {
    return null;
  }
};

/** The part after "#" in a share link: "t=…" (short) or "team=…" (long fallback). */
export const encodeShareHash = (team: TeamState): string => {
  const short = encodeCompact(team);
  return short !== null ? `t=${short}` : `team=${encodeTeam(team)}`;
};

/** Reads a location.hash from either share-link format. */
export const decodeShareHash = (hash: string): TeamState | null => {
  const short = hash.match(/^#t=([A-Za-z0-9_-]*)$/);
  if (short) return decodeCompact(short[1]);
  const long = hash.match(/^#team=(.+)$/);
  return long ? decodeTeam(long[1]) : null;
};

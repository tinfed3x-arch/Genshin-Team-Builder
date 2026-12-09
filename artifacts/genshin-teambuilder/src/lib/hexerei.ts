// Witch's Eve Rite / Hexerei passives. genshin-db doesn't expose these, so
// they come from Genshin Optimizer's `lockedPassive` text, extracted by
// scripts/sync-go-data.mjs into src/data/go-data.json.
import goData from "../data/go-data.json";

export type HexereiData = {
  name: string;
  description: string;
};

export const HEXEREI_DATA: Record<string, HexereiData> = goData.witch.hexerei;

export const HEXEREI_CHARACTERS = new Set(Object.keys(HEXEREI_DATA));

export const isHexerei = (name: string | null): boolean =>
  name != null && HEXEREI_CHARACTERS.has(name);

export const getHexereiData = (name: string | null): HexereiData | null => {
  if (!name) return null;
  return HEXEREI_DATA[name] ?? null;
};

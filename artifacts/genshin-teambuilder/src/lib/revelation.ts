// Witch's Revelation passives. genshin-db doesn't expose these, so they come
// from Genshin Optimizer's `lockedPassive` text, extracted by
// scripts/sync-go-data.mjs into src/data/go-data.json.
import goData from "../data/go-data.json";

export type RevelationData = {
  name: string;
  description: string;
};

export const REVELATION_DATA: Record<string, RevelationData> = goData.witch.revelation;

export const REVELATION_CHARACTERS = new Set(Object.keys(REVELATION_DATA));

export const isRevelation = (name: string | null): boolean =>
  name != null && REVELATION_CHARACTERS.has(name);

export const getRevelationData = (name: string | null): RevelationData | null => {
  if (!name) return null;
  return REVELATION_DATA[name] ?? null;
};

// The Traveler's "Foreign ..." passive (Foreign Adamantine, Foreign
// Permafrost...), one per elemental form. genshin-db doesn't list it; it
// comes from Genshin Optimizer's lockedPassive text, extracted by
// scripts/sync-go-data.mjs into src/data/go-data.json. Not a Witch passive.
import goData from "../data/go-data.json";

export type TravelerPassiveData = {
  name: string;
  description: string;
};

const TRAVELER_PASSIVES: Record<string, TravelerPassiveData> =
  (goData as { travelerPassives?: Record<string, TravelerPassiveData> }).travelerPassives ?? {};

/** For "Traveler (Geo)" etc. */
export const getTravelerPassive = (name: string | null): TravelerPassiveData | null =>
  (name && TRAVELER_PASSIVES[name]) || null;

import { useSyncExternalStore } from "react";
import { getEffectiveCharacterData, getWeaponData } from "./genshin";
import { getCharacterConstellation, getWeaponRefinement } from "./inventory";
import { getSlotCharacterData } from "./manekin";
import { type SlotState, type TeamState, decodeTeam, defaultSlot, defaultTeam, encodeTeam } from "./teamState";

// The team being edited, shared by every page and kept across reloads, so
// leaving the Team Builder (for the Synergy Finder, say) doesn't lose it.

const KEY = "genshin-teambuilder.currentTeam.v1";
const listeners = new Set<() => void>();

const read = (): TeamState => {
  try {
    const raw = window.localStorage.getItem(KEY);
    return (raw && decodeTeam(raw)) || defaultTeam();
  } catch {
    return defaultTeam();
  }
};

let current: TeamState = read();

export const getCurrentTeam = () => current;

export const setCurrentTeam = (next: TeamState | ((prev: TeamState) => TeamState)) => {
  current = typeof next === "function" ? next(current) : next;
  try {
    window.localStorage.setItem(KEY, encodeTeam(current));
  } catch {
    // storage full or blocked: the team still works for this visit
  }
  listeners.forEach((l) => l());
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useCurrentTeam = () => useSyncExternalStore(subscribe, getCurrentTeam);

// --- Changes made from outside the Team Builder (the Synergy Finder) ---

const withSlot = (team: TeamState, index: number, slot: SlotState) => {
  const next = [...team] as TeamState;
  next[index] = slot;
  return next;
};

/** A fresh slot for this character, with the inventory's constellation. */
export const slotFor = (name: string): SlotState => ({
  ...defaultSlot(),
  characterName: name,
  constellation: getCharacterConstellation(name) ?? 0,
});

export const slotIndexOf = (team: TeamState, name: string) => team.findIndex((s) => s.characterName === name);
export const firstEmptySlot = (team: TeamState) => team.findIndex((s) => !s.characterName);

export const putCharacter = (index: number, name: string) =>
  setCurrentTeam((team) => withSlot(team, index, slotFor(name)));

/** Weapon type of the character in a slot ("WEAPON_SWORD_ONE_HAND"…), or null. */
export const slotWeaponType = (team: TeamState, index: number): string | null =>
  (getSlotCharacterData(team[index], team)?.weaponType as string | undefined) ?? null;

export const weaponType = (weapon: string): string | null => getWeaponData(weapon)?.weaponType ?? null;
export const characterWeaponType = (name: string): string | null => getEffectiveCharacterData(name)?.weaponType ?? null;

export const equipWeapon = (index: number, weapon: string) =>
  setCurrentTeam((team) =>
    withSlot(team, index, { ...team[index], weaponName: weapon, weaponRefinement: getWeaponRefinement(weapon) }),
  );

export const equipArtifact = (index: number, set: string) =>
  setCurrentTeam((team) =>
    withSlot(team, index, { ...team[index], artifactMode: "4pc", artifactSet1: set, artifactSet2: null }),
  );

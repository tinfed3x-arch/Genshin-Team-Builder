import goData from "@/data/go-data.json";
import type { TeamState } from "@/lib/teamState";
import { getSlotCharacterData } from "@/lib/manekin";

/**
 * Lunar and Stellar reactions only happen with an enabler in the party: a
 * character whose passive converts the ordinary reaction (Flins: Electro-
 * Charged → Lunar-Charged; Odette: Superconduct / Cryo Swirl → Stellar-
 * Conduct / Stellar Swirl). Read from the game text by sync-go-data.mjs.
 */
export const REACTION_ENABLERS: Record<string, string[]> =
  (goData as { reactionEnablers?: Record<string, string[]> }).reactionEnablers ?? {};

export const SPECIAL_REACTION_INFO = [
  { key: "lunarcharged", label: "Lunar-Charged", from: "Electro-Charged", elements: ["Hydro", "Electro"] },
  { key: "lunarbloom", label: "Lunar-Bloom", from: "Bloom", elements: ["Hydro", "Dendro"] },
  { key: "lunarcrystallize", label: "Lunar-Crystallize", from: "Hydro Crystallize", elements: ["Hydro", "Geo"] },
  { key: "stellarconduct", label: "Stellar-Conduct", from: "Superconduct", elements: ["Cryo", "Electro"] },
  { key: "stellarswirl", label: "Stellar Swirl", from: "Cryo Swirl", elements: ["Cryo", "Anemo"] },
] as const;

export const orList = (names: readonly string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;

export type ReactionStatus = {
  key: string;
  label: string;
  from: string;
  /** "on": can happen; "no-enabler": elements are there but nobody converts; "no-elements": an enabler is there but an element is missing. */
  state: "on" | "no-enabler" | "no-elements";
  enablers: string[];
  missingElements: string[];
  allEnablers: string[];
};

/** Which Lunar / Stellar reactions this team can trigger, or is one step away from. */
export const teamReactionStatus = (team: TeamState): ReactionStatus[] => {
  const names = team.map((s) => s.characterName).filter((n): n is string => !!n);
  const elements = new Set(
    team
      .filter((s) => s.characterName)
      .map((s) => String(getSlotCharacterData(s, team)?.elementText ?? ""))
      .filter((e) => e && e !== "None"),
  );
  const out: ReactionStatus[] = [];
  for (const r of SPECIAL_REACTION_INFO) {
    const allEnablers = REACTION_ENABLERS[r.key] ?? [];
    const enablers = names.filter((n) => allEnablers.includes(n));
    const missingElements = r.elements.filter((e) => !elements.has(e));
    if (enablers.length && !missingElements.length) out.push({ ...r, state: "on", enablers, missingElements, allEnablers });
    else if (enablers.length) out.push({ ...r, state: "no-elements", enablers, missingElements, allEnablers });
    else if (!missingElements.length) out.push({ ...r, state: "no-enabler", enablers, missingElements, allEnablers });
  }
  return out;
};

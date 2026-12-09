// Manekin / Manekina are elementless in the data: in game their element
// follows the Traveler's (change it by resonating with a Statue of the Seven
// as the Traveler). Their kit is the same for every element; only the damage
// type changes. A team slot stores the chosen element, and a Traveler in the
// same party overrides it, since the two always match.
import {
  TRAVELER_FORMS,
  getEffectiveCharacterData,
  getTravelerElement,
  isTravelerForm,
} from "./genshin";
import type { SlotState, TeamState } from "./teamState";

export const MANEKIN_NAMES: ReadonlySet<string> = new Set(["Manekin", "Manekina"]);

export const isManekin = (name: string | null | undefined): boolean =>
  !!name && MANEKIN_NAMES.has(name);

/** Elements a Manekin can take: the Traveler's elements. */
export const MANEKIN_ELEMENTS: string[] = TRAVELER_FORMS.map((f) => getTravelerElement(f)).filter(
  (e): e is string => !!e,
);

/** Element of the Traveler in this team, if one is slotted. */
export const getTeamTravelerElement = (team: TeamState): string | null => {
  for (const slot of team)
    if (slot.characterName && isTravelerForm(slot.characterName))
      return getTravelerElement(slot.characterName);
  return null;
};

/** The element a Manekin actually has in this slot (Traveler wins). */
export const resolveManekinElement = (
  slot: Pick<SlotState, "element">,
  travelerElement: string | null,
): string | null => travelerElement ?? slot.element ?? null;

/** Character data with the Manekin's element applied. */
export const withManekinElement = <T extends Record<string, any> | null>(
  data: T,
  element: string | null,
): T => {
  if (!data || !element) return data;
  return {
    ...data,
    elementText: element,
    elementType: `ELEMENT_${element.toUpperCase()}`,
  };
};

/** Effective character data for a team slot, including Manekin elements. */
export const getSlotCharacterData = (slot: SlotState, team: TeamState) => {
  if (!slot.characterName) return null;
  const data = getEffectiveCharacterData(slot.characterName);
  if (!isManekin(slot.characterName)) return data;
  return withManekinElement(data, resolveManekinElement(slot, getTeamTravelerElement(team)));
};

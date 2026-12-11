// Synergy finder: reads how a character's hits scale (from genshin-db talent
// labels) and matches them against party buffs extracted from Genshin
// Optimizer (src/data/go-data.json, produced by scripts/sync-go-data.mjs).
import goData from "../data/go-data.json";
import { REACTION_ENABLERS, orList } from "./reactions";
import {
  getArtifactData,
  getConstellationData,
  getEffectiveCharacterData,
  getTalentData,
  getWeaponData,
  getFoods,
  stripHtml,
} from "./genshin";
import { HEXEREI_CHARACTERS, getHexereiData } from "./hexerei";
import { getRevelationData } from "./revelation";
import { getTravelerPassive } from "./traveler-passive";
import { MOONSIGN_CHARACTERS, RESONANCES } from "./resonance";

// ---------------------------------------------------------------------------
// Target side: what a hit scales on
// ---------------------------------------------------------------------------

export type ScalingStat = "atk" | "hp" | "def" | "eleMas";
export type AttackType = "normal" | "charged" | "plunging" | "skill" | "burst" | "reaction";
export type DamageElement =
  | "pyro"
  | "hydro"
  | "electro"
  | "cryo"
  | "anemo"
  | "geo"
  | "dendro"
  | "physical";

export const DAMAGE_ELEMENTS: DamageElement[] = [
  "pyro",
  "hydro",
  "electro",
  "cryo",
  "anemo",
  "geo",
  "dendro",
  "physical",
];
export const ATTACK_TYPES: AttackType[] = ["normal", "charged", "plunging", "skill", "burst"];

export const STAT_LABEL: Record<ScalingStat, string> = {
  atk: "ATK",
  hp: "Max HP",
  def: "DEF",
  eleMas: "Elemental Mastery",
};
export const ATTACK_TYPE_LABEL: Record<AttackType, string> = {
  normal: "Normal Attack",
  charged: "Charged Attack",
  plunging: "Plunging Attack",
  skill: "Elemental Skill",
  burst: "Elemental Burst",
  reaction: "Reaction",
};
export const ELEMENT_LABEL: Record<DamageElement, string> = {
  pyro: "Pyro",
  hydro: "Hydro",
  electro: "Electro",
  cryo: "Cryo",
  anemo: "Anemo",
  geo: "Geo",
  dendro: "Dendro",
  physical: "Physical",
};

export type Hit = {
  id: string;
  talentKey: "combat1" | "combat2" | "combat3" | "reaction";
  talentName: string;
  label: string;
  attackType: AttackType;
  scalings: ScalingStat[];
  element: DamageElement;
  /** Element comes from the character's own infusion (stance, skill state). */
  infused?: boolean;
  /**
   * The hit deals Lunar / Stellar reaction DMG (Zibai's Spirit Steed's Stride
   * 2nd hit, Flins' Lunar-Charged burst phases), per Genshin Optimizer. Such
   * hits use the reaction's own bonuses, not Elemental / talent DMG%.
   */
  reactions?: string[];
  /**
   * A reaction the target triggers itself (Swirl, Overloaded, Bloom...):
   * level + EM based, uses only the reaction's own bonuses.
   */
  triggered?: boolean;
  /** Amplifying / additive reaction this hit applies (Vaporize, Melt, Aggravate, Spread). */
  amplify?: AmplifyReaction | null;
  /**
   * The target deals this hit while off-field (Oz, Pyronado...), set by the
   * user. Decides which on-field / off-field buffs apply.
   */
  offField?: boolean;
};

/** Hits the unit can only deal on-field. */
export const ON_FIELD_ATTACKS: ReadonlySet<AttackType> = new Set(["normal", "charged", "plunging"]);

export type AmplifyReaction = "vaporize" | "melt" | "aggravate" | "spread";
/** Which amplifying / additive reactions a hit of this element can apply. */
export const AMPLIFY_OPTIONS: Partial<Record<DamageElement, AmplifyReaction[]>> = {
  pyro: ["vaporize", "melt"],
  hydro: ["vaporize"],
  cryo: ["melt"],
  electro: ["aggravate"],
  dendro: ["spread"],
};

// Reactions a character of each element triggers, with the element the
// damage counts as (its RES): GO's transformativeReactions table.
type TriggeredReaction = { reaction: string; element: DamageElement };
const TRIGGERS: Partial<Record<DamageElement, TriggeredReaction[]>> = {
  pyro: [
    { reaction: "overloaded", element: "pyro" },
    { reaction: "burning", element: "pyro" },
    { reaction: "burgeon", element: "dendro" },
  ],
  hydro: [
    { reaction: "electrocharged", element: "electro" },
    { reaction: "bloom", element: "dendro" },
    { reaction: "lunarcharged", element: "electro" },
    { reaction: "lunarbloom", element: "dendro" },
    { reaction: "lunarcrystallize", element: "geo" },
  ],
  electro: [
    { reaction: "overloaded", element: "pyro" },
    { reaction: "electrocharged", element: "electro" },
    { reaction: "superconduct", element: "cryo" },
    { reaction: "hyperbloom", element: "dendro" },
    { reaction: "lunarcharged", element: "electro" },
    { reaction: "stellarconduct", element: "electro" },
  ],
  cryo: [
    { reaction: "superconduct", element: "cryo" },
    { reaction: "stellarconduct", element: "cryo" },
  ],
  dendro: [
    { reaction: "bloom", element: "dendro" },
    { reaction: "burning", element: "pyro" },
    { reaction: "lunarbloom", element: "dendro" },
  ],
  anemo: [
    { reaction: "swirl", element: "pyro" },
    { reaction: "swirl", element: "hydro" },
    { reaction: "swirl", element: "electro" },
    { reaction: "swirl", element: "cryo" },
    { reaction: "stellarswirl", element: "anemo" },
  ],
  geo: [
    { reaction: "shattered", element: "physical" },
    { reaction: "lunarcrystallize", element: "geo" },
  ],
};
// Lunar / Stellar reactions use GO's special formula (ordinary CRIT counts);
// the rest are classic transformative reactions (only their own CRIT, if any).
const SPECIAL_REACTIONS = new Set(["lunarcharged", "lunarbloom", "lunarcrystallize", "stellarconduct", "stellarswirl"]);

// combat1/2/3 -> game {paramN} -> the reaction a talent row deals.
const REACTION_HITS = (goData as {
  reactionHits?: Record<string, Partial<Record<"combat1" | "combat2" | "combat3", Record<string, { reaction: string; element: DamageElement }>>>>;
}).reactionHits ?? {};

// combat2/3 -> game {paramN} -> the attack type GO gives a Skill / Burst row
// that isn't Skill / Burst DMG (Clorinde's Swift Hunt: Normal Attack DMG).
const HIT_TYPES = (goData as {
  hitTypes?: Record<string, Partial<Record<"combat2" | "combat3", Record<string, AttackType>>>>;
}).hitTypes ?? {};

// Kits whose own Normal / Charged / Plunging Attacks can turn elemental,
// extracted from Genshin Optimizer (C0, no Witch-passive gates).
const SELF_INFUSION = (goData as { selfInfusion?: Record<string, Partial<Record<"normal" | "charged" | "plunging", DamageElement>>> })
  .selfInfusion ?? {};

const NON_DAMAGE_LABEL =
  /bonus|reduction|increase|decrease|\bres\b|absorption|heal|restor|regenerat|shield|interval|duration|cost|\bcd\b|stamina|energy|hp loss|hp consumption|limit|count|\bratio\b|spd|speed|crit|\brate\b|chance|threshold|maximum|inherited|bond of life|mitigation|life drain/i;

const scalingsOf = (format: string): ScalingStat[] => {
  if (!/P\}/.test(format)) return [];
  const out = new Set<ScalingStat>();
  if (/\bHP\b/.test(format)) out.add("hp");
  if (/\bDEF\b/.test(format)) out.add("def");
  if (/Elemental Mastery|\bEM\b/.test(format)) out.add("eleMas");
  if (/\bATK\b/.test(format)) out.add("atk");
  // Bare percentages ("1-Hit DMG|{param1:F1P}") are % of ATK.
  if (!out.size) out.add("atk");
  return [...out];
};

const elementOfCharacter = (name: string): DamageElement | null => {
  const text = String(getEffectiveCharacterData(name)?.elementText ?? "").toLowerCase();
  return (DAMAGE_ELEMENTS as string[]).includes(text) ? (text as DamageElement) : null;
};

export const getCharacterElement = elementOfCharacter;

/**
 * Damage rows of a character's kit. `elementOverride` sets the element for
 * elementless units (Manekin / Manekina follow the Traveler's element).
 */
export const getHits = (character: string, elementOverride?: DamageElement | null): Hit[] => {
  const talents = getTalentData(character);
  const data = getEffectiveCharacterData(character);
  if (!talents || !data) return [];
  const element = elementOverride ?? elementOfCharacter(character) ?? "physical";
  const isCatalyst = data.weaponType === "WEAPON_CATALYST";
  const isBow = data.weaponType === "WEAPON_BOW";
  const hits: Hit[] = [];
  for (const talentKey of ["combat1", "combat2", "combat3"] as const) {
    const talent = talents[talentKey];
    const labels: string[] = talent?.attributes?.labels ?? [];
    // Normal Attack talents list normal hits, then charged, then plunge.
    // Rows after the first charged row are charged too (Ganyu's "Frostflake
    // Arrow DMG", Tighnari's "Clusterbloom Arrow DMG").
    let inCharged = false;
    labels.forEach((raw, i) => {
      const [label, format = ""] = raw.split("|");
      // Damage rows are "% of a stat" rows that aren't a buff/heal/shield/
      // timer. Most say "DMG", but some don't (Neuvillette's "Charged
      // Attack: Equitable Judgment").
      if (talentKey === "combat1" && /charged|aimed/i.test(label)) inCharged = true;
      if (NON_DAMAGE_LABEL.test(label)) return;
      const scalings = scalingsOf(format);
      if (!scalings.length) return;
      let attackType: AttackType;
      if (talentKey === "combat2") attackType = "skill";
      else if (talentKey === "combat3") attackType = "burst";
      else if (/plung/i.test(label)) attackType = "plunging";
      else if (inCharged) attackType = "charged";
      else attackType = "normal";
      // Physical unless it's a skill/burst, a catalyst, or a bow's charged
      // shot past the plain uncharged "Aimed Shot".
      const elemental =
        attackType === "skill" ||
        attackType === "burst" ||
        isCatalyst ||
        (isBow && attackType === "charged" && !/^aimed shot$/i.test(label.trim()));
      let hitElement: DamageElement = elemental ? element : "physical";
      let infused = false;
      // What the row counts as, per GO (Skirk's Seven-Phase Flash attacks are
      // Normal Attack DMG). Its element still follows the talent above.
      if (talentKey === "combat2" || talentKey === "combat3") {
        const goType = [...format.matchAll(/\{param(\d+)/g)]
          .map((p) => HIT_TYPES[character]?.[talentKey]?.[p[1]])
          .find(Boolean);
        if (goType) attackType = goType;
      }
      const infusion = SELF_INFUSION[character]?.[attackType as "normal" | "charged" | "plunging"];
      // A bow's plain uncharged "Aimed Shot" stays physical.
      if (hitElement === "physical" && infusion && !(isBow && /^aimed shot$/i.test(label.trim()))) {
        hitElement = infusion;
        infused = true;
      }
      // Rows that deal Lunar / Stellar DMG take that reaction's element.
      const rowReactions = [...format.matchAll(/\{param(\d+)/g)]
        .map((p) => REACTION_HITS[character]?.[talentKey]?.[p[1]])
        .filter((r): r is { reaction: string; element: DamageElement } => !!r);
      const reactions = rowReactions.length ? [...new Set(rowReactions.map((r) => r.reaction))] : undefined;
      if (rowReactions.length) {
        hitElement = rowReactions[0].element;
        infused = false;
      }
      hits.push({
        reactions,
        id: `${talentKey}:${i}`,
        talentKey,
        talentName: String(talent?.name ?? ""),
        label,
        attackType,
        scalings,
        element: hitElement,
        infused,
      });
    });
  }
  const triggers = [...(TRIGGERS[element] ?? [])];
  // Heavy attacks shatter Frozen enemies.
  if (data.weaponType === "WEAPON_CLAYMORE" && !triggers.some((t) => t.reaction === "shattered"))
    triggers.push({ reaction: "shattered", element: "physical" });
  for (const t of triggers)
    hits.push({
      id: `reaction:${t.reaction}:${t.element}`,
      talentKey: "reaction",
      talentName: "Reactions",
      label: t.reaction === "swirl" ? `Swirl (${cap(t.element)})` : REACTIONS[t.reaction]?.label ?? t.reaction,
      attackType: "reaction",
      scalings: [],
      element: t.element,
      reactions: [t.reaction],
      triggered: true,
    });
  return hits;
};

// ---------------------------------------------------------------------------
// Buff side
// ---------------------------------------------------------------------------

export type SourceType = "character" | "weapon" | "artifact" | "team" | "food";
export type GoBuff = {
  sourceType: SourceType;
  source: string;
  talent: string;
  constellation: number | null;
  stat: string;
  /** Only these teammates receive it (from GO's target checks). */
  requires?: BuffRequirement;
  /** Only the weapon's wielder / the set's wearer / the character themself gets it. */
  self?: boolean;
  /** A party buff that never reaches its own source ("other party members"). */
  notSelf?: boolean;
  /** The one swirled element a Swirl bonus covers (Qiqi: cryo). */
  variant?: string;
  /** Everyone gets it, but Hexerei characters get a bigger version. */
  hexereiBonus?: boolean;
  /**
   * Hexerei: Secret Rite (2+ Hexerei characters in the party): "required"
   * when the bonus needs it, "bonus" when it only makes the bonus bigger.
   */
  secretRite?: "required" | "bonus";
  /**
   * Who gets it, by field position ("active character" = the on-field one):
   * "off": only a teammate's off-field hits (the source must be on-field, e.g.
   * Lohen's A4 needs Masterstroke, which ends when he swaps off); "on": only
   * the on-field character; "grant": given to whoever is on-field when it
   * triggers, for a set time.
   */
  field?: "off" | "on" | "grant";
};

const GRANT_LABEL = "Given while on-field, before swapping out";

export type BuffRequirement = {
  elements?: string[];
  weapons?: string[];
  hexerei?: boolean;
  moonsign?: boolean;
  /** Characters with Nightsoul's Blessing (Natlan). */
  nightsoul?: boolean;
  /** Only these characters (Predator's ATK for Aloy). */
  characters?: string[];
};

/** Natlan characters are the ones with Nightsoul's Blessing. */
const hasNightsoul = (name: string): boolean =>
  /natlan/i.test(String((getEffectiveCharacterData(name) as { region?: unknown } | null)?.region ?? ""));

// GO weapon keys for genshin-db's weaponType.
const GO_WEAPON: Record<string, string> = {
  WEAPON_SWORD_ONE_HAND: "sword",
  WEAPON_CLAYMORE: "claymore",
  WEAPON_POLE: "polearm",
  WEAPON_BOW: "bow",
  WEAPON_CATALYST: "catalyst",
};


export const GO_SOURCE = goData.source;

export { REACTION_ENABLERS } from "./reactions";

/** "Needs Columbina, Flins or Ineffa in the party", or null for an ordinary reaction. */
export const enablerNote = (reaction: string, target?: string | null): string | null => {
  const names = REACTION_ENABLERS[reaction];
  if (!names?.length) return null;
  if (target && names.includes(target)) return `${target} enables ${reactionLabel(reaction)} for the party.`;
  return `Only with ${orList(names)} in the party (they turn the ordinary reaction into ${reactionLabel(reaction)}).`;
};

// ---------------------------------------------------------------------------
// Team bonuses: Elemental Resonance and Moonsign (values from GO's
// Resonance sheet and Moonsign data; text from src/lib/resonance.ts), and
// the side effects of reactions (GO's Reaction sheet): Superconduct's
// Physical RES shred and Stellar-Conduct's Polestar Field.
// ---------------------------------------------------------------------------

export type TeamBonus = {
  /** Resonance id from src/lib/resonance.ts, "moonsign", or a reaction effect's id. */
  id: string;
  kind?: "reaction";
  name: string;
  /** What the party needs, e.g. "2 Pyro characters". */
  needs: string;
  /** Element the party needs two of (resonances only). */
  element?: DamageElement;
  /** Elements the party needs one of each (reaction effects). */
  elements?: DamageElement[];
  color: string;
  description: string;
  stats: string[];
};

const resonance = (id: string, stats: string[], needs: string, element?: DamageElement): TeamBonus => {
  const r = RESONANCES.find((x) => x.id === id)!;
  return { id, name: r.name, needs, element, color: r.iconColor, description: r.description, stats };
};

export const TEAM_BONUSES: TeamBonus[] = [
  resonance("pyro", ["atk_"], "2 Pyro characters", "pyro"),
  resonance("hydro", ["hp_"], "2 Hydro characters", "hydro"),
  resonance("cryo", ["critRate_"], "2 Cryo characters", "cryo"),
  resonance("electro", ["particles"], "2 Electro characters", "electro"),
  resonance("geo", ["all_dmg_", "geo_enemyRes_", "shield_"], "2 Geo characters", "geo"),
  resonance("dendro", ["eleMas"], "2 Dendro characters", "dendro"),
  resonance("anemo", ["cdRed_", "staminaDec_", "moveSPD_"], "2 Anemo characters", "anemo"),
  resonance("protective", ["allRes_"], "4 different elements"),
  {
    id: "moonsign",
    name: "Moonsign: Ascendant Gleam",
    needs: "2 Moonsign characters",
    color: "#D8B4FE",
    description:
      "With 2 or more Moonsign characters (" +
      [...MOONSIGN_CHARACTERS].sort().join(", ") +
      ") the party gains Ascendant Gleam. After a non-Moonsign character casts an Elemental Skill or Burst, Lunar Reaction DMG for the party rises based on that character's ATK, HP, DEF or Elemental Mastery (up to 36%).",
    stats: ["lunarcharged_dmg_", "lunarbloom_dmg_", "lunarcrystallize_dmg_"],
  },
  {
    id: "superconduct",
    kind: "reaction",
    name: "Superconduct",
    needs: `Cryo and Electro in the party, and none of ${orList(REACTION_ENABLERS.stellarconduct ?? [])} (they turn it into Stellar-Conduct, whose Polestar Field gives the same shred)`,
    elements: ["cryo", "electro"],
    color: "#C4B5FD",
    description:
      "When Cryo meets Electro, Superconduct deals AoE Cryo DMG and lowers the Physical RES of enemies it hits by 40% for 12s.",
    stats: ["physical_enemyRes_"],
  },
  {
    id: "polestar",
    kind: "reaction",
    name: "Polestar Field (Stellar-Conduct)",
    needs: `Cryo and Electro, plus ${orList(REACTION_ENABLERS.stellarconduct ?? [])} to turn Superconduct into Stellar-Conduct`,
    elements: ["cryo", "electro"],
    color: "#A5F3FC",
    description:
      "When Cryo meets Electro under Stellar-Conduct's conditions, a Polestar Field appears for a short time. Characters inside gain a Cryo and Electro DMG Bonus (20%, rising to 40% as enemies inside are hit by Cryo or Electro attacks), Stellar-Conduct's base DMG rises with it, and enemies inside have their Physical RES lowered by 40%. The Physical RES reduction does not stack with Superconduct's.",
    stats: ["cryo_dmg_", "electro_dmg_", "physical_enemyRes_", "stellarconduct_baseDmg_"],
  },
];

const TEAM_BUFFS: GoBuff[] = TEAM_BONUSES.flatMap((t) =>
  t.stats.map((stat) => ({
    sourceType: "team" as const,
    source: t.name,
    talent: t.kind === "reaction" ? "reaction" : t.id === "moonsign" ? "moonsign" : "resonance",
    constellation: null,
    stat,
  })),
);

export const getTeamBonus = (name: string): TeamBonus | undefined => TEAM_BONUSES.find((t) => t.name === name);

export const ALL_BUFFS: GoBuff[] = [...(goData.buffs as GoBuff[]), ...TEAM_BUFFS];

// What a stat is, before it's placed in a formula pool.
type StatKind =
  | "scaling"
  | "element"
  | "talent"
  | "universal"
  | "crit"
  | "flat"
  | "shred"
  | "reaction"
  | "energy"
  | "utility";

/**
 * Results are grouped by the damage formula's pools. Bonuses in one pool add
 * together; the pools multiply:
 *   DMG = Base × (1 + DMG Bonus) × CRIT × DEF × RES × Amplifying
 * Reaction targets (Swirl, Lunar-Charged...) use their own formula instead.
 */
export type Category =
  | "base"
  | "dmgBonus"
  | "crit"
  | "def"
  | "res"
  | "amplify"
  | "additive"
  | "reaction"
  | "energy"
  | "utility";

export const CATEGORY_INFO: Record<Category, { title: string; hint: string }> = {
  base: {
    title: "Base DMG",
    hint: "Scaling stat × talent %, plus flat DMG. ATK% bonuses add together, then flat ATK goes on top; flat DMG is added after the talent %.",
  },
  dmgBonus: { title: "DMG Bonus%", hint: "Elemental, talent and universal DMG% all add into one bonus." },
  crit: { title: "CRIT", hint: "CRIT Rate and CRIT DMG." },
  def: { title: "Enemy DEF", hint: "DEF reduction and DEF ignore." },
  res: { title: "Enemy RES", hint: "RES shred for this hit's element." },
  amplify: { title: "Amplifying reaction", hint: "Vaporize / Melt multiplier: EM and the reaction's DMG bonus." },
  additive: {
    title: "Aggravate / Spread",
    hint: "Flat DMG the reaction adds to this hit's base: character level, EM and the reaction's DMG bonus. DMG%, CRIT and RES then apply to it like the rest.",
  },
  reaction: {
    title: "Reaction DMG",
    hint: "This hit's own formula: level, EM and the reaction's bonuses. ATK and DMG% don't apply.",
  },
  energy: { title: "Energy", hint: "Energy Recharge helps you burst on rotation." },
  utility: { title: "Utility", hint: "Infusion, ATK SPD, shields, healing and similar." },
};
export const CATEGORY_ORDER: Category[] = [
  "base",
  "dmgBonus",
  "crit",
  "def",
  "res",
  "amplify",
  "additive",
  "reaction",
  "energy",
  "utility",
];

// Which elements take part in each reaction family GO uses as a key prefix.
const REACTIONS: Record<string, { label: string; elements: DamageElement[] }> = {
  vaporize: { label: "Vaporize", elements: ["pyro", "hydro"] },
  melt: { label: "Melt", elements: ["pyro", "cryo"] },
  overloaded: { label: "Overloaded", elements: ["pyro", "electro"] },
  superconduct: { label: "Superconduct", elements: ["cryo", "electro"] },
  electrocharged: { label: "Electro-Charged", elements: ["electro", "hydro"] },
  swirl: { label: "Swirl", elements: ["anemo"] },
  shattered: { label: "Shatter", elements: ["physical", "geo"] },
  crystallize: { label: "Crystallize", elements: ["geo"] },
  burning: { label: "Burning", elements: ["pyro", "dendro"] },
  bloom: { label: "Bloom", elements: ["dendro", "hydro"] },
  hyperbloom: { label: "Hyperbloom", elements: ["dendro", "hydro", "electro"] },
  burgeon: { label: "Burgeon", elements: ["dendro", "hydro", "pyro"] },
  aggravate: { label: "Aggravate", elements: ["electro"] },
  spread: { label: "Spread", elements: ["dendro"] },
  lunarcharged: { label: "Lunar-Charged", elements: ["electro", "hydro"] },
  lunarbloom: { label: "Lunar-Bloom", elements: ["dendro", "hydro"] },
  lunarcrystallize: { label: "Lunar-Crystallize", elements: ["geo", "hydro"] },
  stellarconduct: { label: "Stellar-Conduct", elements: ["cryo", "electro"] },
  stellarswirl: { label: "Stellar Swirl", elements: ["anemo"] },
};

const REACTION_SUFFIX: Record<string, string> = {
  dmg_: "DMG%",
  baseDmg_: "base DMG",
  critRate_: "CRIT Rate",
  critDMG_: "CRIT DMG",
  dmgInc: "flat DMG",
  specialDmg_: "special DMG",
  directDmgInc: "flat DMG (talent hits)",
};

export const reactionLabel = (key: string): string => REACTIONS[key]?.label ?? key;

const TYPE_LABEL: Record<string, string> = {
  normal: "Normal Attack",
  charged: "Charged Attack",
  plunging: "Plunging Attack",
  plunging_impact: "Plunge impact",
  skill: "Skill",
  burst: "Burst",
};

const UTILITY_LABEL: Record<string, string> = {
  infusion: "Elemental infusion",
  atkSPD_: "ATK SPD",
  shield_: "Shield Strength",
  incHeal_: "Incoming Healing",
  heal_: "Healing Bonus",
  dmgRed_: "DMG Reduction",
  staminaDec_: "Stamina cost",
  staminaSprintDec_: "Sprint stamina cost",
  staminaChargedDec_: "Charged Attack stamina cost",
  staminaGlidingDec_: "Gliding stamina cost",
  moveSPD_: "Move SPD",
  cdRed_: "CD Reduction",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Kinds of energy and utility buffs, each switchable on its own. */
export const UTILITY_KINDS = [
  { id: "energy", label: "Energy", hint: "Energy Recharge, Energy restored, Burst CD" },
  { id: "atkSpd", label: "ATK SPD" },
  { id: "infusion", label: "Elemental infusion" },
  { id: "cdRed", label: "CD reduction" },
  { id: "heals", label: "Heals", hint: "Characters who heal the team" },
  { id: "healing", label: "Healing bonuses", hint: "Healing Bonus and Incoming Healing %" },
  { id: "shield", label: "Shields", hint: "Characters who shield the team, and Shield Strength" },
  { id: "interruption", label: "Interruption resistance" },
  { id: "grouping", label: "Grouping", hint: "Pulls enemies together (Venti, Kazuha, Sucrose...)" },
  { id: "taunt", label: "Taunt", hint: "Draws enemy attacks (Baron Bunny, Ushi...)" },
  { id: "defense", label: "DMG reduction & RES" },
  { id: "stamina", label: "Stamina" },
  { id: "moveSpd", label: "Move SPD" },
  { id: "other", label: "Other" },
] as const;
export type UtilityKind = (typeof UTILITY_KINDS)[number]["id"];
export const DEFAULT_UTILITY: UtilityKind[] = ["energy"];

/** Which utility kind a stat belongs to (for energy and utility buffs). */
export const utilityKind = (stat: string): UtilityKind => {
  if (["enerRech_", "particles", "energyRestore", "burstCdRed"].includes(stat)) return "energy";
  if (stat === "atkSPD_") return "atkSpd";
  if (stat === "infusion") return "infusion";
  if (stat === "cdRed_") return "cdRed";
  if (stat === "shield_" || stat === "shields") return "shield";
  if (stat === "heals") return "heals";
  if (stat === "interruptionRes") return "interruption";
  if (stat === "grouping") return "grouping";
  if (stat === "taunt") return "taunt";
  if (stat === "heal_" || stat === "incHeal_") return "healing";
  if (stat === "dmgRed_" || stat === "allRes_" || /^[a-z]+_res_$/.test(stat)) return "defense";
  if (stat.startsWith("stamina")) return "stamina";
  if (stat === "moveSPD_") return "moveSpd";
  return "other";
};

export type Classified = { category: Category; label: string; relevant: boolean };
type RawClassified = { category: StatKind; label: string; relevant: boolean };

const ADDITIVE = new Set(["aggravate", "spread"]);

/** Which formula pool a classified stat lands in for this hit. */
const toPool = (c: RawClassified, stat: string, hit: Hit): Classified => {
  const pool = (category: Category): Classified => ({ ...c, category });
  switch (c.category) {
    case "scaling":
    case "flat":
      return pool("base");
    case "element":
    case "talent":
    case "universal":
      return pool("dmgBonus");
    case "shred":
      return pool(/enemyRes_$/.test(stat) ? "res" : "def");
    case "reaction":
      if (hit.reactions?.length) return pool("reaction");
      // An ordinary hit's own reaction: Aggravate / Spread add flat DMG,
      // Vaporize / Melt multiply.
      return pool(hit.amplify && ADDITIVE.has(hit.amplify) ? "additive" : "amplify");
    default:
      return pool(c.category);
  }
};

const REACTION_STAT = /^([a-z]+?)(?:_([a-z]+))?_(dmg_|baseDmg_|critRate_|critDMG_|dmgInc|specialDmg_|directDmgInc)$/;

/**
 * Classify a GO stat key and decide whether it helps this hit. `variant` is
 * the one swirled element a Swirl bonus is limited to (Qiqi: Cryo).
 */
export const classify = (stat: string, hit: Hit, variant?: string): Classified =>
  toPool(classifyRaw(stat, hit, variant), stat, hit);

const classifyRaw = (stat: string, hit: Hit, variant?: string): RawClassified => {
  const c = classifyStat(stat, hit, variant);
  const m = stat.match(REACTION_STAT);
  const family = m && REACTIONS[m[1]] ? m[1] : null;
  if (!hit.reactions?.length) {
    // An ordinary hit gains only from the amplifying / additive reaction it
    // applies (GO: ampMulti / addTerm). Pick a reaction hit for the rest.
    if (stat === "eleMas") return { ...c, relevant: c.category === "scaling" || !!hit.amplify };
    if (family) return { ...c, relevant: family === hit.amplify };
    return c;
  }
  // Reaction DMG (a Lunar / Stellar talent hit, or a reaction the target
  // triggers). GO's formulas use EM, the reaction's own DMG% / base / flat /
  // special DMG and CRIT, and RES shred of its element; Lunar / Stellar also
  // use ordinary CRIT and the element's CRIT. Elemental, talent and universal
  // DMG%, other flat DMG and DEF shred don't apply.
  if (c.category === "energy" || c.category === "utility" || c.category === "scaling") return c;
  if (stat === "eleMas") return { ...c, relevant: true };
  const special = hit.reactions.some((r) => SPECIAL_REACTIONS.has(r));
  if (stat === "critRate_" || stat === "critDMG_") return { ...c, relevant: special };
  if (family) {
    const relevant =
      hit.reactions.includes(family) &&
      // "Direct" flat DMG only adds to talent hits that deal Lunar DMG (Illuga).
      !(m![3] === "directDmgInc" && hit.triggered) &&
      // A one-element Swirl bonus (Qiqi: Cryo) only for that Swirl.
      !(variant && family === "swirl" && variant !== hit.element) &&
      (!m![2] || m![2] === hit.element);
    return { ...c, relevant };
  }
  if (stat === `${hit.element}_enemyRes_`) return { ...c, relevant: true };
  if (special && (stat === `${hit.element}_critRate_` || stat === `${hit.element}_critDMG_`)) return { ...c, relevant: true };
  return { ...c, relevant: false };
};

const classifyStat = (stat: string, hit: Hit, variant?: string): RawClassified => {
  const el = hit.element;
  const type = hit.attackType;
  let m: RegExpMatchArray | null;

  if (/^(atk|hp|def)_?$/.test(stat)) {
    const base = stat.replace(/_$/, "") as ScalingStat;
    const pct = stat.endsWith("_");
    return {
      category: "scaling",
      label: `${STAT_LABEL[base] === "Max HP" ? "HP" : STAT_LABEL[base]}${pct ? "%" : " (flat)"}`,
      relevant: hit.scalings.includes(base),
    };
  }
  if (stat === "eleMas") {
    if (hit.scalings.includes("eleMas"))
      return { category: "scaling", label: "Elemental Mastery", relevant: true };
    return { category: "reaction", label: "Elemental Mastery", relevant: el !== "physical" };
  }
  if (stat === "enerRech_") return { category: "energy", label: "Energy Recharge", relevant: true };
  if (stat === "particles") return { category: "energy", label: "Electro particles from reactions", relevant: true };
  if (stat === "energyRestore") return { category: "energy", label: "Restores Energy", relevant: true };
  if (stat === "burstCdRed") return { category: "energy", label: "Burst CD reduction", relevant: true };
  if (stat === "allRes_") return { category: "utility", label: "All RES +15%", relevant: true };
  if (stat === "heals") return { category: "utility", label: "Heals", relevant: true };
  if (stat === "shields") return { category: "utility", label: "Shield", relevant: true };
  if (stat === "interruptionRes") return { category: "utility", label: "Interruption resistance", relevant: true };
  if (stat === "grouping") return { category: "utility", label: "Groups enemies", relevant: true };
  if (stat === "taunt") return { category: "utility", label: "Taunts enemies", relevant: true };
  if (stat === "critRate_" || stat === "critDMG_")
    return { category: "crit", label: stat === "critRate_" ? "CRIT Rate" : "CRIT DMG", relevant: true };
  if (stat === "all_dmg_") return { category: "universal", label: "DMG%", relevant: true };
  if (stat === "all_dmgInc") return { category: "flat", label: "Flat DMG (all)", relevant: true };
  if (stat === "enemyDefRed_") return { category: "shred", label: "DEF reduction", relevant: true };
  if (stat === "enemyDefIgn_") return { category: "shred", label: "DEF ignore", relevant: true };
  if (stat === "normalEle_dmg_")
    return { category: "talent", label: "Elemental Normal Attack DMG%", relevant: type === "normal" && el !== "physical" };

  // Reaction families first: "lunarcharged_dmg_" must not read as element+suffix.
  if ((m = stat.match(REACTION_STAT))) {
    const [, prefix, sub, suffix] = m;
    const reaction = REACTIONS[prefix];
    if (reaction) {
      const subEl = sub as DamageElement | undefined;
      const relevant = reaction.elements.includes(el) && (!subEl || subEl === el);
      const name = variant && prefix === "swirl" ? `${cap(variant)} Swirl` : reaction.label;
      return {
        category: "reaction",
        label: `${name}${subEl ? ` (${cap(subEl)})` : ""} ${REACTION_SUFFIX[suffix] ?? suffix}`,
        relevant,
      };
    }
  }

  if ((m = stat.match(/^([a-z]+)_dmg_$/))) {
    const k = m[1];
    if ((DAMAGE_ELEMENTS as string[]).includes(k))
      return { category: "element", label: `${cap(k)} DMG%`, relevant: k === el };
  }
  if ((m = stat.match(/^([a-z_]+?)_dmg_$/)) && TYPE_LABEL[m[1]]) {
    const k = m[1] === "plunging_impact" ? "plunging" : m[1];
    return { category: "talent", label: `${TYPE_LABEL[m[1]]} DMG%`, relevant: k === type };
  }
  if ((m = stat.match(/^([a-z_]+?)_dmgInc$/))) {
    const k = m[1];
    if ((DAMAGE_ELEMENTS as string[]).includes(k))
      return { category: "flat", label: `${cap(k)} flat DMG`, relevant: k === el };
    if (TYPE_LABEL[k])
      return { category: "flat", label: `${TYPE_LABEL[k]} flat DMG`, relevant: (k === "plunging_impact" ? "plunging" : k) === type };
  }
  if ((m = stat.match(/^([a-z]+)_(baseDmg_|specialDmg_)$/)) && (DAMAGE_ELEMENTS as string[]).includes(m[1]))
    return {
      category: "flat",
      label: `${cap(m[1])} ${m[2] === "baseDmg_" ? "base DMG" : "special DMG"}`,
      relevant: m[1] === el,
    };
  if ((m = stat.match(/^([a-z_]+?)_(critRate_|critDMG_)$/))) {
    const k = m[1];
    const label = m[2] === "critRate_" ? "CRIT Rate" : "CRIT DMG";
    if ((DAMAGE_ELEMENTS as string[]).includes(k))
      return { category: "crit", label: `${cap(k)} ${label}`, relevant: k === el };
    if (TYPE_LABEL[k]) return { category: "crit", label: `${TYPE_LABEL[k]} ${label}`, relevant: k === type };
  }
  if ((m = stat.match(/^([a-z]+)_enemyRes_$/)))
    return { category: "shred", label: `${cap(m[1])} RES shred`, relevant: m[1] === el };

  if (stat === "infusion")
    return { category: "utility", label: UTILITY_LABEL.infusion, relevant: el === "physical" && (type === "normal" || type === "charged" || type === "plunging") };
  if ((m = stat.match(/^([a-z]+)_res_$/)))
    return { category: "utility", label: `${cap(m[1])} RES (party)`, relevant: false };
  return { category: "utility", label: UTILITY_LABEL[stat] ?? stat, relevant: true };
};

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type SourceRef = {
  sourceType: SourceType;
  source: string;
  talent: string;
  constellation: number | null;
  /** A weapon / artifact set's bonus to its own holder (equip it on the target). */
  self?: boolean;
  /** From the target's own kit: already in the pool before any teammate. */
  own?: boolean;
};

export type Finding = SourceRef & { labels: string[] };
export type CategoryResult = { category: Category; findings: Finding[] };

export type SynergyOptions = {
  includeWeapons: boolean;
  includeArtifacts: boolean;
  /** Highest constellation to include for other characters (0-6). */
  maxConstellation: number;
  /** If set, only these characters / weapons count (inventory filter). */
  ownedCharacters?: ReadonlySet<string> | null;
  ownedWeapons?: ReadonlySet<string> | null;
  /** Constellation per owned character; overrides maxConstellation. */
  constellationOf?: (name: string) => number | null;
  /** Energy / utility kinds to show; the rest are left out. */
  utility: ReadonlySet<string>;
  /** Include Elemental Resonance and Moonsign bonuses. */
  includeTeam?: boolean;
  /** Include what the target's own kit gives them (default on). */
  includeOwn?: boolean;
  /**
   * For a Manekin / Manekina target: their element. A Traveler in the same
   * party always shares it, so other Traveler forms are left out.
   */
  manekinElement?: string | null;
};

const knownSource = (b: GoBuff): boolean => {
  if (b.sourceType === "character") return !!getEffectiveCharacterData(b.source);
  if (b.sourceType === "weapon") return !!getWeaponData(b.source);
  return !!getArtifactData(b.source);
};

const HEXEREI_BONUS_LABEL = "Stronger for Hexerei";
const SECRET_RITE_LABEL = "Stronger with 2+ Hexerei in party";

export const findSynergies = (target: string, hit: Hit, opts: SynergyOptions): CategoryResult[] => {
  const groups = new Map<Category, Map<string, Finding>>();
  const targetElement = (opts.manekinElement?.toLowerCase() as DamageElement | undefined) ?? elementOfCharacter(target);
  const receives = (r: BuffRequirement): boolean =>
    (!r.elements || (!!targetElement && r.elements.includes(targetElement))) &&
    (!r.weapons || r.weapons.includes(GO_WEAPON[String(getEffectiveCharacterData(target)?.weaponType)] ?? "")) &&
    (!r.hexerei || HEXEREI_CHARACTERS.has(target)) &&
    (!r.moonsign || MOONSIGN_CHARACTERS.has(target)) &&
    (!r.nightsoul || hasNightsoul(target)) &&
    (!r.characters || r.characters.includes(target));
  const targetIsTraveler = target.startsWith("Traveler (");
  const deferred: { b: GoBuff; c: Classified; own: boolean }[] = [];
  for (const b of ALL_BUFFS) {
    const own = b.sourceType === "character" && b.source === target;
    if (own) {
      // The target's own kit: self buffs, and their party buffs unless those
      // skip the source. Uses their real constellation when they're owned.
      if (opts.includeOwn === false || b.notSelf) continue;
      if ((b.constellation ?? 0) > (opts.constellationOf?.(target) ?? opts.maxConstellation)) continue;
    } else if (b.sourceType === "character") {
      if (b.self) continue; // someone else's self buff
      if (targetIsTraveler && b.source.startsWith("Traveler (")) continue; // one Traveler per party
      if (opts.manekinElement && b.source.startsWith("Traveler (") && b.source !== `Traveler (${opts.manekinElement})`)
        continue; // the Traveler matches the Manekin's element
      if (opts.ownedCharacters && !opts.ownedCharacters.has(b.source)) continue;
      const cons = opts.ownedCharacters ? (opts.constellationOf?.(b.source) ?? 0) : opts.maxConstellation;
      if ((b.constellation ?? 0) > cons) continue;
    }
    if (b.sourceType === "weapon") {
      if (!opts.includeWeapons) continue;
      if (opts.ownedWeapons && !opts.ownedWeapons.has(b.source)) continue;
    }
    if (b.sourceType === "artifact" && !opts.includeArtifacts) continue;
    // A weapon's own bonus only counts if the target can wield it.
    if (b.self && b.sourceType === "weapon" && getWeaponData(b.source)?.weaponType !== getEffectiveCharacterData(target)?.weaponType)
      continue;
    if (b.sourceType === "team") {
      if (opts.includeTeam === false) continue;
    } else if (!knownSource(b)) continue;
    if (b.requires && !receives(b.requires)) continue;
    // Field-bound teammate buffs: "off" needs the target off-field when it
    // hits (the source is on-field), "on" needs the target on-field.
    const offField = !!hit.offField && !ON_FIELD_ATTACKS.has(hit.attackType);
    if (!own && b.field === "off" && !offField) continue;
    if (!own && b.field === "on" && offField) continue;

    const classified = classify(b.stat, hit, b.variant);
    if (!classified.relevant) continue;
    // A bonus that needs Secret Rite says so on its own label.
    const c =
      b.secretRite === "required" ? { ...classified, label: `${classified.label} (needs 2+ Hexerei in party)` } : classified;
    // An unticked energy / utility kind still shows for a source that already
    // helps the hit's damage (decided once every buff has been seen).
    if ((c.category === "utility" || c.category === "energy") && !opts.utility.has(utilityKind(b.stat))) {
      deferred.push({ b, c, own });
      continue;
    }
    add(b, c, own);
    // EM also feeds the hit's Vaporize / Melt / Aggravate / Spread, even when
    // the hit already scales on it.
    if (b.stat === "eleMas" && c.category === "base" && hit.amplify && !hit.reactions?.length)
      add(b, { category: ADDITIVE.has(hit.amplify) ? "additive" : "amplify", label: c.label, relevant: true }, own);
  }
  const damageSources = new Set<string>();
  for (const [category, byKey] of groups)
    if (category !== "utility" && category !== "energy")
      for (const f of byKey.values()) damageSources.add(`${f.sourceType}|${f.source}`);
  for (const { b, c, own } of deferred) if (damageSources.has(`${b.sourceType}|${b.source}`)) add(b, c, own);

  function add(b: GoBuff, c: Classified, own: boolean) {
    let byKey = groups.get(c.category);
    if (!byKey) groups.set(c.category, (byKey = new Map()));
    const key = [b.sourceType, b.source, b.talent, b.self && !own ? "self" : ""].join("|");
    let finding = byKey.get(key);
    if (finding) {
      if (!finding.labels.includes(c.label)) finding.labels.push(c.label);
    } else {
      finding = {
        sourceType: b.sourceType,
        source: b.source,
        talent: b.talent,
        constellation: b.constellation,
        ...(b.self && !own ? { self: true } : {}),
        ...(own ? { own: true } : {}),
        labels: [c.label],
      };
      byKey.set(key, finding);
    }
    if (b.hexereiBonus && HEXEREI_CHARACTERS.has(target) && !finding.labels.includes(HEXEREI_BONUS_LABEL))
      finding.labels.push(HEXEREI_BONUS_LABEL);
    if (b.secretRite === "bonus" && !finding.labels.includes(SECRET_RITE_LABEL)) finding.labels.push(SECRET_RITE_LABEL);
    // A timed buff for the on-field character still counts for an off-field
    // hit if they got it before swapping out.
    if (b.field === "grant" && !own && hit.offField && !ON_FIELD_ATTACKS.has(hit.attackType) && !finding.labels.includes(GRANT_LABEL)) finding.labels.push(GRANT_LABEL);
  }
  const typeOrder: Record<SourceType, number> = { team: 0, character: 1, weapon: 2, artifact: 3, food: 4 };
  return CATEGORY_ORDER.filter((c) => groups.has(c)).map((category) => ({
    category,
    findings: [...groups.get(category)!.values()].sort(
      (a, b) =>
        Number(!!b.own) - Number(!!a.own) ||
        typeOrder[a.sourceType] - typeOrder[b.sourceType] ||
        (a.constellation ?? 0) - (b.constellation ?? 0) ||
        a.source.localeCompare(b.source),
    ),
  }));
};

// ---------------------------------------------------------------------------
// Grouping for display: one entry per source (a character, weapon, set or
// team bonus), its talents as parts. Used per category, or across categories
// for the "By teammate" view.
// ---------------------------------------------------------------------------

export type SourceEntry = {
  sourceType: SourceType;
  source: string;
  /** One per talent / effect, labels merged across categories. */
  parts: Finding[];
  categories: Category[];
  /** The target's own kit. */
  own?: boolean;
};

const TYPE_ORDER: Record<SourceType, number> = { team: 0, character: 1, weapon: 2, artifact: 3, food: 4 };
const TALENT_ORDER = ["kit", "auto", "skill", "burst", "passive1", "passive2", "passive3", "lockedPassive", "weapon", "set2", "set4"];
const talentRank = (f: Finding) => (f.constellation ?? 0) * 100 + Math.max(0, TALENT_ORDER.indexOf(f.talent));

const collect = (items: { category: Category; finding: Finding }[]): SourceEntry[] => {
  const bySource = new Map<string, SourceEntry & { byTalent: Map<string, Finding> }>();
  for (const { category, finding: f } of items) {
    const key = `${f.sourceType}|${f.source}`;
    let e = bySource.get(key);
    if (!e)
      bySource.set(
        key,
        (e = { sourceType: f.sourceType, source: f.source, parts: [], categories: [], byTalent: new Map(), ...(f.own ? { own: true } : {}) }),
      );
    if (!e.categories.includes(category)) e.categories.push(category);
    const partKey = `${f.talent}|${f.self ? "self" : ""}`;
    const part = e.byTalent.get(partKey);
    if (!part) {
      const copy = { ...f, labels: [...f.labels] };
      e.byTalent.set(partKey, copy);
      e.parts.push(copy);
      continue;
    }
    for (const l of f.labels) if (!part.labels.includes(l)) part.labels.push(l);
  }
  return [...bySource.values()].map(({ byTalent: _, ...e }) => ({
    ...e,
    parts: e.parts.sort((a, b) => talentRank(a) - talentRank(b)),
    categories: CATEGORY_ORDER.filter((c) => e.categories.includes(c)),
  }));
};

const minConstellation = (e: SourceEntry) => Math.min(...e.parts.map((p) => p.constellation ?? 0));

/** Every pool a source appears in, with its labels there (for "also" notes). */
export const poolsBySource = (results: CategoryResult[]): Map<string, { category: Category; labels: string[] }[]> => {
  const out = new Map<string, { category: Category; labels: string[] }[]>();
  for (const { category, findings } of results) {
    for (const f of findings) {
      const key = `${f.sourceType}|${f.source}`;
      const list = out.get(key) ?? [];
      let entry = list.find((x) => x.category === category);
      if (!entry) list.push((entry = { category, labels: [] }));
      for (const l of f.labels) if (!entry.labels.includes(l)) entry.labels.push(l);
      out.set(key, list);
    }
  }
  return out;
};

/** "By category": each category's findings merged into one entry per source. */
export const groupByCategory = (results: CategoryResult[]): { category: Category; entries: SourceEntry[] }[] =>
  results.map(({ category, findings }) => ({
    category,
    entries: collect(findings.map((finding) => ({ category, finding }))).sort(
      (a, b) =>
        Number(!!b.own) - Number(!!a.own) ||
        TYPE_ORDER[a.sourceType] - TYPE_ORDER[b.sourceType] ||
        minConstellation(a) - minConstellation(b) ||
        a.source.localeCompare(b.source),
    ),
  }));

/**
 * "By teammate": one entry per source across every category. Characters with
 * the most kinds of relevant buffs (then the most buffs) come first.
 */
export const groupBySource = (results: CategoryResult[]): Record<SourceType, SourceEntry[]> => {
  const entries = collect(results.flatMap(({ category, findings }) => findings.map((finding) => ({ category, finding }))));
  const labelCount = (e: SourceEntry) => e.parts.reduce((n, p) => n + p.labels.length, 0);
  entries.sort(
    (a, b) =>
      Number(!!b.own) - Number(!!a.own) ||
      b.categories.length - a.categories.length ||
      labelCount(b) - labelCount(a) ||
      minConstellation(a) - minConstellation(b) ||
      a.source.localeCompare(b.source),
  );
  const out: Record<SourceType, SourceEntry[]> = { team: [], character: [], weapon: [], artifact: [], food: [] };
  for (const e of entries) out[e.sourceType].push(e);
  return out;
};

// ---------------------------------------------------------------------------
// Source text (from genshin-db, or the Witch passive data)
// ---------------------------------------------------------------------------

const GO_TALENT_TO_DB: Record<string, string> = {
  auto: "combat1",
  skill: "combat2",
  burst: "combat3",
  passive1: "passive1",
  passive2: "passive2",
  passive3: "passive3",
};

export const talentTag = (ref: SourceRef): string => {
  if (ref.sourceType === "food") return "Food";
  if (ref.sourceType === "weapon") return ref.self ? "Wielder only" : "Weapon";
  if (ref.sourceType === "artifact")
    return `${ref.talent === "set2" ? "2-piece" : "4-piece"}${ref.self ? " · wearer only" : ""}`;
  if (ref.sourceType === "team")
    return ref.talent === "reaction" ? "Reaction effect" : ref.talent === "moonsign" ? "Team bonus" : "Resonance";
  const t = ref.talent;
  if (t.startsWith("constellation")) return `C${t.slice(-1)}`;
  if (t === "lockedPassive" && ref.source.startsWith("Traveler (")) return "Traveler passive";
  return (
    {
      auto: "Normal Attack",
      skill: "Skill",
      burst: "Burst",
      passive1: "A1 passive",
      passive2: "A4 passive",
      passive3: "Utility passive",
      lockedPassive: "Witch passive",
      kit: "Kit",
    } as Record<string, string>
  )[t] ?? t;
};

/** Source description, without genshin-db's **bold** markers. */
export const sourceText = (ref: SourceRef): { title: string; text: string } | null => {
  const t = rawSourceText(ref);
  return t ? { title: t.title.replace(/\*\*/g, ""), text: t.text.replace(/\*\*/g, "") } : null;
};

const rawSourceText = (ref: SourceRef): { title: string; text: string } | null => {
  if (ref.sourceType === "food") {
    const f = FOOD_BY_SOURCE.get(ref.source);
    return f
      ? {
          title: f.effect,
          text: `Party buff from any of: ${f.dishes.join(", ")}. Only one dish of this kind is active at a time.`,
        }
      : null;
  }
  if (ref.sourceType === "team") {
    const t = getTeamBonus(ref.source);
    return t ? { title: "Effect", text: t.description } : null;
  }
  if (ref.sourceType === "weapon") {
    const w = getWeaponData(ref.source);
    if (!w) return null;
    return { title: String(w.effectName ?? ref.source), text: stripHtml(String(w.r1?.description ?? w.description ?? "")) };
  }
  if (ref.sourceType === "artifact") {
    const a = getArtifactData(ref.source);
    if (!a) return null;
    const text = ref.talent === "set2" ? a.effect2Pc : a.effect4Pc;
    return text ? { title: ref.talent === "set2" ? "2-piece" : "4-piece", text: stripHtml(String(text)) } : null;
  }
  const t = ref.talent;
  if (t.startsWith("constellation")) {
    const c = getConstellationData(ref.source)?.[`c${t.slice(-1)}`];
    return c ? { title: String(c.name), text: stripHtml(String(c.description ?? "")) } : null;
  }
  if (t === "lockedPassive") {
    const w = getHexereiData(ref.source) ?? getRevelationData(ref.source) ?? getTravelerPassive(ref.source);
    return w ? { title: w.name, text: w.description } : null;
  }
  const dbKey = GO_TALENT_TO_DB[t];
  const talent = dbKey ? getTalentData(ref.source)?.[dbKey] : null;
  return talent ? { title: String(talent.name), text: stripHtml(String(talent.description ?? "")) } : null;
};

// ---------------------------------------------------------------------------
// Food
// ---------------------------------------------------------------------------


export type FoodFinding = {
  /** "ATK +372, CRIT Rate +12%" for the stats that help this hit. */
  effect: string;
  labels: string[];
  /** The pool each label lands in. */
  categories: Category[];
  dishes: string[];
};

// Food findings by their card name, for the expanded text.
const FOOD_BY_SOURCE = new Map<string, FoodFinding>();
const foodSourceName = (f: FoodFinding) => (f.dishes.length > 1 ? `${f.dishes[0]} +${f.dishes.length - 1} more` : f.dishes[0]);

/** Adds food to the results as sources, each stat in its own pool. */
export const withFood = (results: CategoryResult[], foods: FoodFinding[]): CategoryResult[] => {
  const byCategory = new Map(results.map((r) => [r.category, [...r.findings]]));
  for (const f of foods) {
    const source = foodSourceName(f);
    FOOD_BY_SOURCE.set(source, f);
    const labelsByCategory = new Map<Category, string[]>();
    f.labels.forEach((l, i) => labelsByCategory.set(f.categories[i], [...(labelsByCategory.get(f.categories[i]) ?? []), l]));
    for (const [category, labels] of labelsByCategory) {
      const list = byCategory.get(category) ?? [];
      list.push({ sourceType: "food", source, talent: "food", constellation: null, labels });
      byCategory.set(category, list);
    }
  }
  return CATEGORY_ORDER.filter((c) => byCategory.has(c)).map((category) => ({ category, findings: byCategory.get(category)! }));
};

/**
 * Dishes whose party buff helps this hit, grouped by identical effect, strongest
 * first. An effect is dropped when another gives every one of its stats at
 * least as high (ATK +274 next to ATK +384 & CRIT Rate +14%).
 */
export const findFoodBuffs = (hit: Hit, utility: ReadonlySet<string>): FoodFinding[] => {
  type Entry = FoodFinding & { score: number; values: Map<string, number> };
  const byEffect = new Map<string, Entry>();
  for (const f of getFoods()) {
    const parts: { label: string; text: string; value: number; category: Category }[] = [];
    for (const e of f.effects) {
      const c = classify(e.stat, hit);
      if (!c.relevant || ((c.category === "utility" || c.category === "energy") && !utility.has(utilityKind(e.stat))))
        continue;
      const label = e.stat === "atk" || e.stat === "def" ? STAT_LABEL[e.stat as ScalingStat] : c.label;
      parts.push({ label, text: `${label.replace(/%$/, "")} +${e.value}${e.pct ? "%" : ""}`, value: e.value, category: c.category });
    }
    if (!parts.length) continue;
    const effect = parts.map((p) => p.text).join(", ");
    let entry = byEffect.get(effect);
    if (!entry)
      byEffect.set(
        effect,
        (entry = {
          effect,
          labels: parts.map((p) => p.label),
          categories: parts.map((p) => p.category),
          dishes: [],
          score: 0,
          values: new Map(parts.map((p) => [p.label, p.value])),
        }),
      );
    entry.dishes.push(f.name);
    entry.score = parts.length * 1000 + parts.reduce((n, p) => n + p.value, 0);
  }
  const entries = [...byEffect.values()];
  const beats = (a: Entry, b: Entry) =>
    a !== b && [...b.values].every(([label, v]) => (a.values.get(label) ?? -Infinity) >= v);
  return entries
    .filter((e) => !entries.some((other) => beats(other, e) && (!beats(e, other) || other.score > e.score)))
    .sort((a, b) => b.score - a.score)
    .map(({ score: _, values: __, ...e }) => e);
};

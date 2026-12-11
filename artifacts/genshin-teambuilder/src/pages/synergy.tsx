import * as React from "react";
import { SiteFooter } from "@/components/SiteFooter";
import { ChevronDown, Droplet, Flame, Gem, Leaf, Moon, Snowflake, UtensilsCrossed, Wind, X, Zap, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RichPickerDialog } from "@/components/RichPickerDialog";
import { AddToTeamMenu } from "@/components/AddToTeamMenu";
import { cn } from "@/lib/utils";
import {
  ELEMENT_COLORS,
  getArtifactIcon,
  getCharacterIcon,
  getCharacterNames,
  getWeaponIcon,
} from "@/lib/genshin";
import { getCharacterConstellation, useInventory } from "@/lib/inventory";
import { UTILITY_KINDS, DEFAULT_UTILITY, findFoodBuffs, AMPLIFY_OPTIONS, type AmplifyReaction, reactionLabel,
  ATTACK_TYPES,
  ATTACK_TYPE_LABEL,
  ON_FIELD_ATTACKS,
  CATEGORY_INFO,
  DAMAGE_ELEMENTS,
  ELEMENT_LABEL,
  GO_SOURCE,
  STAT_LABEL,
  type AttackType,
  type DamageElement,
  type Finding,
  type SourceEntry,
  type SourceType,
  type Hit,
  findSynergies,
  groupByCategory,
  poolsBySource,
  enablerNote,
  withFood,
  type Category,
  groupBySource,
  getCharacterElement,
  getHits,
  getTeamBonus,
  sourceText,
  talentTag,
} from "@/lib/synergy";
import { MANEKIN_ELEMENTS, isManekin } from "@/lib/manekin";
import { MOONSIGN_CHARACTERS } from "@/lib/resonance";

const mondstadtBackground = `${import.meta.env.BASE_URL}images/mondstadt-aerial.jpg`;
const STORAGE_KEY = "genshin-teambuilder.synergy.v1";

type Saved = {
  target: string | null;
  hitId: string | null;
  includeWeapons: boolean;
  includeArtifacts: boolean;
  /** Energy / utility buff kinds to show (see UTILITY_KINDS). */
  utility: string[];
  /** Old on/off switch for all utility buffs; read once to seed `utility`. */
  showUtility?: boolean;
  includeTeam: boolean;
  /** Pool view: show teammates' buffs, and food. */
  includeCharacters: boolean;
  includeFood: boolean;
  /** Show what the target's own kit gives them. */
  includeOwn: boolean;
  /** Results grouped by damage-formula pool, or by teammate / source. */
  view: "category" | "source";
  maxConstellation: number;
  ownedOnly: boolean;
  /** Element for a Manekin / Manekina target (follows the Traveler in game). */
  manekinElement: string;
  /** Element icons at the top: show only teammates of these elements (empty = all). */
  elements: DamageElement[];
  /** Result cards the user has collapsed (pool or section keys). */
  collapsed: string[];
};

const DEFAULTS: Saved = {
  target: null,
  hitId: null,
  includeWeapons: true,
  includeArtifacts: true,
  utility: DEFAULT_UTILITY,
  includeTeam: true,
  includeCharacters: true,
  includeFood: true,
  includeOwn: true,
  view: "category",
  maxConstellation: 0,
  ownedOnly: false,
  manekinElement: "Anemo",
  elements: [],
  collapsed: [],
};

const loadSaved = (): Saved => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<Saved>;
    // Older saves had one switch for all utility buffs.
    if (!Array.isArray(parsed.utility))
      parsed.utility = parsed.showUtility ? UTILITY_KINDS.map((k) => k.id) : DEFAULT_UTILITY;
    delete parsed.showUtility;
    return { ...DEFAULTS, ...parsed };
  } catch {
    return DEFAULTS;
  }
};

const elementColor = (el: DamageElement): string =>
  el === "physical" ? "#B8B8B8" : ELEMENT_COLORS[ELEMENT_LABEL[el]] ?? "#B8B8B8";

/** Element filter buttons, in the game's usual order. */
const ELEMENT_FILTERS: { el: DamageElement; Icon: LucideIcon }[] = [
  { el: "pyro", Icon: Flame },
  { el: "hydro", Icon: Droplet },
  { el: "anemo", Icon: Wind },
  { el: "electro", Icon: Zap },
  { el: "dendro", Icon: Leaf },
  { el: "cryo", Icon: Snowflake },
  { el: "geo", Icon: Gem },
];

function ElementFilter({ value, onChange }: { value: DamageElement[]; onChange: (v: DamageElement[]) => void }) {
  const on = new Set(value);
  return (
    <div className="flex flex-wrap items-center justify-center gap-1.5 md:shrink-0 md:flex-nowrap md:justify-end" role="group" aria-label="Filter teammates by element" data-testid="synergy-element-filter">
      {ELEMENT_FILTERS.map(({ el, Icon }) => {
        const active = on.has(el);
        const color = elementColor(el);
        return (
          <button
            key={el}
            type="button"
            aria-pressed={active}
            aria-label={ELEMENT_LABEL[el]}
            title={`${ELEMENT_LABEL[el]} teammates only`}
            onClick={() => onChange(active ? value.filter((e) => e !== el) : [...value, el])}
            className={cn(
              "flex h-10 w-10 items-center justify-center rounded-full border-2 transition",
              active ? "scale-105 shadow-md" : "border-transparent bg-muted/30 opacity-70 hover:opacity-100",
            )}
            style={active ? { borderColor: color, backgroundColor: `${color}33` } : undefined}
            data-testid={`synergy-element-${el}`}
          >
            <Icon className="h-5 w-5" style={{ color }} />
          </button>
        );
      })}
      {value.length > 0 && (
        <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={() => onChange([])} data-testid="synergy-element-clear">
          <X className="mr-1 h-3.5 w-3.5" />
          Clear
        </Button>
      )}
    </div>
  );
}

const hitLabel = (h: Hit) =>
  `${h.talentName} · ${h.label} (${h.triggered ? "Level + Elemental Mastery" : h.scalings.map((s) => STAT_LABEL[s]).join(" + ")})`;

function SourceIcon({ f }: { f: { sourceType: SourceType; source: string } }) {
  if (f.sourceType === "food")
    return (
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted/40" aria-hidden>
        <UtensilsCrossed className="h-5 w-5 text-amber-300" />
      </div>
    );
  if (f.sourceType === "team") {
    const t = getTeamBonus(f.source);
    const Icon = t?.id === "moonsign" ? Moon : Zap;
    return (
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted/40" aria-hidden>
        <Icon className="h-5 w-5" style={{ color: t?.color }} />
      </div>
    );
  }
  const src =
    f.sourceType === "character"
      ? getCharacterIcon(f.source)
      : f.sourceType === "weapon"
        ? getWeaponIcon(f.source)
        : getArtifactIcon(f.source);
  return src ? (
    <img
      src={src}
      alt=""
      loading="lazy"
      className="h-9 w-9 shrink-0 rounded-md bg-muted/40 object-contain"
    />
  ) : (
    <div className="h-9 w-9 shrink-0 rounded-md bg-muted/40" aria-hidden />
  );
}

/** For a team bonus: what the party needs, and whether the target counts. */
const teamNeeds = (f: { sourceType: SourceType; source: string }, target: string | null, targetElement: DamageElement | null): string | null => {
  if (f.sourceType !== "team") return null;
  const t = getTeamBonus(f.source);
  if (!t) return null;
  const counts =
    (t.element && t.element === targetElement) || (t.id === "moonsign" && target && MOONSIGN_CHARACTERS.has(target));
  // Reaction effects need one of each element; the target can be one of them.
  if (t.elements && targetElement && t.elements.includes(targetElement))
    return `Needs ${t.needs} (this character covers ${ELEMENT_LABEL[targetElement]})`;
  return `Needs ${t.needs}${counts ? " (this character counts as one)" : ""}`;
};

function SourceRow({
  entry,
  target,
  needs,
  showCategories,
  also,
}: {
  entry: SourceEntry;
  target: string | null;
  needs?: string | null;
  showCategories?: boolean;
  /** What this source also gives in other pools (pool view). */
  also?: { category: Category; labels: string[] }[];
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <li className="rounded-md border border-border/50 bg-background/40">
      <div className="flex items-start">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex min-w-0 flex-1 items-start gap-3 p-2 text-left"
        aria-expanded={open}
        data-testid={`source-${entry.source}`}
      >
        <SourceIcon f={entry} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-medium">{entry.source}</span>
            {entry.own && (
              <Badge className="shrink-0 px-1.5 py-0 text-[10px]" title="From this character's own kit: already in the pool before any teammate.">
                Own kit
              </Badge>
            )}
          </div>
          {showCategories && (
            <p className="text-[11px] text-muted-foreground">
              {entry.categories.map((c) => CATEGORY_INFO[c].title).join(" · ")}
            </p>
          )}
          <div className="mt-1 space-y-1">
            {entry.parts.map((part) => (
              <div key={`${part.talent}|${part.self ? "self" : ""}`} className="flex flex-wrap items-center gap-1">
                <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                  {talentTag(part)}
                </Badge>
                {part.labels.map((l) => (
                  <Badge key={l} variant="secondary" className="max-w-full whitespace-normal break-words text-left text-[11px] px-1.5 py-0 font-normal">
                    {l}
                  </Badge>
                ))}
              </div>
            ))}
          </div>
          {also && also.length > 0 && (
            <p
              className="mt-1 text-[11px] text-muted-foreground/70"
              title="Also helps this hit in other pools, so it's worth more than this card alone shows."
              data-testid="source-also"
            >
              <span className="font-medium">Also:</span>{" "}
              {also.map((a) => `${CATEGORY_INFO[a.category].title} · ${a.labels.join(", ")}`).join("  |  ")}
            </p>
          )}
          {needs && <p className="mt-1 text-[11px] text-muted-foreground">{needs}</p>}
        </div>
        <ChevronDown
          className={cn("mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </button>
      {!entry.own && (entry.sourceType === "character" || entry.sourceType === "weapon" || entry.sourceType === "artifact") && (
        <div className="py-1.5 pr-1.5">
          <AddToTeamMenu kind={entry.sourceType} name={entry.source} target={target} />
        </div>
      )}
      </div>
      {open && (
        <div className="space-y-2 border-t border-border/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground whitespace-pre-line">
          {entry.parts.map((part) => {
            const text = sourceText(part);
            return (
              <div key={`${part.talent}|${part.self ? "self" : ""}`}>
                <div className="mb-0.5 font-medium text-foreground">
                  {entry.parts.length > 1 || part.sourceType === "character"
                    ? `${talentTag(part)}${text ? ` · ${text.title}` : ""}`
                    : text?.title}
                </div>
                {text ? text.text : "No description available."}
              </div>
            );
          })}
        </div>
      )}
    </li>
  );
}

const SOURCE_SECTIONS: { type: SourceType; title: string; hint: string }[] = [
  { type: "character", title: "Teammates", hint: "Characters with the most kinds of buffs for this hit come first." },
  { type: "team", title: "Team bonuses", hint: "Elemental Resonance and Moonsign." },
  { type: "weapon", title: "Weapons", hint: "Party buffs from a teammate's weapon, and \"wielder only\" bonuses if this character equips it." },
  { type: "artifact", title: "Artifact sets", hint: "Party buffs from a teammate's set, and \"wearer only\" bonuses if this character wears it." },
];

function ResultCard({
  title,
  hint,
  count,
  open,
  onToggle,
  testId,
  children,
}: {
  title: string;
  hint: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="bg-card border-card-border shadow-lg">
      <CardHeader className="p-0">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className={cn("flex w-full items-center justify-between gap-3 rounded-xl p-6 text-left", open && "pb-3")}
          data-testid={testId}
        >
          <CardTitle className="text-lg" title={hint}>
            {title}
          </CardTitle>
          <span className="flex items-center gap-2 text-xs font-normal text-muted-foreground">
            {count} source{count === 1 ? "" : "s"}
            <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
          </span>
        </button>
      </CardHeader>
      {open && (
        <CardContent>
          <ul className="grid grid-cols-[minmax(0,1fr)] items-start gap-2 md:grid-cols-2">{children}</ul>
        </CardContent>
      )}
    </Card>
  );
}

export default function Synergy() {
  const [saved, setSaved] = React.useState<Saved>(loadSaved);
  const update = (patch: Partial<Saved>) => setSaved((s) => ({ ...s, ...patch }));
  // "Find buffs" from a team slot opens this page with ?target=<character>.
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const target = params.get("target");
    if (!target) return;
    if (getCharacterNames().includes(target)) update({ target, hitId: null });
    params.delete("target");
    const rest = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  React.useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      // storage unavailable: settings just won't persist
    }
  }, [saved]);

  const { ownedChars, ownedWeapons } = useInventory();
  const hasInventory = ownedChars.size > 0;
  const ownedOnly = saved.ownedOnly && hasInventory;

  const characterOptions = React.useMemo(() => getCharacterNames(), []);
  const targetIsManekin = isManekin(saved.target);
  const hits = React.useMemo(
    () =>
      saved.target
        ? getHits(saved.target, targetIsManekin ? (saved.manekinElement.toLowerCase() as DamageElement) : null)
        : [],
    [saved.target, targetIsManekin, saved.manekinElement],
  );
  // The target's own element, for "counts toward the resonance" notes.
  const targetElement: DamageElement | null = saved.target
    ? targetIsManekin
      ? (saved.manekinElement.toLowerCase() as DamageElement)
      : getCharacterElement(saved.target)
    : null;
  const baseHit = hits.find((h) => h.id === saved.hitId) ?? hits[0] ?? null;

  // Per-hit overrides for edge cases (infusions, kits that relabel attacks).
  const [elementOverride, setElementOverride] = React.useState<DamageElement | null>(null);
  const [typeOverride, setTypeOverride] = React.useState<AttackType | null>(null);
  const [amplify, setAmplify] = React.useState<AmplifyReaction | null>(null);
  const [offField, setOffField] = React.useState(false);
  React.useEffect(() => {
    setElementOverride(null);
    setTypeOverride(null);
    setAmplify(null);
    setOffField(false);
  }, [saved.target, baseHit?.id, saved.manekinElement]);
  React.useEffect(() => setAmplify(null), [elementOverride]);

  const hit: Hit | null = baseHit
    ? {
        ...baseHit,
        element: elementOverride ?? baseHit.element,
        attackType: typeOverride ?? baseHit.attackType,
        amplify,
        offField,
      }
    : null;
  // Normal, Charged and Plunging Attacks always land on-field.
  const canBeOffField = !!hit && !ON_FIELD_ATTACKS.has(hit.attackType);
  const amplifyOptions = hit && !hit.reactions?.length ? (AMPLIFY_OPTIONS[hit.element] ?? []) : [];

  const utilitySet = React.useMemo(() => new Set(saved.utility), [saved.utility]);
  const results = React.useMemo(
    () =>
      saved.target && hit
        ? findSynergies(saved.target, hit, {
            includeWeapons: saved.includeWeapons,
            includeArtifacts: saved.includeArtifacts,
            utility: utilitySet,
            includeTeam: saved.includeTeam,
            includeOwn: saved.includeOwn,
            maxConstellation: saved.maxConstellation,
            ownedCharacters: ownedOnly ? ownedChars : null,
            ownedWeapons: ownedOnly && ownedWeapons.size > 0 ? ownedWeapons : null,
            constellationOf: getCharacterConstellation,
            manekinElement: targetIsManekin ? saved.manekinElement : null,
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saved, targetIsManekin, hit?.id, hit?.element, hit?.attackType, hit?.amplify, hit?.offField, ownedOnly, ownedChars, ownedWeapons],
  );

  const foods = React.useMemo(
    () => (saved.target && hit ? findFoodBuffs(hit, utilitySet) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saved.target, utilitySet, hit?.id, hit?.element, hit?.attackType, hit?.amplify],
  );

  // Pool view: every source type, each switchable. Teammate view: characters only.
  // Element icons: only teammates of those elements (plus the target's own
  // kit); weapons, artifacts, food and team bonuses are hidden while on.
  const elementSet = React.useMemo(() => new Set(saved.elements), [saved.elements]);
  const elementFiltering = elementSet.size > 0;
  const shown = React.useMemo(() => {
    const byElement = (f: Finding) => {
      if (!elementFiltering) return true;
      if (f.sourceType !== "character") return false;
      if (f.own) return true;
      const el = getCharacterElement(f.source);
      return el !== null && elementSet.has(el);
    };
    if (saved.view === "source")
      return results
        .map((r) => ({ ...r, findings: r.findings.filter((f) => f.sourceType === "character" && byElement(f)) }))
        .filter((r) => r.findings.length);
    const all = saved.includeFood && !elementFiltering ? withFood(results, foods) : results;
    return all
      .map((r) => ({
        ...r,
        findings: r.findings.filter(
          (f) => (f.sourceType !== "character" || f.own || saved.includeCharacters || elementFiltering) && byElement(f),
        ),
      }))
      .filter((r) => r.findings.length);
  }, [results, foods, saved.view, saved.includeFood, saved.includeCharacters, elementSet, elementFiltering]);

  const collapsed = React.useMemo(() => new Set(saved.collapsed), [saved.collapsed]);
  const toggleCard = (key: string) =>
    update({ collapsed: collapsed.has(key) ? saved.collapsed.filter((k) => k !== key) : [...saved.collapsed, key] });
  // Keys of the cards on screen, for Collapse all / Expand all.
  const cardKeys =
    saved.view === "category"
      ? shown.map((r) => r.category as string)
      : shown.some((r) => r.findings.length)
        ? ["source:character"]
        : [];
  const allCollapsed = cardKeys.length > 0 && cardKeys.every((k) => collapsed.has(k));

  return (
    <div className="relative isolate min-h-[100dvh] w-full overflow-hidden p-4 md:p-8">
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 -z-10 bg-cover bg-center"
        style={{
          backgroundImage: `linear-gradient(180deg, rgba(8, 12, 24, 0.82) 0%, rgba(8, 12, 24, 0.92) 46%, rgba(8, 12, 24, 0.97) 100%), url(${mondstadtBackground})`,
        }}
      />
      <div className="max-w-[1200px] mx-auto">
        <header className="mb-6 flex flex-col md:flex-row md:items-end md:justify-between gap-4">
          <div className="text-center md:text-left">
            <h1 className="text-3xl md:text-4xl font-bold text-primary mb-2 tracking-tight">
              Synergy Finder
            </h1>
            <p className="text-muted-foreground text-sm md:text-base">
              Find what buffs a character's hit.
            </p>
          </div>
          <ElementFilter value={saved.elements} onChange={(elements) => update({ elements })} />
        </header>

        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-6">
            <Card className="bg-card border-card-border shadow-lg">
              <CardHeader>
                <CardTitle className="text-lg">Character</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <RichPickerDialog
                  kind="character"
                  options={characterOptions}
                  value={saved.target}
                  onChange={(v) => update({ target: v, hitId: null })}
                  placeholder="Choose a character"
                  testId="synergy-target"
                />
                {saved.target && <AddToTeamMenu kind="character" name={saved.target} target={saved.target} variant="button" />}
                {targetIsManekin && (
                  <div className="space-y-1.5">
                    <Label>Manekin element</Label>
                    <Select value={saved.manekinElement} onValueChange={(v) => update({ manekinElement: v })}>
                      <SelectTrigger data-testid="synergy-manekin-element">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {MANEKIN_ELEMENTS.map((el) => (
                          <SelectItem key={el} value={el}>
                            {el}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {saved.target && hits.length === 0 && (
                  <p className="text-xs text-muted-foreground">No damage scalings found for this character.</p>
                )}
                {hit && baseHit && (
                  <>
                    <div className="space-y-1.5">
                      <Label>Hit to build around</Label>
                      <Select value={baseHit.id} onValueChange={(v) => update({ hitId: v })}>
                        <SelectTrigger data-testid="synergy-hit">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="max-h-80">
                          {hits.map((h) => (
                            <SelectItem key={h.id} value={h.id}>
                              {hitLabel(h)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {!hit.triggered && (
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label>Counts as</Label>
                        <Select
                          value={hit.attackType}
                          onValueChange={(v) => setTypeOverride(v as AttackType)}
                        >
                          <SelectTrigger data-testid="synergy-attack-type">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {ATTACK_TYPES.map((t) => (
                              <SelectItem key={t} value={t}>
                                {ATTACK_TYPE_LABEL[t]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label>Element</Label>
                        <Select
                          value={hit.element}
                          onValueChange={(v) => setElementOverride(v as DamageElement)}
                        >
                          <SelectTrigger data-testid="synergy-element">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {DAMAGE_ELEMENTS.map((e) => (
                              <SelectItem key={e} value={e}>
                                {ELEMENT_LABEL[e]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    )}
                    {amplifyOptions.length > 0 && (
                      <div className="space-y-1.5">
                        <Label>Reaction</Label>
                        <Select value={hit.amplify ?? "none"} onValueChange={(v) => setAmplify(v === "none" ? null : (v as AmplifyReaction))}>
                          <SelectTrigger data-testid="synergy-amplify">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">None</SelectItem>
                            {amplifyOptions.map((r) => (
                              <SelectItem key={r} value={r}>
                                {reactionLabel(r)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    {canBeOffField && (
                      <div className="flex items-center justify-between gap-3">
                        <Label htmlFor="synergy-off-field" title="e.g. Oz, Pyronado, Rain Swords">
                          Lands while off-field
                        </Label>
                        <Switch
                          id="synergy-off-field"
                          checked={offField}
                          onCheckedChange={setOffField}
                          data-testid="synergy-off-field"
                        />
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      {hit.triggered && <Badge variant="secondary">Scales on level + Elemental Mastery</Badge>}
                      {hit.scalings.map((s) => (
                        <Badge key={s} variant="secondary">
                          Scales on {STAT_LABEL[s]}
                          {s === "eleMas" && hit.amplify ? ` + ${reactionLabel(hit.amplify)}` : ""}
                        </Badge>
                      ))}
                      {hit.amplify && !hit.scalings.includes("eleMas") && (
                        <Badge variant="secondary" data-testid="synergy-amplify-scaling">
                          Scales on Elemental Mastery ({reactionLabel(hit.amplify)})
                        </Badge>
                      )}
                      <Badge
                        variant="outline"
                        style={{ borderColor: elementColor(hit.element), color: elementColor(hit.element) }}
                      >
                        {ELEMENT_LABEL[hit.element]}
                      </Badge>
                      {!hit.triggered && <Badge variant="outline">{ATTACK_TYPE_LABEL[hit.attackType]}</Badge>}
                      {hit.reactions?.map((r) => (
                        <Badge key={r} variant="secondary" title="This hit deals reaction DMG: it uses that reaction's bonuses, CRIT and EM, not Elemental or talent DMG%.">
                          {reactionLabel(r)} DMG
                        </Badge>
                      ))}
                      {hit.infused && !elementOverride && (
                        <Badge variant="secondary" title="Their kit infuses this attack (e.g. during their Skill or Burst). Set Element to Physical if you're not using it.">
                          Kit infusion
                        </Badge>
                      )}
                    </div>
                    {[...new Set(hit.reactions ?? [])].map((r) => {
                      const note = enablerNote(r, saved.target);
                      return note ? (
                        <p key={r} className="text-[11px] text-amber-400" data-testid="synergy-enabler">
                          {note}
                        </p>
                      ) : null;
                    })}
                  </>
                )}
              </CardContent>
            </Card>

            <Card className="bg-card border-card-border shadow-lg">
              <CardHeader>
                <CardTitle className="text-lg">Filters</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <Label>Teammate constellations</Label>
                  <Select
                    value={String(saved.maxConstellation)}
                    onValueChange={(v) => update({ maxConstellation: Number(v) })}
                    disabled={ownedOnly}
                  >
                    <SelectTrigger data-testid="synergy-constellation">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[0, 1, 2, 3, 4, 5, 6].map((c) => (
                        <SelectItem key={c} value={String(c)}>
                          {c === 0 ? "C0 only" : `Up to C${c}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {[
                  {
                    id: "owned",
                    label: "Only my inventory",
                    hint: hasInventory ? null : "Mark characters in My Inventory first.",
                    checked: ownedOnly,
                    disabled: !hasInventory,
                    set: (v: boolean) => update({ ownedOnly: v }),
                  },
                  {
                    id: "own",
                    label: "Own kit",
                    hint: null,
                    checked: saved.includeOwn,
                    set: (v: boolean) => update({ includeOwn: v }),
                  },
                ].map((s) => (
                  <div key={s.id} className="flex items-start justify-between gap-3">
                    <div>
                      <Label htmlFor={`synergy-${s.id}`}>{s.label}</Label>
                      {s.hint && <p className="text-[11px] text-muted-foreground">{s.hint}</p>}
                    </div>
                    <Switch
                      id={`synergy-${s.id}`}
                      checked={s.checked}
                      disabled={s.disabled}
                      onCheckedChange={s.set}
                    />
                  </div>
                ))}
                <UtilityChecklist value={saved.utility} onChange={(utility) => update({ utility })} />
              </CardContent>
            </Card>
          </div>

          <div className="min-w-0 space-y-4" data-testid="synergy-results">
            {saved.target && results.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2">
              {elementFiltering ? (
                <span className="text-xs text-muted-foreground" data-testid="synergy-element-note">
                  {saved.elements.map((e) => ELEMENT_LABEL[e]).join(", ")} teammates only
                </span>
              ) : saved.view === "category" ? (
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show sources">
                  <span className="text-xs text-muted-foreground">Show</span>
                  {(
                    [
                      ["includeCharacters", "Characters"],
                      ["includeWeapons", "Weapons"],
                      ["includeArtifacts", "Artifacts"],
                      ["includeFood", "Food"],
                      ["includeTeam", "Team bonuses"],
                    ] as const
                  ).map(([k, label]) => (
                    <Button
                      key={k}
                      size="sm"
                      variant={saved[k] ? "secondary" : "ghost"}
                      className={cn("h-7 px-2 text-xs", !saved[k] && "text-muted-foreground line-through")}
                      aria-pressed={saved[k]}
                      onClick={() => update({ [k]: !saved[k] })}
                      data-testid={`synergy-show-${k}`}
                      title={
                        k === "includeTeam"
                          ? "Elemental Resonance, Moonsign and reaction effects like Superconduct"
                          : k === "includeCharacters"
                            ? "Teammates' buffs (this character's own kit stays)"
                            : undefined
                      }
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              ) : (
                <span className="text-xs text-muted-foreground">Characters only</span>
              )}
              <div className="flex items-center gap-2" role="group" aria-label="Group results">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() =>
                    update({
                      collapsed: allCollapsed
                        ? saved.collapsed.filter((k) => !cardKeys.includes(k))
                        : [...new Set([...saved.collapsed, ...cardKeys])],
                    })
                  }
                  data-testid="synergy-collapse-all"
                >
                  {allCollapsed ? "Expand all" : "Collapse all"}
                </Button>
                <span className="text-xs text-muted-foreground">Group by</span>
                {(
                  [
                    ["category", "Formula pool"],
                    ["source", "Teammate"],
                  ] as const
                ).map(([v, label]) => (
                  <Button
                    key={v}
                    size="sm"
                    variant={saved.view === v ? "default" : "outline"}
                    aria-pressed={saved.view === v}
                    onClick={() => update({ view: v })}
                    data-testid={`synergy-view-${v}`}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              </div>
            )}
            {!saved.target && (
              <Card className="bg-card/80 border-card-border">
                <CardContent className="py-10 text-center text-muted-foreground">
                  Choose a character to see what buffs them.
                </CardContent>
              </Card>
            )}
            {saved.target && hit && shown.length === 0 && (
              <Card className="bg-card/80 border-card-border">
                <CardContent className="py-10 text-center text-muted-foreground">
                  No matching buffs with the current filters.
                </CardContent>
              </Card>
            )}
            {saved.view === "category"
              ? (() => {
                  const pools = poolsBySource(shown);
                  return groupByCategory(shown).map(({ category, entries }) => (
                  <ResultCard
                    key={category}
                    title={CATEGORY_INFO[category].title}
                    hint={CATEGORY_INFO[category].hint}
                    count={entries.length}
                    open={!collapsed.has(category)}
                    onToggle={() => toggleCard(category)}
                    testId={`synergy-card-${category}`}
                  >
                    {entries.map((e) => (
                      <SourceRow
                        key={`${e.sourceType}|${e.source}`}
                        entry={e}
                        target={saved.target}
                        needs={teamNeeds(e, saved.target, targetElement)}
                        also={(pools.get(`${e.sourceType}|${e.source}`) ?? []).filter((p) => p.category !== category)}
                      />
                    ))}
                  </ResultCard>
                  ));
                })()
              : (() => {
                  const bySource = groupBySource(shown);
                  return SOURCE_SECTIONS.filter((sec) => bySource[sec.type].length).map((sec) => (
                    <ResultCard
                      key={sec.type}
                      title={sec.title}
                      hint={sec.hint}
                      count={bySource[sec.type].length}
                      open={!collapsed.has(`source:${sec.type}`)}
                      onToggle={() => toggleCard(`source:${sec.type}`)}
                      testId={`synergy-card-source-${sec.type}`}
                    >
                      {bySource[sec.type].map((e) => (
                        <SourceRow
                          key={`${e.sourceType}|${e.source}`}
                          entry={e}
                          target={saved.target}
                          needs={teamNeeds(e, saved.target, targetElement)}
                          showCategories
                        />
                      ))}
                    </ResultCard>
                  ));
                })()}
            <p className="text-[11px] text-muted-foreground">
              Buff data:{" "}
              <a className="underline" href={GO_SOURCE.repo} target="_blank" rel="noreferrer">
                Genshin Optimizer
              </a>{" "}
              (MIT), {GO_SOURCE.commit.slice(0, 7)}, {GO_SOURCE.commitDate.slice(0, 10)}
            </p>
          </div>
        </div>
        <SiteFooter />
      </div>
    </div>
  );
}

/** Expandable checklist of energy / utility buff kinds. */
function UtilityChecklist({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [open, setOpen] = React.useState(false);
  const on = new Set(value);
  const toggle = (id: string, checked: boolean) =>
    onChange(UTILITY_KINDS.map((k) => k.id).filter((k) => (k === id ? checked : on.has(k))));
  const summary =
    on.size === 0
      ? "None shown"
      : on.size === UTILITY_KINDS.length
        ? "All shown"
        : UTILITY_KINDS.filter((k) => on.has(k.id))
            .map((k) => k.label)
            .join(", ");
  return (
    <div className="space-y-2" data-testid="synergy-utility">
      <button
        type="button"
        className="flex w-full items-start justify-between gap-3 text-left"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <div className="min-w-0">
          <Label className="cursor-pointer">Energy & utility buffs</Label>
          <p className="truncate text-[11px] text-muted-foreground">{summary}</p>
        </div>
        <ChevronDown className={cn("mt-0.5 h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="space-y-1.5 rounded-md border border-border/60 p-2">
          <div className="flex gap-2 text-[11px]">
            <button type="button" className="text-primary hover:underline" onClick={() => onChange(UTILITY_KINDS.map((k) => k.id))}>
              All
            </button>
            <button type="button" className="text-primary hover:underline" onClick={() => onChange([])}>
              None
            </button>
          </div>
          {UTILITY_KINDS.map((k) => (
            <label key={k.id} className="flex cursor-pointer items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={on.has(k.id)}
                onCheckedChange={(v) => toggle(k.id, v === true)}
                data-testid={`synergy-utility-${k.id}`}
              />
              <span>
                {k.label}
                {"hint" in k && <span className="block text-[11px] text-muted-foreground">{k.hint}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

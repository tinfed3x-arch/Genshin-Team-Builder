import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { getWeaponData } from "@/lib/genshin";
import {
  characterWeaponType,
  equipArtifact,
  equipWeapon,
  firstEmptySlot,
  putCharacter,
  slotIndexOf,
  slotWeaponType,
  useCurrentTeam,
  weaponType,
} from "@/lib/currentTeam";

type Item = { key: string; label: string; note?: string; run?: () => void };

/**
 * Puts a Synergy Finder result into the current team: a teammate into a
 * slot, or a weapon / artifact set onto someone in the team (the character
 * being searched for comes first).
 */
export function AddToTeamMenu({
  kind,
  name,
  target,
  variant = "icon",
}: {
  kind: "character" | "weapon" | "artifact";
  name: string;
  /** The character the Synergy Finder is looking at. */
  target: string | null;
  variant?: "icon" | "button";
}) {
  const team = useCurrentTeam();
  const { toast } = useToast();
  const done = (title: string) => toast({ title, description: "Open the Team tab to see it." });
  const slotLabel = (i: number) => `Slot ${i + 1}`;

  const items: Item[] = [];
  let heading = "Add to team";
  const empty = firstEmptySlot(team);

  if (kind === "character") {
    const at = slotIndexOf(team, name);
    if (at >= 0) items.push({ key: "in", label: `Already in ${slotLabel(at)}` });
    else
      team.forEach((s, i) =>
        items.push({
          key: `slot${i}`,
          label: `${slotLabel(i)}: ${s.characterName ? `replace ${s.characterName}` : "empty"}`,
          run: () => {
            putCharacter(i, name);
            done(`Added ${name} to ${slotLabel(i)}`);
          },
        }),
      );
  } else {
    heading = kind === "weapon" ? "Equip weapon on" : "Equip 4-piece set on";
    const fits = (i: number) => kind === "artifact" || slotWeaponType(team, i) === weaponType(name);
    const current = (i: number) => (kind === "weapon" ? team[i].weaponName : team[i].artifactSet1);
    const targetAt = target ? slotIndexOf(team, target) : -1;
    const order = [0, 1, 2, 3].filter((i) => team[i].characterName && fits(i));
    order.sort((a, b) => (a === targetAt ? -1 : b === targetAt ? 1 : a - b));
    for (const i of order) {
      const who = team[i].characterName as string;
      if (current(i) === name) {
        items.push({ key: `slot${i}`, label: `${who} (already equipped)` });
        continue;
      }
      items.push({
        key: `slot${i}`,
        label: `${who}${i === targetAt ? " (this character)" : ""}`,
        note: current(i) ? `replaces ${current(i)}` : slotLabel(i),
        run: () => {
          if (kind === "weapon") equipWeapon(i, name);
          else equipArtifact(i, name);
          done(`Equipped ${name} on ${who}`);
        },
      });
    }
    // The searched character isn't in the team yet: add them already wearing it.
    const targetFits = kind === "artifact" || (target && characterWeaponType(target) === weaponType(name));
    if (target && targetAt < 0 && targetFits && empty >= 0)
      items.unshift({
        key: "add-target",
        label: `Add ${target} to ${slotLabel(empty)} with it`,
        run: () => {
          putCharacter(empty, target);
          if (kind === "weapon") equipWeapon(empty, name);
          else equipArtifact(empty, name);
          done(`Added ${target} to ${slotLabel(empty)} with ${name}`);
        },
      });
    if (!items.length)
      items.push({
        key: "none",
        label:
          kind === "weapon"
            ? `No one in your team uses a ${String(getWeaponData(name)?.weaponText ?? "weapon of this type").toLowerCase()}`
            : "Your team is empty",
      });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {variant === "icon" ? (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0 text-muted-foreground hover:text-primary"
            aria-label={kind === "character" ? `Add ${name} to team` : `Equip ${name} on a team member`}
            title={kind === "character" ? "Add to team" : "Equip on a team member"}
            data-testid={`add-to-team-${name}`}
          >
            <Plus className="h-4 w-4" aria-hidden />
          </Button>
        ) : (
          <Button variant="outline" size="sm" className="w-full" data-testid={`add-to-team-${name}`}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden />
            {slotIndexOf(team, name) >= 0 ? `In your team (Slot ${slotIndexOf(team, name) + 1})` : "Add to team"}
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-xs">
          {heading}
          {kind !== "character" && <span className="block font-normal text-muted-foreground">{name}</span>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {items.map((it) => (
          <DropdownMenuItem key={it.key} disabled={!it.run} onSelect={it.run}>
            <div className="min-w-0">
              <div className="truncate">{it.label}</div>
              {it.note && <div className="truncate text-[11px] text-muted-foreground">{it.note}</div>}
            </div>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

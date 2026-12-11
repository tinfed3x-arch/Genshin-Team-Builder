import { Link } from "wouter";
import { Boxes, Sparkles, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useInventory } from "@/lib/inventory";

/** Shown while the team is empty: what each of the three tools does. */
export function GettingStarted({ onStart }: { onStart: () => void }) {
  const { ownedChars, ownedWeapons } = useInventory();
  const hasInventory = ownedChars.size > 0 || ownedWeapons.size > 0;
  const card = "flex flex-col gap-3 rounded-lg border border-border/60 bg-card/70 p-5 shadow-lg";
  return (
    <section className="grid grid-cols-1 gap-4 md:grid-cols-3" aria-label="Getting started" data-testid="getting-started">
      <div className={card}>
        <div className="flex items-center gap-2 text-primary">
          <Users className="h-5 w-5" aria-hidden />
          <h2 className="font-semibold">Plan a team</h2>
        </div>
        <p className="flex-1 text-sm text-muted-foreground">
          Pick four characters with their weapons, artifacts and constellations. The pickers filter by element,
          weapon type, region, reaction, Moonsign, Hexerei and more. See resonances and which Lunar or Stellar
          reactions the team can trigger, then share or save the build.
        </p>
        <Button onClick={onStart} data-testid="start-team">
          Pick the first character
        </Button>
      </div>
      <div className={card}>
        <div className="flex items-center gap-2 text-primary">
          <Sparkles className="h-5 w-5" aria-hidden />
          <h2 className="font-semibold">Find synergies</h2>
        </div>
        <p className="flex-1 text-sm text-muted-foreground">
          Choose a character and one of their hits. Every teammate, weapon, artifact set and dish that buffs it is
          sorted into the damage-formula pool it fills, so you can see where a buff is worth the most.
        </p>
        <Button asChild variant="outline">
          <Link href="/synergy" data-testid="start-synergy">
            Open the Synergy Finder
          </Link>
        </Button>
      </div>
      <div className={card}>
        <div className="flex items-center gap-2 text-primary">
          <Boxes className="h-5 w-5" aria-hidden />
          <h2 className="font-semibold">{hasInventory ? "Your inventory" : "Set up your inventory"}</h2>
        </div>
        <p className="flex-1 text-sm text-muted-foreground">
          {hasInventory
            ? `${ownedChars.size} characters and ${ownedWeapons.size} weapons saved. Use "Owned only" in the character and weapon pickers, and in the Synergy Finder, to see just what you have.`
            : "Scan screenshots of your character and weapon screens, or import a GOOD file. Then \"Owned only\" in the pickers and the Synergy Finder shows just what you have."}
        </p>
        <Button asChild variant="outline">
          <Link href="/inventory" data-testid="start-inventory">
            {hasInventory ? "Open inventory" : "Scan screenshots"}
          </Link>
        </Button>
      </div>
    </section>
  );
}

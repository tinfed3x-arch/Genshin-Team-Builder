import { useEffect, useState } from "react";
import { SiteFooter } from "@/components/SiteFooter";
import CharacterSlot from "@/components/CharacterSlot";
import TeamToolbar from "@/components/TeamToolbar";
import { TeamCheck } from "@/components/TeamCheck";
import { GettingStarted } from "@/components/GettingStarted";
import {
  type TeamState,
  type SlotState,
  defaultTeam,
  decodeTeam,
} from "@/lib/teamState";
import { getTeamTravelerElement } from "@/lib/manekin";

const mondstadtBackground = `${import.meta.env.BASE_URL}images/mondstadt-aerial.jpg`;

export default function Home() {
  const [team, setTeam] = useState<TeamState>(defaultTeam);

  useEffect(() => {
    const hash = window.location.hash;
    const match = hash.match(/^#team=(.+)$/);
    if (match) {
      const decoded = decodeTeam(match[1]);
      if (decoded) setTeam(decoded);
    }
  }, []);

  const updateSlot = (index: number, updater: (prev: SlotState) => SlotState) => {
    setTeam((prev) => {
      const next = [...prev] as TeamState;
      next[index] = updater(prev[index]);
      return next;
    });
  };

  const travelerElement = getTeamTravelerElement(team);
  const isEmpty = team.every((slot) => !slot.characterName);
  // "Pick the first character" opens Slot 1's character picker.
  const startTeam = () =>
    (document.querySelector('[data-testid="select-character-1"]') as HTMLElement | null)?.click();

  return (
    <div className="relative isolate min-h-[100dvh] w-full overflow-hidden p-4 md:p-8">
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 -z-10 bg-cover bg-center"
        style={{
          backgroundImage: `linear-gradient(180deg, rgba(8, 12, 24, 0.82) 0%, rgba(8, 12, 24, 0.92) 46%, rgba(8, 12, 24, 0.97) 100%), url(${mondstadtBackground})`,
        }}
      />
      <div className="max-w-[1600px] mx-auto">
        <header className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="text-center md:text-left">
            <h1 className="mb-1 text-3xl font-bold tracking-tight text-primary md:text-4xl">Team Builder</h1>
            <p className="text-sm text-muted-foreground md:text-base">
              Plan a party of four: characters, weapons, artifacts and constellations.
            </p>
          </div>
          <TeamToolbar team={team} onLoad={setTeam} />
        </header>

        <div className="mb-6">
          {isEmpty ? <GettingStarted onStart={startTeam} /> : <TeamCheck team={team} />}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6">
          {team.map((slot, i) => (
            <CharacterSlot
              key={i}
              slotIndex={i + 1}
              state={slot}
              onChange={(updater) => updateSlot(i, updater)}
              travelerElement={travelerElement}
            />
          ))}
        </div>
        <SiteFooter />
      </div>
    </div>
  );
}

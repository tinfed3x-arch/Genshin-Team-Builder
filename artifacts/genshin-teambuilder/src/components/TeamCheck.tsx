import { CheckCircle2, CircleDashed, CircleAlert } from "lucide-react";
import ResonanceTracker from "@/components/ResonanceTracker";
import type { TeamState } from "@/lib/teamState";
import { orList, teamReactionStatus } from "@/lib/reactions";

/** Team-wide summary: resonances, Moonsign / Hexerei, and Lunar / Stellar reactions. */
export function TeamCheck({ team }: { team: TeamState }) {
  const reactions = teamReactionStatus(team);
  return (
    <section
      className="space-y-4 rounded-lg border border-border/50 bg-card/60 p-4 shadow-lg"
      aria-labelledby="team-check-title"
      data-testid="team-check"
    >
      <h2 id="team-check-title" className="text-base font-semibold">
        Team check
      </h2>
      <ResonanceTracker team={team} />
      {reactions.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-muted-foreground">Lunar & Stellar reactions</div>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {reactions.map((r) => (
              <li
                key={r.key}
                className="flex items-start gap-2.5 rounded-lg border border-border/60 bg-secondary/30 px-3 py-2.5 text-xs"
                data-testid={`team-reaction-${r.key}`}
              >
                {r.state === "on" ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden />
                ) : r.state === "no-enabler" ? (
                  <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden />
                ) : (
                  <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{r.label}</p>
                  <p className="mt-0.5 leading-relaxed text-muted-foreground">
                    {r.state === "on" &&
                      `${r.enablers.join(" and ")} ${r.enablers.length > 1 ? "turn" : "turns"} ${r.from} into ${r.label}.`}
                    {r.state === "no-enabler" &&
                      `Your team triggers ${r.from}. Add ${orList(r.allEnablers)} to turn it into ${r.label}.`}
                    {r.state === "no-elements" &&
                      `${r.enablers.join(" and ")} can enable it, but the team needs ${r.missingElements.join(" and ")} for ${r.from}.`}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

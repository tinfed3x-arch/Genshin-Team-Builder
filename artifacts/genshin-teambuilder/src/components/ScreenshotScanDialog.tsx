import * as React from "react";
import { AlertTriangle, ImageUp, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { getAllWeaponNames, getCharacterNames, getWeaponData } from "@/lib/genshin";
import {
  getCharacterConstellation,
  getWeaponRefinement,
  importGoodInventory,
  useInventory,
} from "@/lib/inventory";
import {
  SURE_SCORE,
  badgelessSources,
  buildGood,
  loadReferences,
  mergeScans,
  scanScreenshot,
  type ScanCard,
  type ScanKind,
} from "@/lib/screenshot-scan";

type Row = ScanCard & { include: boolean; check: boolean; edited?: boolean; renamed?: boolean };

const characterOptions = (): string[] => [...getCharacterNames()].sort((a, b) => a.localeCompare(b));
const weaponOptions = (): string[] =>
  getAllWeaponNames()
    .filter((n) => Number((getWeaponData(n) as { rarity?: unknown } | null)?.rarity) >= 3)
    .sort((a, b) => a.localeCompare(b));

type Status = { tone: "new" | "change" | "same" | "kept"; text: string };

const selectClass =
  "h-8 rounded-md border border-input bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

const KIND_LABEL: Record<ScanKind, { plural: string; rank: string; ranks: number[] }> = {
  character: { plural: "Characters", rank: "C", ranks: [0, 1, 2, 3, 4, 5, 6] },
  weapon: { plural: "Weapons", rank: "R", ranks: [1, 2, 3, 4, 5] },
};

export function ScreenshotScanDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { toast } = useToast();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [rows, setRows] = React.useState<Row[]>([]);
  const [status, setStatus] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [hiddenBadges, setHiddenBadges] = React.useState<string[]>([]);
  const [noCards, setNoCards] = React.useState<string[]>([]);
  const options = React.useMemo(
    () => ({ character: characterOptions(), weapon: weaponOptions() }),
    [],
  );
  const busy = status !== null;
  const { ownedChars, ownedWeapons } = useInventory();

  /** What you have now, or null if it isn't in the inventory. */
  const current = (row: Row): number | null => {
    if (!row.name) return null;
    if (row.kind === "character")
      return ownedChars.has(row.name) ? (getCharacterConstellation(row.name) ?? 0) : null;
    return ownedWeapons.has(row.name) ? getWeaponRefinement(row.name) : null;
  };

  /**
   * The value an import would save. An unsure constellation reading never
   * replaces one you already have (unless you set it yourself), and a
   * refinement never goes down.
   */
  const finalRank = (row: Row): number => {
    const cur = current(row);
    if (cur === null) return row.rank;
    if (row.kind === "weapon") return Math.max(cur, row.rank);
    return row.rankSure || row.edited ? row.rank : cur;
  };

  const statusOf = (row: Row): Status | null => {
    if (!row.name) return null;
    const cur = current(row);
    const p = KIND_LABEL[row.kind].rank;
    if (cur === null) return { tone: "new", text: "New" };
    const next = finalRank(row);
    if (next !== row.rank) return { tone: "kept", text: `Keeps your ${p}${cur} (scan read ${p}${row.rank})` };
    if (next === cur) return { tone: "same", text: "No change" };
    return { tone: "change", text: `${p}${cur} → ${p}${next}` };
  };

  const reset = () => {
    setRows([]);
    setError(null);
    setHiddenBadges([]);
    setNoCards([]);
  };

  const handleFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    if (!files.length) return;
    setError(null);
    try {
      // Keep earlier results so screenshots can be added in several batches.
      const scanned: ScanCard[] = rows.map(({ include: _i, check: _c, ...card }) => card);
      const empty: string[] = [];
      for (const [i, file] of files.entries()) {
        const reading = `Reading screenshot ${i + 1} of ${files.length}…`;
        setStatus(reading);
        // Let the status render before the pixel work starts.
        await new Promise((r) => setTimeout(r, 0));
        const { cards } = await scanScreenshot(file, (kind) =>
          loadReferences(kind, (done, total) =>
            setStatus(`Downloading ${kind} icons (first time only)… ${done}/${total}`),
          ).finally(() => setStatus(reading)),
        );
        if (!cards.length) empty.push(file.name);
        scanned.push(...cards);
      }
      const merged = mergeScans(scanned);
      setHiddenBadges(badgelessSources(scanned));
      setNoCards((prev) => [...prev, ...empty]);
      setRows(
        merged.map((card) => {
          // New readings replace old ones, but your own choices stay.
          const prev =
            rows.find((r) => r.id === card.id) ??
            (card.name ? rows.find((r) => r.kind === card.kind && r.name === card.name) : undefined);
          const row: Row = { ...card, include: !!card.name, check: !card.name || card.score > SURE_SCORE || !card.rankSure };
          if (!prev) return row;
          row.include = prev.include;
          if (prev.renamed) Object.assign(row, { name: prev.name, renamed: true, score: 0 });
          if (prev.edited) Object.assign(row, { rank: prev.rank, rankSure: true, edited: true });
          row.check = !row.name || row.score > SURE_SCORE || !row.rankSure;
          return row;
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "The screenshots couldn't be read.");
    } finally {
      setStatus(null);
    }
  };

  const update = (id: string, patch: Partial<Row>) =>
    setRows((cur) => cur.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const chosen = rows.filter((r) => r.include && r.name);
  const chosenOf = (kind: ScanKind) => {
    // One entry per name; weapons keep the highest refinement.
    const map = new Map<string, number>();
    for (const r of chosen) {
      if (r.kind !== kind) continue;
      const prev = map.get(r.name!);
      map.set(r.name!, kind === "weapon" ? Math.max(prev ?? 0, finalRank(r)) : finalRank(r));
    }
    return [...map];
  };
  const charCount = chosenOf("character").length;
  const weapCount = chosenOf("weapon").length;
  const duplicates = new Set(
    chosen
      .filter((r) => r.kind === "character")
      .map((r) => r.name)
      .filter((n, i, all) => all.indexOf(n) !== i),
  );
  const toCheck = rows.filter((r) => r.check).length;
  const refinable = rows.filter((r) => r.kind === "weapon" && r.include && r.refineTo).length;
  const tally = { new: 0, change: 0, same: 0, kept: 0 };
  for (const r of chosen) {
    const st = statusOf(r);
    if (st) tally[st.tone]++;
  }

  const good = () =>
    buildGood(
      chosenOf("character").map(([name, constellation]) => ({ name, constellation })),
      chosenOf("weapon").map(([name, refinement]) => ({ name, refinement })),
    );

  const handleImport = () => {
    try {
      const result = importGoodInventory(JSON.stringify(good()));
      toast({
        title: "Screenshots imported",
        description: `${result.charactersImported} characters and ${result.weaponsImported} weapons added or updated.`,
      });
      reset();
      onOpenChange(false);
    } catch (e) {
      toast({
        title: "Import failed",
        description: e instanceof Error ? e.message : "The scan couldn't be imported.",
        variant: "destructive",
      });
    }
  };

  const handleDownload = () => {
    const blob = new Blob([JSON.stringify(good(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "genshin-inventory.GOOD.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const importLabel = [charCount && `${charCount} characters`, weapCount && `${weapCount} weapons`]
    .filter(Boolean)
    .join(" and ");

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-3xl max-h-[92dvh] grid-rows-[auto_minmax(0,1fr)_auto] p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>Scan screenshots</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-1 text-left">
              <p>
                <b>Characters:</b> open Characters and sort the list on the left by{" "}
                <b>Constellation Unlock Level</b>. Other sorts hide the constellation badges.
              </p>
              <p>
                <b>Weapons:</b> open Inventory → Weapons. Any sort works.
              </p>
              <p>
                Take a screenshot, scroll, and repeat until everything has been on screen, then add all the
                screenshots here. Overlap is fine, and both screens can go in one batch.
              </p>
            </div>
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 overflow-y-auto space-y-3 pr-1" data-testid="scan-results">
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={handleFiles}
            data-testid="scan-input"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => inputRef.current?.click()} disabled={busy} data-testid="scan-choose">
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImageUp className="mr-2 h-4 w-4" />}
              {rows.length ? "Add more screenshots" : "Choose screenshots"}
            </Button>
            {rows.length > 0 && !busy && (
              <Button variant="ghost" onClick={reset}>
                Clear
              </Button>
            )}
            {status && <span className="text-sm text-muted-foreground">{status}</span>}
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}
          {hiddenBadges.length > 0 && (
            <Notice>
              No constellation badges in {hiddenBadges.join(", ")}. If those characters have constellations, re-take
              those screenshots sorted by Constellation Unlock Level, or set the numbers below.
            </Notice>
          )}
          {noCards.length > 0 && (
            <Notice>
              No cards found in {noCards.join(", ")}. Use screenshots of the Characters screen (portrait list on the
              left) or the Inventory weapon grid.
            </Notice>
          )}

          {rows.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {rows.length} found{toCheck ? `, ${toCheck} marked to check` : ""}. Selected: {tally.new} new,{" "}
              {tally.change} changed, {tally.same} unchanged
              {tally.kept ? `, ${tally.kept} keeping your current value` : ""}. Nothing you own is removed.
              {refinable > 0 && (
                <span className="text-violet-400">
                  {" "}
                  {refinable} {refinable > 1 ? "weapons have" : "weapon has"} spare copies to refine with.
                </span>
              )}
            </p>
          )}

          {(["character", "weapon"] as const).map((kind) => {
            const list = rows.filter((r) => r.kind === kind);
            if (!list.length) return null;
            const label = KIND_LABEL[kind];
            return (
              <section key={kind} className="space-y-2">
                <h3 className="text-sm font-semibold">
                  {label.plural} ({list.length})
                </h3>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {list.map((row) => (
                    <li
                      key={row.id}
                      className={cn(
                        "flex items-center gap-2 rounded-md border p-2",
                        row.check ? "border-amber-500/60 bg-amber-500/5" : "border-border",
                        !row.include && "opacity-60",
                      )}
                      data-testid="scan-row"
                    >
                      <Checkbox
                        checked={row.include}
                        onCheckedChange={(v) => update(row.id, { include: v === true })}
                        aria-label="Include"
                      />
                      <img src={row.thumb} alt="" className="h-12 w-12 shrink-0 rounded" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <select
                          className={cn(selectClass, "w-full")}
                          value={row.name ?? ""}
                          onChange={(e) =>
                            update(row.id, {
                              name: e.target.value || null,
                              include: !!e.target.value,
                              renamed: true,
                              score: 0,
                              check: !e.target.value || !row.rankSure,
                            })
                          }
                          aria-label={kind === "weapon" ? "Weapon" : "Character"}
                        >
                          <option value="">Not recognised</option>
                          {row.alternatives.length > 0 && (
                            <optgroup label="Closest matches">
                              {row.alternatives.map((a) => (
                                <option key={`alt-${a.name}`} value={a.name}>
                                  {a.name}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          <optgroup label={`All ${label.plural.toLowerCase()}`}>
                            {options[kind].map((n) => (
                              <option key={n} value={n}>
                                {n}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <select
                            className={cn(selectClass, "h-7 text-xs")}
                            value={finalRank(row)}
                            onChange={(e) =>
                              update(row.id, { rank: Number(e.target.value), check: false, edited: true, rankSure: true })
                            }
                            aria-label={kind === "weapon" ? "Refinement" : "Constellation"}
                          >
                            {label.ranks.map((c) => (
                              <option key={c} value={c}>
                                {label.rank}
                                {c}
                              </option>
                            ))}
                          </select>
                          {row.check && (
                            <span className="text-amber-500">
                              {!row.name
                                ? `Pick the ${kind}`
                                : row.score > SURE_SCORE
                                  ? `Check the ${kind}`
                                  : kind === "weapon"
                                    ? "Check the refinement"
                                    : "Check the constellation"}
                            </span>
                          )}
                          {(() => {
                            const st = row.include ? statusOf(row) : null;
                            if (!st) return null;
                            return (
                              <span
                                className={cn(
                                  st.tone === "new" && "text-emerald-500",
                                  st.tone === "change" && "text-sky-400",
                                  st.tone === "kept" && "text-amber-500",
                                )}
                                title={
                                  st.tone === "kept"
                                    ? row.kind === "weapon"
                                      ? "Refinements are never lowered by an import."
                                      : "The reading is unsure, so your saved constellation is kept. Pick a value to override it."
                                    : undefined
                                }
                              >
                                {st.text}
                              </span>
                            );
                          })()}
                          {kind === "weapon" && row.refineTo ? (
                            <span
                              className="text-violet-400"
                              title={`You have ${row.spares!.length} more ${row.spares!.length > 1 ? "copies" : "copy"} (${row.spares!.map((r) => `R${r}`).join(", ")}). Combining them in-game (unequipped and unlocked) would take it to R${row.refineTo}.`}
                            >
                              {row.spares!.length} spare {row.spares!.length > 1 ? "copies" : "copy"} → can refine to R{row.refineTo}
                            </span>
                          ) : (
                            kind === "weapon" && (row.copies ?? 1) > 1 && <span>{row.copies} copies</span>
                          )}
                          {row.name && duplicates.has(row.name) && row.include && (
                            <span className="text-amber-500">Listed twice</span>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={handleDownload} disabled={!chosen.length || busy}>
            Download GOOD
          </Button>
          <Button onClick={handleImport} disabled={!chosen.length || busy} data-testid="scan-import">
            Import {importLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-sm">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
      <span>{children}</span>
    </p>
  );
}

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
import { getCharacterNames } from "@/lib/genshin";
import { importGoodInventory } from "@/lib/inventory";
import {
  SURE_SCORE,
  TRAVELER,
  badgelessSources,
  buildGood,
  loadReferences,
  mergeScans,
  scanScreenshot,
  type ScanCard,
} from "@/lib/screenshot-scan";

type Row = ScanCard & { include: boolean; check: boolean };

const characterOptions = (): string[] =>
  [TRAVELER, ...getCharacterNames().filter((n) => !n.startsWith("Traveler ("))].sort((a, b) =>
    a.localeCompare(b),
  );

const selectClass =
  "h-8 rounded-md border border-input bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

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
  const options = React.useMemo(characterOptions, []);
  const busy = status !== null;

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
      setStatus("Downloading character icons…");
      const refs = await loadReferences((done, total) =>
        setStatus(`Downloading character icons… ${done}/${total}`),
      );
      // Keep earlier results so screenshots can be added in several batches.
      const scanned: ScanCard[] = rows.map(({ include: _i, check: _c, ...card }) => card);
      const empty: string[] = [];
      for (const [i, file] of files.entries()) {
        setStatus(`Reading screenshot ${i + 1} of ${files.length}…`);
        // Let the status render before the synchronous pixel work starts.
        await new Promise((r) => setTimeout(r, 0));
        const cards = await scanScreenshot(file, refs);
        if (!cards.length) empty.push(file.name);
        scanned.push(...cards);
      }
      const merged = mergeScans(scanned);
      setHiddenBadges(badgelessSources(scanned));
      setNoCards((prev) => [...prev, ...empty]);
      setRows(
        merged.map((card) => {
          // Unchanged entries keep any corrections already made.
          const prev = rows.find((r) => r.id === card.id);
          const check = !card.name || card.score > SURE_SCORE || !card.constellationSure;
          return prev ?? { ...card, include: !!card.name, check };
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
  const duplicates = new Set(
    chosen.map((r) => r.name).filter((n, i, all) => all.indexOf(n) !== i),
  );
  const toCheck = rows.filter((r) => r.check).length;

  const good = () =>
    buildGood(
      [...new Map(chosen.map((r) => [r.name!, r.constellation])).entries()].map(([name, constellation]) => ({
        name,
        constellation,
      })),
    );

  const handleImport = () => {
    try {
      const result = importGoodInventory(JSON.stringify(good()));
      toast({
        title: "Screenshots imported",
        description: `${result.charactersImported} characters added or updated.`,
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
    a.download = "genshin-characters.GOOD.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-3xl max-h-[92dvh] grid-rows-[auto_minmax(0,1fr)_auto] p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>Scan screenshots</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-1 text-left">
              <p>
                In the game, open <b>Characters</b> and sort the list on the left by{" "}
                <b>Constellation Unlock Level</b>. Other sorts hide the constellation badges.
              </p>
              <p>
                Take a screenshot, scroll the list, and repeat until every character has been on screen.
                Then add all the screenshots here. Overlap between them is fine.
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
              No character cards found in {noCards.join(", ")}. Use screenshots of the Characters screen with the
              portrait list on the left.
            </Notice>
          )}

          {rows.length > 0 && (
            <>
              <p className="text-sm text-muted-foreground">
                {rows.length} found{toCheck ? `, ${toCheck} marked to check` : ""}. Only names and constellations are
                read.
              </p>
              <ul className="grid gap-2 sm:grid-cols-2">
                {rows.map((row) => (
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
                          update(row.id, { name: e.target.value || null, include: !!e.target.value, check: false })
                        }
                        aria-label="Character"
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
                        <optgroup label="All characters">
                          {options.map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <select
                          className={cn(selectClass, "h-7 text-xs")}
                          value={row.constellation}
                          onChange={(e) => update(row.id, { constellation: Number(e.target.value), check: false })}
                          aria-label="Constellation"
                        >
                          {[0, 1, 2, 3, 4, 5, 6].map((c) => (
                            <option key={c} value={c}>
                              C{c}
                            </option>
                          ))}
                        </select>
                        {row.check && (
                          <span className="text-amber-500">
                            {!row.name
                              ? "Pick the character"
                              : row.score > SURE_SCORE
                                ? "Check the character"
                                : "Check the constellation"}
                          </span>
                        )}
                        {row.name && duplicates.has(row.name) && row.include && (
                          <span className="text-amber-500">Listed twice</span>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={handleDownload} disabled={!chosen.length || busy}>
            Download GOOD
          </Button>
          <Button onClick={handleImport} disabled={!chosen.length || busy} data-testid="scan-import">
            Import {chosen.length ? `${new Set(chosen.map((r) => r.name)).size} characters` : ""}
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

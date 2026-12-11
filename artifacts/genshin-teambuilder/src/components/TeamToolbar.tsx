import { useEffect, useState } from "react";
import { ChevronsDownUp, ChevronsUpDown, Download, Eraser, MoreHorizontal, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import {
  type TeamState,
  defaultTeam,
  saveTeam,
  loadTeam,
  deleteTeam,
  getSavedTeamNames,
  teamExists,
} from "@/lib/teamState";
import { encodeShareHash } from "@/lib/shareCode";
import { dispatchSetAllSections } from "@/components/CollapsibleSection";

interface TeamToolbarProps {
  team: TeamState;
  onLoad: (team: TeamState) => void;
}

export default function TeamToolbar({ team, onLoad }: TeamToolbarProps) {
  const { toast } = useToast();
  const [savedNames, setSavedNames] = useState<string[]>([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [name, setName] = useState("");
  const [shareUrl, setShareUrl] = useState("");

  const refreshNames = () => setSavedNames(getSavedTeamNames());

  useEffect(() => {
    refreshNames();
  }, []);

  const handleSave = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (teamExists(trimmed)) {
      const ok = window.confirm(
        `A team named "${trimmed}" already exists. Overwrite it?`
      );
      if (!ok) return;
    }
    saveTeam(trimmed, team);
    refreshNames();
    setSaveOpen(false);
    setName("");
    toast({ title: "Team saved", description: `"${trimmed}" was saved to this browser.` });
  };

  const handleLoad = (n: string) => {
    const loaded = loadTeam(n);
    if (loaded) {
      onLoad(loaded);
      toast({ title: "Team loaded", description: `Loaded "${n}".` });
    }
  };

  const handleDelete = (n: string) => {
    deleteTeam(n);
    refreshNames();
    toast({ title: "Team deleted", description: `Removed "${n}".` });
  };

  const handleShare = async () => {
    const url = `${window.location.origin}${window.location.pathname}#${encodeShareHash(team)}`;
    setShareUrl(url);
    setShareOpen(true);
    try {
      await navigator.clipboard.writeText(url);
      toast({ title: "Link copied", description: "Share link copied to clipboard." });
    } catch {
      // clipboard may be blocked; the dialog still shows the URL
    }
  };

  const handleClear = () => {
    onLoad(defaultTeam());
    toast({ title: "Team cleared" });
  };

  const handleExportFarmingList = () => {
    const headers = [
      "Character",
      "Weapon",
      "Artifact Set 1",
      "Artifact Set 2",
      "Sands Main Stat",
      "Goblet Main Stat",
      "Circlet Main Stat",
    ];
    const rows = team.flatMap((slot, index) => {
      const hasBuildData =
        slot.characterName ||
        slot.weaponName ||
        slot.artifactSet1 ||
        slot.artifactSet2 ||
        slot.sandsMain ||
        slot.gobletMain ||
        slot.circletMain;
      if (!hasBuildData) return [];
      return [
        [
          slot.characterName ?? "",
          slot.weaponName ?? "",
          slot.artifactSet1 ?? "",
          slot.artifactSet2 ?? "",
          slot.sandsMain,
          slot.gobletMain,
          slot.circletMain,
        ],
      ];
    });
    const escapeCsv = (value: string) =>
      /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    const csv = [headers, ...rows]
      .map((row) => row.map(escapeCsv).join(","))
      .join("\r\n");
    const blob = new Blob([`\uFEFF${csv}\r\n`], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "genshin-team-farming-list.csv";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    toast({
      title: "Farming list exported",
      description: `${rows.length} team ${rows.length === 1 ? "slot" : "slots"} exported as CSV.`,
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button onClick={handleShare} data-testid="button-share-team">
        <Share2 className="mr-2 h-4 w-4" aria-hidden />
        Share link
      </Button>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogTrigger asChild>
          <Button variant="outline" data-testid="button-save-team">
            Save
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save team</DialogTitle>
            <DialogDescription>
              Give this team a name. It will be stored in this browser.
            </DialogDescription>
          </DialogHeader>
          <Input
            placeholder="e.g. Hyperbloom Nahida"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSave();
            }}
            data-testid="input-team-name"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleSave} disabled={!name.trim()}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" data-testid="button-load-team">
            Load
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel>Saved teams</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {savedNames.length === 0 ? (
            <DropdownMenuItem disabled>No saved teams yet</DropdownMenuItem>
          ) : (
            savedNames.map((n) => (
              <DropdownMenuItem
                key={n}
                onSelect={(e) => e.preventDefault()}
                className="flex justify-between gap-2"
              >
                <button
                  type="button"
                  className="flex-1 text-left truncate"
                  onClick={() => handleLoad(n)}
                  data-testid={`load-${n}`}
                >
                  {n}
                </button>
                <button
                  type="button"
                  className="text-destructive text-xs hover:underline"
                  onClick={() => handleDelete(n)}
                  data-testid={`delete-${n}`}
                >
                  Delete
                </button>
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" data-testid="button-team-more" aria-label="More team actions">
            <MoreHorizontal className="mr-1 h-4 w-4" aria-hidden />
            More
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuItem onSelect={handleExportFarmingList} data-testid="button-export-farming-list">
            <Download className="mr-2 h-4 w-4" aria-hidden />
            <div>
              <div>Export farming list (CSV)</div>
              <div className="text-[11px] text-muted-foreground">
                Each character's weapon, artifact sets and main stats
              </div>
            </div>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => dispatchSetAllSections(true)} data-testid="button-expand-all">
            <ChevronsUpDown className="mr-2 h-4 w-4" aria-hidden />
            Expand all details
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => dispatchSetAllSections(false)} data-testid="button-collapse-all">
            <ChevronsDownUp className="mr-2 h-4 w-4" aria-hidden />
            Collapse all details
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={handleClear} className="text-destructive" data-testid="button-clear-team">
            <Eraser className="mr-2 h-4 w-4" aria-hidden />
            Clear team
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={shareOpen} onOpenChange={setShareOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Share this team</DialogTitle>
            <DialogDescription>
              Anyone with this link will see the same team build.
            </DialogDescription>
          </DialogHeader>
          <Input
            readOnly
            value={shareUrl}
            onFocus={(e) => e.currentTarget.select()}
            data-testid="input-share-url"
          />
          <DialogFooter>
            <Button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(shareUrl);
                  toast({ title: "Link copied" });
                } catch {
                  toast({ title: "Copy failed", description: "Please copy manually." });
                }
              }}
            >
              Copy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

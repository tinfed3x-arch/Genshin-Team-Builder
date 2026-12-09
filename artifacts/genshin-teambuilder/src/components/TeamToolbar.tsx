import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ProfileSwitcher } from "@/components/ProfileSwitcher";
import { Download } from "lucide-react";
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
  encodeTeam,
  saveTeam,
  loadTeam,
  deleteTeam,
  getSavedTeamNames,
  teamExists,
} from "@/lib/teamState";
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
    const encoded = encodeTeam(team);
    const url = `${window.location.origin}${window.location.pathname}#team=${encoded}`;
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
      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogTrigger asChild>
          <Button variant="default" data-testid="button-save-team">
            Save Team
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
            Load Team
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

      <Button variant="outline" onClick={handleShare} data-testid="button-share-team">
        Share Link
      </Button>

      <Button
        variant="outline"
        onClick={() => dispatchSetAllSections(false)}
        data-testid="button-collapse-all"
        title="Collapse all detail sections across every slot"
      >
        Collapse All
      </Button>

      <Button
        variant="outline"
        onClick={() => dispatchSetAllSections(true)}
        data-testid="button-expand-all"
        title="Expand all detail sections across every slot"
      >
        Expand All
      </Button>

      <Button variant="ghost" onClick={handleClear} data-testid="button-clear-team">
        Clear
      </Button>

      <Button
        variant="outline"
        onClick={handleExportFarmingList}
        data-testid="button-export-farming-list"
        title="Download weapons and artifact main stats for this team as CSV"
      >
        <Download className="mr-2 h-4 w-4" aria-hidden />
        Export Farming CSV
      </Button>

      <ProfileSwitcher compact />

      <Link href="/inventory">
        <Button variant="outline" size="sm" data-testid="link-inventory">
          My Inventory
        </Button>
      </Link>

      <Link href="/synergy">
        <Button variant="outline" size="sm" data-testid="link-synergy">
          Synergy Finder
        </Button>
      </Link>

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

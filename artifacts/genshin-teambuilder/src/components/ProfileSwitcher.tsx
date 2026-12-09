import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  DEFAULT_PROFILE_ID,
  createProfile,
  deleteProfile,
  renameProfile,
  setActiveProfile,
  useInventoryProfiles,
} from "@/lib/inventory";

type Mode = null | "new" | "rename" | "delete";

/**
 * Switches between inventory profiles (e.g. one per game account).
 * `compact` shows only the dropdown, for pages that just read the inventory.
 */
export function ProfileSwitcher({ compact = false, className }: { compact?: boolean; className?: string }) {
  const { active, profiles } = useInventoryProfiles();
  const current = profiles.find((p) => p.id === active) ?? profiles[0];
  const [mode, setMode] = React.useState<Mode>(null);
  // Keep rendering the last mode while the dialog animates closed.
  const [shown, setShown] = React.useState<Exclude<Mode, null>>("new");
  const [name, setName] = React.useState("");
  const [copyCurrent, setCopyCurrent] = React.useState(false);

  const open = (m: Mode) => {
    setMode(m);
    if (m) setShown(m);
    setName(m === "rename" ? current.name : "");
    setCopyCurrent(false);
  };
  const close = () => setMode(null);
  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (mode === "new") createProfile(name || `Profile ${profiles.length + 1}`, copyCurrent ? current.id : null);
    if (mode === "rename") renameProfile(current.id, name);
    if (mode === "delete") deleteProfile(current.id);
    close();
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <Select value={active} onValueChange={setActiveProfile}>
        <SelectTrigger
          className={cn("h-9", compact ? "w-[160px]" : "w-[200px]")}
          aria-label="Inventory profile"
          data-testid="select-inventory-profile"
        >
          <span className="truncate">
            <span className="text-muted-foreground">Profile: </span>
            <SelectValue />
          </span>
        </SelectTrigger>
        <SelectContent>
          {profiles.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!compact && (
        <>
          <Button variant="outline" size="sm" onClick={() => open("new")} data-testid="profile-new">
            New
          </Button>
          <Button variant="outline" size="sm" onClick={() => open("rename")} data-testid="profile-rename">
            Rename
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => open("delete")}
            disabled={current.id === DEFAULT_PROFILE_ID}
            title={current.id === DEFAULT_PROFILE_ID ? "The Default profile can't be deleted" : undefined}
            data-testid="profile-delete"
          >
            Delete
          </Button>
        </>
      )}

      <Dialog open={mode !== null} onOpenChange={(o) => !o && close()}>
        <DialogContent>
          <form onSubmit={submit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>
                {shown === "new" ? "New profile" : shown === "rename" ? "Rename profile" : `Delete "${current.name}"?`}
              </DialogTitle>
              <DialogDescription>
                {shown === "new"
                  ? "Profiles keep separate owned characters, weapons, constellations and refinements, e.g. one per account."
                  : shown === "rename"
                    ? "Give this profile a new name."
                    : "This removes the profile and its owned characters and weapons from this browser. It can't be undone."}
              </DialogDescription>
            </DialogHeader>
            {shown !== "delete" && (
              <div className="space-y-1.5">
                <Label htmlFor="profile-name">Name</Label>
                <Input
                  id="profile-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={shown === "new" ? `Profile ${profiles.length + 1}` : undefined}
                  autoFocus
                  maxLength={40}
                  data-testid="profile-name-input"
                />
              </div>
            )}
            {shown === "new" && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={copyCurrent}
                  onChange={(e) => setCopyCurrent(e.target.checked)}
                  data-testid="profile-copy-current"
                />
                Start as a copy of "{current.name}"
              </label>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant={shown === "delete" ? "destructive" : "default"}
                disabled={shown === "rename" && !name.trim()}
                data-testid="profile-confirm"
              >
                {shown === "new" ? "Create" : shown === "rename" ? "Save" : "Delete"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

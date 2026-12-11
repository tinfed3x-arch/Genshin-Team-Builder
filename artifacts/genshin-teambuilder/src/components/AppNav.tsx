import { Link, useLocation } from "wouter";
import { Boxes, Sparkles, Users } from "lucide-react";
import { ProfileSwitcher } from "@/components/ProfileSwitcher";
import { cn } from "@/lib/utils";

const PAGES = [
  { href: "/", label: "Team", icon: Users, testId: "nav-team" },
  { href: "/synergy", label: "Synergy Finder", icon: Sparkles, testId: "nav-synergy" },
  { href: "/inventory", label: "Inventory", icon: Boxes, testId: "nav-inventory" },
] as const;

/** The top bar shared by every page: the three tools and the inventory profile. */
export function AppNav() {
  const [location] = useLocation();
  return (
    <nav className="sticky top-0 z-40 border-b border-border/50 bg-background/80 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2 md:px-8">
        <Link href="/" className="order-1 mr-2 whitespace-nowrap text-base font-bold tracking-tight text-primary">
          Genshin Team Builder
        </Link>
        {/* Phones: title and profile on one row, the three tools on the next. */}
        <div className="order-3 flex w-full items-center gap-1 md:order-2 md:w-auto md:flex-1" role="list">
          {PAGES.map(({ href, label, icon: Icon, testId }) => {
            const active = href === "/" ? location === "/" : location.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                role="listitem"
                aria-current={active ? "page" : undefined}
                data-testid={testId}
                className={cn(
                  "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm transition-colors md:px-3",
                  active
                    ? "bg-primary/15 font-medium text-primary"
                    : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4" aria-hidden />
                {label === "Synergy Finder" ? (
                  <>
                    Synergy<span className="hidden sm:inline">&nbsp;Finder</span>
                  </>
                ) : (
                  label
                )}
              </Link>
            );
          })}
        </div>
        <div className="order-2 ml-auto md:order-3">
          <ProfileSwitcher compact />
        </div>
      </div>
    </nav>
  );
}

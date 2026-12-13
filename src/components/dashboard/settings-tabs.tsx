import Link from "next/link";
import type { UserRole } from "@prisma/client";
import { can } from "@/lib/auth/rbac";
import { cn } from "@/lib/utils";

/**
 * Settings is one page per section: a tab opens one section, the others stay
 * out of the way. Tabs are links (`?tab=`), so a section can be bookmarked and
 * the browser's back button works. The audit log has its own route (its
 * filters and pages are links too) and shows these tabs above it.
 */
export const SETTINGS_TABS = ["branding", "domain", "modules", "team", "services", "packages", "pay", "notifications", "messaging", "reminders", "discounts", "import", "embed", "audit"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

const LABEL: Record<SettingsTab, string> = {
  branding: "Branding",
  domain: "Custom domain",
  modules: "Modules",
  team: "Team",
  services: "Services",
  packages: "Packages",
  pay: "Pay rules",
  notifications: "Notifications",
  messaging: "Messaging",
  reminders: "Reminders",
  discounts: "Discounts",
  import: "Import data",
  embed: "Embed",
  audit: "Audit log",
};

/** The tabs this role has something in, in order. */
export function settingsTabsFor(role: UserRole, hasUser: boolean): SettingsTab[] {
  return SETTINGS_TABS.filter((tab) => {
    switch (tab) {
      case "team":
        return can(role, "users:manage");
      case "services":
      case "packages":
        // Everyone who books or bills looks prices up; the owner edits them.
        return can(role, "patients:write") || can(role, "payments:write");
      case "modules":
      case "pay":
      case "import":
        // The owner's: which modules the clinic uses, pay rules, and bringing records across from another system.
        return can(role, "tenant:manage");
      case "notifications":
        return hasUser;
      case "messaging":
        return can(role, "conversations:read");
      case "reminders":
        return can(role, "appointments:read");
      case "discounts":
        return can(role, "patients:write") || can(role, "payments:write");
      case "audit":
        return can(role, "audit:read");
      default:
        return true;
    }
  });
}

export function settingsTabHref(tab: SettingsTab): string {
  if (tab === "audit") return "/dashboard/audit";
  return tab === "branding" ? "/dashboard/settings" : `/dashboard/settings?tab=${tab}`;
}

/** The requested tab when this role has it, else the first one. */
export function resolveSettingsTab(requested: string | undefined, tabs: SettingsTab[]): SettingsTab {
  return tabs.find((t) => t === requested && t !== "audit") ?? tabs[0] ?? "branding";
}

export function SettingsTabs({ tabs, active, className }: { tabs: SettingsTab[]; active: SettingsTab; className?: string }) {
  return (
    <nav aria-label="Settings sections" className={cn("-mx-1 overflow-x-auto px-1", className)}>
      <ul className="inline-flex h-9 min-w-max items-center gap-1 rounded-lg bg-muted p-1">
        {tabs.map((tab) => {
          const current = tab === active;
          return (
            <li key={tab}>
              <Link
                href={settingsTabHref(tab)}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "inline-flex h-7 items-center whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  current ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {LABEL[tab]}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

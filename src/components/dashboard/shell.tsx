"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import type { UserRole } from "@prisma/client";
import {
  LayoutDashboard,
  Users,
  CalendarDays,
  Stethoscope,
  MessagesSquare,
  Settings,
  Building2,
  LifeBuoy,
  UserPlus,
  HeartPulse,
  Banknote,
  ChartColumn,
  ChevronDown,
  ListChecks,
  Menu,
  Search,
  X,
  ClipboardCheck,
  FileText,
  Wallet,
  FileSpreadsheet,
  PhoneCall,
  BookOpenCheck,
  ClipboardList,
  CalendarClock,
  PiggyBank,
  HandCoins,
  Receipt,
  Boxes,
  FlaskConical,
  ShieldCheck,
} from "lucide-react";
import { BRAND } from "@/lib/brand";
import { onAuthChange } from "@/lib/auth/browser-session";
import { can, type Permission } from "@/lib/auth/rbac";
import { HiddenModulesProvider } from "./hidden-modules";
import { isHiddenPath, moduleOfPath } from "@/modules/clinic-modules/registry";
import { NotificationBell } from "@/components/dashboard/notification-bell";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { ThemeToggle } from "@/components/dashboard/theme-toggle";
import { UserMenu, type ShellUser } from "@/components/dashboard/user-menu";
import { AssistantDock } from "@/components/dashboard/assistant-dock";

export type { ShellUser };

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  /** Shown only to roles holding this permission. */
  permission?: Permission;
  /** Shown only to these roles. */
  roles?: UserRole[];
  /** Shown only to clinicians (clinical questions to the AI). */
  clinician?: boolean;
  /** Other pages that belong to it (the suppliers to the expenses). */
  also?: string[];
}

/** What everyone opens every day: always in view, above the groups. */
const PRIMARY: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/dashboard/appointments", label: "Calendar", icon: CalendarDays },
  { href: "/dashboard/patients", label: "Patients", icon: Users },
  { href: "/dashboard/reports", label: "Reports", icon: ChartColumn, permission: "reports:read" },
];

type GroupKey = "desk" | "clinical" | "money";

/** The rest of the application, grouped by the work it belongs to. A group a role can open nothing in is not shown. */
const GROUPS: Record<GroupKey, { label: string; items: NavItem[] }> = {
  desk: {
    label: "Front desk",
    items: [
      { href: "/dashboard/conversations", label: "Conversations", icon: MessagesSquare },
      { href: "/dashboard/leads", label: "Leads", icon: UserPlus, permission: "leads:read" },
      { href: "/dashboard/follow-ups", label: "Follow-ups", icon: ListChecks, permission: "leads:read" },
      { href: "/dashboard/recalls", label: "Recalls", icon: PhoneCall, permission: "recalls:read" },
    ],
  },
  clinical: {
    label: "Clinical",
    items: [
      { href: "/dashboard/consultations", label: "Consultations", icon: Stethoscope, permission: "consultations:read" },
      { href: "/dashboard/quotes", label: "Treatment plans", icon: ClipboardList, permission: "quotes:read" },
      { href: "/dashboard/lab", label: "Lab work", icon: FlaskConical, permission: "lab:read" },
      { href: "/dashboard/concierge", label: "Concierge", icon: HeartPulse, permission: "concierge:read" },
      { href: "/dashboard/evidence", label: "Evidence library", icon: BookOpenCheck, permission: "evidence:read" },
    ],
  },
  // Billing and accounts in one place: what the desk takes and what the owner reads.
  money: {
    label: "Money",
    items: [
      { href: "/dashboard/finance/invoices", label: "Invoices", icon: FileText, permission: "payments:write" },
      { href: "/dashboard/finance/cash", label: "Cash drawer", icon: Wallet, permission: "payments:write" },
      { href: "/dashboard/finance/unbilled", label: "Not billed", icon: ClipboardCheck, permission: "payments:write" },
      { href: "/dashboard/finance/instalments", label: "Instalments", icon: CalendarClock, permission: "payments:write" },
      { href: "/dashboard/finance/deposits", label: "Deposits to collect", icon: PiggyBank, permission: "payments:write" },
      { href: "/dashboard/finance/insurance", label: "Insurance", icon: ShieldCheck, permission: "insurance:read" },
      { href: "/dashboard/finance", label: "Finance", icon: Banknote, permission: "finance:read" },
      { href: "/dashboard/finance/expenses", label: "Expenses", icon: Receipt, permission: "expenses:read", also: ["/dashboard/finance/suppliers"] },
      { href: "/dashboard/finance/inventory", label: "Inventory", icon: Boxes, permission: "inventory:read" },
      { href: "/dashboard/finance/doctor-pay", label: "Doctor pay", icon: HandCoins, permission: "finance:read" },
      { href: "/dashboard/finance/doctor-pay/me", label: "My pay", icon: HandCoins, roles: ["DOCTOR", "NURSE"] },
      { href: "/dashboard/finance/reports", label: "Finance reports", icon: FileSpreadsheet, permission: "finance:read" },
    ],
  },
};

/**
 * The order of the groups and which start open, by what the role does all day: the desk leads
 * with its worklists and billing, clinicians with the clinical pages, an owner who does not
 * practise with the accounts. The group of the current page opens when you arrive on it.
 */
export function navPlan(role: UserRole, isClinician: boolean): { order: GroupKey[]; open: GroupKey[] } {
  switch (role) {
    case "DOCTOR":
      return { order: ["clinical", "desk", "money"], open: ["clinical"] };
    case "NURSE":
      return { order: ["clinical", "desk", "money"], open: ["clinical", "desk"] };
    case "CLINIC_OWNER":
    case "SUPER_ADMIN":
      return isClinician ? { order: ["clinical", "money", "desk"], open: ["clinical", "money"] } : { order: ["money", "desk", "clinical"], open: ["money", "desk"] };
    default:
      return { order: ["desk", "money", "clinical"], open: ["desk", "money"] };
  }
}

/** Titles of pages reached from the top bar or from inside a section rather than the menu. */
const PAGE_TITLES: [prefix: string, title: string][] = [
  ["/dashboard/safety", "Safety overrides"],
  ["/dashboard/notifications", "Notifications"],
  ["/dashboard/finance/doctor-pay", "Pay statement"],
  ["/dashboard/settings", "Settings"],
  ["/dashboard/audit", "Audit log"],
  ["/dashboard/guide", "How do I…"],
  ["/dashboard/assistant", "AI Assistant"],
  ["/dashboard/finance/prices", "Packages"],
];

/** Shown to platform administrators (SUPER_ADMIN) above the clinic sections. */
const PLATFORM_NAV: NavItem = { href: "/platform", label: "Platform", icon: Building2 };

function isActive(pathname: string, href: string): boolean {
  return pathname === href || (href !== "/dashboard" && pathname.startsWith(href));
}

// Which groups the person opened or closed, kept in this browser.
const GROUPS_KEY = "cm-nav-groups";
const GROUPS_EVENT = "cm-nav-groups-change";
function subscribeGroups(onChange: () => void) {
  window.addEventListener(GROUPS_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(GROUPS_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}
function readGroups(): string {
  try {
    return localStorage.getItem(GROUPS_KEY) ?? "";
  } catch {
    return "";
  }
}
function parseGroups(raw: string): Partial<Record<GroupKey, boolean>> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : {};
    return value && typeof value === "object" ? (value as Partial<Record<GroupKey, boolean>>) : {};
  } catch {
    return {};
  }
}

const NO_MODULES: string[] = [];

/**
 * The ClinicMind application shell: the navigation rail (a drawer on small screens) with the
 * three everyday pages on top and the rest in groups ordered for the role, and a top bar with
 * the patient search, notifications, the theme switch and the account menu.
 */
export function DashboardShell({
  children,
  tenantName,
  productName = BRAND.productName,
  logoUrl,
  platform = false,
  hiddenModules: hiddenAtRender = NO_MODULES,
  canManageModules = false,
  user,
}: {
  children: React.ReactNode;
  tenantName: string;
  productName?: string;
  logoUrl?: string | null;
  /** Adds the platform console entry; only for users holding `platform:manage`. */
  platform?: boolean;
  /** Modules the clinic switched off (Settings, Modules): their menu entries and pages are not shown. */
  hiddenModules?: string[];
  /** May switch modules back on (shown the way to Settings on a closed page). */
  canManageModules?: boolean;
  user: ShellUser;
}) {
  const pathname = usePathname() ?? "/dashboard";
  const router = useRouter();
  const role = user.role as UserRole;
  // The menu is drawn once and kept while pages change, so the choice of modules is read again now and
  // then (at most once a minute, when a page opens): what the owner hides reaches everyone without a reload.
  const [hiddenModules, setHiddenModules] = useState(hiddenAtRender);
  // Compared by what is in the list, not by the list itself: a layout that passes none gets a new empty one each time.
  const renderedKey = hiddenAtRender.join(",");
  const [renderedWith, setRenderedWith] = useState(renderedKey);
  if (renderedWith !== renderedKey) {
    setRenderedWith(renderedKey);
    setHiddenModules(hiddenAtRender);
  }
  const modulesReadAt = useRef(0);
  useEffect(() => {
    if (modulesReadAt.current === 0) {
      modulesReadAt.current = Date.now();
      return;
    }
    if (Date.now() - modulesReadAt.current < 60_000) return;
    modulesReadAt.current = Date.now();
    let live = true;
    fetch("/api/tenant/modules", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { hidden?: unknown } | null) => {
        if (!live || !json || !Array.isArray(json.hidden)) return;
        const next = json.hidden.filter((k): k is string => typeof k === "string");
        setHiddenModules((now) => (now.length === next.length && now.every((k, i) => k === next[i]) ? now : next));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [pathname]);
  const allowed = (n: NavItem) =>
    (!n.permission || can(role, n.permission)) && (!n.roles || n.roles.includes(role)) && (!n.clinician || user.isClinician) && !isHiddenPath(n.href, hiddenModules);
  // The page itself belongs to a module the clinic switched off: say so instead of showing it.
  const closed = isHiddenPath(pathname, hiddenModules) ? moduleOfPath(pathname) : null;
  const primary = [...(platform ? [PLATFORM_NAV] : []), ...PRIMARY.filter(allowed)];
  const plan = navPlan(role, user.isClinician);
  const groups = plan.order.map((key) => ({ key, label: GROUPS[key].label, items: GROUPS[key].items.filter(allowed) })).filter((g) => g.items.length > 0);
  const items = [...primary, ...groups.flatMap((g) => g.items)];
  // The most specific match wins (the price list sits under Finance).
  const current = items
    .map((n) => ({ n, length: Math.max(0, ...[n.href, ...(n.also ?? [])].filter((href) => isActive(pathname, href)).map((href) => href.length)) }))
    .filter((m) => m.length > 0)
    .sort((a, b) => b.length - a.length)[0]?.n;
  const title = current?.label ?? PAGE_TITLES.find(([prefix]) => pathname.startsWith(prefix))?.[1] ?? "Dashboard";
  const [open, setOpen] = useState(false);

  // The groups someone opened or closed, kept in the browser. Read after the page is on screen,
  // never during hydration: the server does not know them, and a click on a group while the
  // page's scripts are still taking over (a quick hand after signing in) would otherwise change
  // what React is checking against the server's HTML and make it throw the page away (#418).
  const [choices, setChoices] = useState<Partial<Record<GroupKey, boolean>>>({});
  useEffect(() => {
    const read = () => setChoices(parseGroups(readGroups()));
    read();
    return subscribeGroups(read);
  }, []);
  // The group of the page on screen opens when you arrive on that page, even if it was closed
  // before: otherwise the page you are on is hidden from the menu. Closing it again holds until
  // you leave the page. (Starts the same on the server and in the browser, so it is safe to hydrate.)
  const [shutOn, setShutOn] = useState<string | null>(null);
  const isOpen = (key: GroupKey, holdsCurrent: boolean) => (holdsCurrent ? shutOn !== pathname : (choices[key] ?? plan.open.includes(key)));
  function toggleGroup(key: GroupKey, next: boolean, holdsCurrent = false) {
    if (holdsCurrent) setShutOn(next ? null : pathname);
    const value = { ...choices, [key]: next };
    setChoices(value);
    try {
      localStorage.setItem(GROUPS_KEY, JSON.stringify(value));
    } catch {
      // storage may be unavailable (private mode); the choice just won't persist
    }
    window.dispatchEvent(new Event(GROUPS_EVENT));
  }

  // When someone signs out (or in) in another tab, or the browser restores this
  // page from its back-forward cache after a sign-out, reload: the server then
  // shows the sign-in page, never the previous person's screens.
  useEffect(() => {
    const stop = onAuthChange(() => window.location.reload());
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => {
      stop();
      window.removeEventListener("pageshow", onShow);
    };
  }, []);

  // "/" puts the cursor in the patient search, unless something is being typed.
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (!searchRef.current || searchRef.current.offsetParent === null) return;
      e.preventDefault();
      searchRef.current.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const canSearch = can(role, "patients:read");

  const link = (item: NavItem) => {
    const active = item === current;
    const Icon = item.icon;
    return (
      <Link
        key={item.href}
        href={item.href}
        aria-current={active ? "page" : undefined}
        onClick={() => setOpen(false)}
        className={cn(
          "flex min-h-11 items-center gap-3 rounded-md px-3 text-[0.9375rem] transition-colors lg:min-h-10",
          active ? "bg-card font-medium text-foreground" : "text-foreground/85 hover:bg-muted hover:text-foreground",
        )}
      >
        <Icon className={cn("h-[1.125rem] w-[1.125rem] shrink-0", active ? "text-accent" : "text-muted-foreground")} aria-hidden="true" />
        <span className="truncate">{item.label}</span>
      </Link>
    );
  };

  const nav = (
    <nav className="thin-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-20 pt-3" aria-label="Main">
      <div className="space-y-0.5">{primary.map(link)}</div>
      {groups.map((group) => {
        const holdsCurrent = Boolean(current && group.items.includes(current));
        const expanded = isOpen(group.key, holdsCurrent);
        const id = `nav-group-${group.key}`;
        return (
          <div key={group.key} className="mt-4">
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={id}
              onClick={() => toggleGroup(group.key, !expanded, holdsCurrent)}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-3 text-xs font-medium uppercase tracking-wide text-muted-foreground transition-colors hover:text-foreground lg:min-h-8"
            >
              <span className="flex items-center gap-1.5">
                {group.label}
                {/* A closed group still says that the current page is inside it. */}
                {!expanded && holdsCurrent ? <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" /> : null}
              </span>
              <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", !expanded && "-rotate-90")} aria-hidden="true" />
            </button>
            {expanded ? (
              <div id={id} className="mt-0.5 space-y-0.5">
                {group.items.map(link)}
              </div>
            ) : null}
          </div>
        );
      })}
    </nav>
  );

  const brand = (
    <div className="flex h-14 min-w-0 shrink-0 items-center gap-2.5 px-5">
      {/* Tenant logo from branding, else the default in /public/logo.png */}
      <img src={logoUrl || "/logo.png"} alt="" width={28} height={28} className="h-7 w-7 shrink-0 rounded-md object-contain" />
      <div className="min-w-0 leading-tight">
        <p className="truncate font-display text-sm font-medium">{productName}</p>
        <p className="truncate text-xs text-muted-foreground" title={tenantName}>
          {tenantName}
        </p>
      </div>
    </div>
  );

  return (
    <HiddenModulesProvider value={hiddenModules}>
    <div className="flex min-h-screen bg-background">
      <aside className="cm-navy sticky top-0 hidden h-screen w-60 shrink-0 flex-col bg-sidebar lg:flex">
        {brand}
        {nav}
      </aside>

      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-charcoal-slate/40 lg:hidden" />
          <DialogPrimitive.Content className="cm-navy fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col bg-sidebar shadow-xl focus:outline-none lg:hidden">
            <DialogPrimitive.Title className="sr-only">Navigation</DialogPrimitive.Title>
            <div className="flex shrink-0 items-center justify-between pr-2">
              {brand}
              <DialogPrimitive.Close className="rounded-md p-2.5 text-muted-foreground hover:bg-card/60" aria-label="Close navigation">
                <X className="h-5 w-5" />
              </DialogPrimitive.Close>
            </div>
            {nav}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="cm-navy sticky top-0 z-30 flex h-14 items-center justify-between gap-3 bg-sidebar px-4 sm:px-6">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <DialogPrimitive.Trigger asChild>
                <button className="-ml-1.5 rounded-md p-2.5 text-muted-foreground hover:bg-muted lg:hidden" aria-label="Open navigation">
                  <Menu className="h-5 w-5" />
                </button>
              </DialogPrimitive.Trigger>
              {/* The page says its own name below; the bar names it for assistive technology and the browser's outline. */}
              <h1 className="sr-only">{title}</h1>
              {/* Without the rail (a small screen) the bar carries the clinic's brand. */}
              <Link href="/dashboard" className="flex min-w-0 items-center gap-2 rounded-md lg:hidden">
                <img src={logoUrl || "/logo.png"} alt="" width={24} height={24} className="h-6 w-6 shrink-0 rounded-md object-contain" />
                <span className="truncate font-display text-sm font-medium">{productName}</span>
              </Link>
              {canSearch ? (
                <form
                  role="search"
                  action="/dashboard/patients"
                  method="get"
                  className="relative hidden w-full max-w-sm lg:block"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const q = searchRef.current?.value.trim() ?? "";
                    router.push(q ? `/dashboard/patients?q=${encodeURIComponent(q)}` : "/dashboard/patients");
                  }}
                >
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                  <input
                    ref={searchRef}
                    type="search"
                    name="q"
                    aria-label="Find a patient"
                    placeholder="Find a patient: name, phone or e-mail"
                    className="h-9 w-full rounded-lg border border-input bg-card pl-8 pr-9 text-sm placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <kbd className="pointer-events-none absolute right-2 top-1/2 hidden h-5 -translate-y-1/2 items-center rounded border border-border bg-muted px-1.5 font-sans text-xs font-medium text-muted-foreground xl:inline-flex" aria-hidden="true">
                    /
                  </kbd>
                </form>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              {canSearch ? (
                <Link href="/dashboard/patients" className="rounded-md p-2.5 text-muted-foreground hover:bg-muted lg:hidden" aria-label="Find a patient">
                  <Search className="h-5 w-5" />
                </Link>
              ) : null}
              <Link href="/dashboard/guide" className={buttonVariants({ variant: "ghost", size: "icon" })} aria-label="How do I…" title="How do I…">
                <LifeBuoy className="h-4 w-4" />
              </Link>
              <Link
                href="/dashboard/settings"
                className={cn(buttonVariants({ variant: "ghost", size: "icon" }), pathname.startsWith("/dashboard/settings") || pathname.startsWith("/dashboard/audit") ? "bg-muted text-foreground" : undefined)}
                aria-label="Settings"
                title="Settings"
              >
                <Settings className="h-4 w-4" />
              </Link>
              <NotificationBell />
              <ThemeToggle />
              <UserMenu user={user} />
            </div>
          </header>
          <main className="flex-1 p-4 sm:p-6">
            {closed ? (
              <div className="mx-auto mt-10 max-w-md rounded-lg border border-border bg-card p-6 text-center" data-testid="module-off">
                <h2 className="font-display text-lg font-medium">{closed.label} is switched off</h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  This clinic does not use this module. {canManageModules ? "Switch it back on in Settings, Modules." : "The clinic owner can switch it back on in Settings."}
                </p>
                <div className="mt-4 flex justify-center gap-2">
                  <Link href="/dashboard" className={buttonVariants({ variant: "outline" })}>
                    Back to the dashboard
                  </Link>
                  {canManageModules ? (
                    <Link href="/dashboard/settings?tab=modules" className={buttonVariants({ variant: "primary" })}>
                      Open Modules
                    </Link>
                  ) : null}
                </div>
              </div>
            ) : (
              children
            )}
          </main>
        </div>
      </DialogPrimitive.Root>
      {/* The clinic's AI, for clinicians, at the bottom left of every screen. */}
      <AssistantDock
        chat={can(role, "ai:assistant") && user.isClinician && !hiddenModules.includes("assistant")}
        evidence={can(role, "evidence:read") && user.isClinician && !hiddenModules.includes("evidence")}
      />
    </div>
    </HiddenModulesProvider>
  );
}

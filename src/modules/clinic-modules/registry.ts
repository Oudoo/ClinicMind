/**
 * The parts of the application a clinic can switch off (Settings, Modules): every page of the
 * menu outside the three everyone needs (Dashboard, Calendar, Patients) and the settings
 * themselves. A hidden module leaves the menu, its page says it is switched off, and the cards
 * and reminders that lead to it are not shown. It hides nothing from the database and changes
 * no permission: switching it back on brings everything back as it was.
 *
 * No server imports: the menu (a client component) and the settings page share this list.
 */
export type ModuleGroupKey = "main" | "desk" | "clinical" | "money";

export interface ClinicModule {
  /** Stable name stored in the clinic's settings. */
  key: string;
  label: string;
  group: ModuleGroupKey;
  /** Its page; pages under it belong to it too. */
  href: string;
  /** Other pages that belong to it (the suppliers to the expenses). */
  also?: string[];
  /** Only this exact address is its page (Finance sits above pages that are modules of their own). */
  exact?: boolean;
  /** What it is for, in a few words. */
  hint: string;
}

export const MODULE_GROUPS: { key: ModuleGroupKey; label: string; hint: string }[] = [
  { key: "main", label: "General", hint: "Tools beside the everyday pages." },
  { key: "desk", label: "Front desk", hint: "Messages, leads and the call lists." },
  { key: "clinical", label: "Clinical", hint: "Consultations, plans, lab work and aftercare." },
  { key: "money", label: "Money", hint: "Billing, the cash drawer, expenses and the accounts." },
];

export const CLINIC_MODULES: ClinicModule[] = [
  { key: "reports", label: "Reports", group: "main", href: "/dashboard/reports", hint: "Figures and charts across the clinic." },
  { key: "assistant", label: "AI assistant", group: "main", href: "/dashboard/assistant", also: ["/dashboard/clinic-ai"], hint: "The assistant that answers from the clinic's records." },

  { key: "conversations", label: "Conversations", group: "desk", href: "/dashboard/conversations", hint: "WhatsApp and other messages with patients." },
  // Follow-ups are the leads page open on its follow-ups tab: one module, two menu entries.
  { key: "leads", label: "Leads and follow-ups", group: "desk", href: "/dashboard/leads", also: ["/dashboard/follow-ups"], hint: "Enquiries on their way to a first booking, and the calls due on them." },
  { key: "recalls", label: "Recalls", group: "desk", href: "/dashboard/recalls", hint: "Patients due back for a review or a session." },

  { key: "consultations", label: "Consultations", group: "clinical", href: "/dashboard/consultations", also: ["/dashboard/safety"], hint: "Recorded visits and the notes to sign." },
  { key: "quotes", label: "Treatment plans", group: "clinical", href: "/dashboard/quotes", hint: "Plans and quotes given to patients." },
  { key: "lab", label: "Lab work", group: "clinical", href: "/dashboard/lab", hint: "Orders sent to labs and their results." },
  { key: "concierge", label: "Concierge", group: "clinical", href: "/dashboard/concierge", hint: "Check-ins with patients after a procedure." },
  { key: "evidence", label: "Evidence library", group: "clinical", href: "/dashboard/evidence", hint: "Clinical references and research." },

  { key: "invoices", label: "Invoices", group: "money", href: "/dashboard/finance/invoices", hint: "Invoices issued to patients." },
  { key: "cash", label: "Cash drawer", group: "money", href: "/dashboard/finance/cash", hint: "The cashier's shift and its count. While it is off, money is taken without a shift; a shift left open is closed when it is back on." },
  { key: "unbilled", label: "Not billed", group: "money", href: "/dashboard/finance/unbilled", hint: "Work done that is on no invoice yet." },
  { key: "instalments", label: "Instalments", group: "money", href: "/dashboard/finance/instalments", hint: "Payment plans and what is overdue." },
  { key: "deposits", label: "Deposits to collect", group: "money", href: "/dashboard/finance/deposits", hint: "Deposits not paid yet for upcoming visits." },
  { key: "insurance", label: "Insurance", group: "money", href: "/dashboard/finance/insurance", hint: "Insurers, cover and claims." },
  { key: "finance", label: "Finance", group: "money", href: "/dashboard/finance", exact: true, hint: "The day's money at a glance." },
  { key: "expenses", label: "Expenses", group: "money", href: "/dashboard/finance/expenses", also: ["/dashboard/finance/suppliers"], hint: "Bills, suppliers and what is owed to them." },
  { key: "inventory", label: "Inventory", group: "money", href: "/dashboard/finance/inventory", hint: "Stock, its alarm levels and its value." },
  { key: "doctor-pay", label: "Doctor pay", group: "money", href: "/dashboard/finance/doctor-pay", hint: "Pay statements, and each doctor's own." },
  { key: "finance-reports", label: "Finance reports", group: "money", href: "/dashboard/finance/reports", hint: "Profit and loss, balance sheet and the monthly reports." },
];

export const MODULE_KEYS: readonly string[] = CLINIC_MODULES.map((m) => m.key);

const under = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** The module a page belongs to, if any: the most specific match (an invoice under Invoices, not Finance). */
export function moduleOfPath(pathname: string): ClinicModule | null {
  const path = pathname.split(/[?#]/)[0] ?? pathname;
  let best: { module: ClinicModule; length: number } | null = null;
  for (const m of CLINIC_MODULES) {
    for (const href of [m.href, ...(m.also ?? [])]) {
      const hit = m.exact && href === m.href ? path === href : under(path, href);
      if (hit && (!best || href.length > best.length)) best = { module: m, length: href.length };
    }
  }
  return best?.module ?? null;
}

/** Is the page (or the link) behind a module this clinic switched off? */
export function isHiddenPath(pathname: string, hidden: readonly string[]): boolean {
  if (!hidden.length) return false;
  const m = moduleOfPath(pathname);
  return Boolean(m && hidden.includes(m.key));
}

/**
 * A style sheet that takes every link into a hidden module off the screen, wherever a page
 * happens to carry one. The pages leave their own cards and buttons out (the patient record,
 * the dashboard, the payment forms); this is the net under them, so that no link anywhere
 * leads to a module the clinic switched off. Empty when nothing is hidden.
 */
export function hiddenLinkCss(hidden: readonly string[]): string {
  const selectors: string[] = [];
  for (const m of CLINIC_MODULES) {
    if (!hidden.includes(m.key)) continue;
    for (const href of [m.href, ...(m.also ?? [])]) {
      selectors.push(`a[href="${href}"]`, `a[href^="${href}?"]`, `a[href^="${href}#"]`);
      if (!(m.exact && href === m.href)) selectors.push(`a[href^="${href}/"]`);
    }
  }
  // No module's pages sit under another's unless that one is `exact` (Finance); a test holds this.
  return selectors.length ? `${selectors.join(",")}{display:none !important}` : "";
}

/** Only known keys, once each, in the list's order. */
export function normalizeHidden(raw: unknown): string[] {
  const asked = new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : []);
  return MODULE_KEYS.filter((key) => asked.has(key));
}

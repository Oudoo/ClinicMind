import { expect, type Page } from "@playwright/test";

export const DEMO_EMAIL = process.env.E2E_EMAIL ?? "owner@demo.clinic";
export const DEMO_PASSWORD = process.env.E2E_PASSWORD ?? "Demo-Clinic-2026!";
export const OWNER_STATE = "e2e/.auth/owner.json";
export const ANONYMOUS = { cookies: [], origins: [] };

export async function signIn(page: Page, email = DEMO_EMAIL, password = DEMO_PASSWORD) {
  await page.goto("/login");
  await page.getByLabel(/e-?mail/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  // Signing in loads the dashboard as a new document. Until its scripts run, a click on a menu
  // goes nowhere: on a live site that takes a second or so, on this machine no time at all.
  await page.waitForLoadState("load");
}

/**
 * Opens every group of the menu, so each link in it can be found: the groups a role does not
 * work in every day start closed. The choice is kept in the browser, so once per sign-in is enough.
 */
export async function openMenuGroups(page: Page): Promise<void> {
  const closed = page.getByRole("navigation", { name: "Main" }).locator('button[aria-expanded="false"]');
  while (await closed.count()) await closed.first().click();
}

/**
 * The modules the clinic under test switched off (Settings, Modules). On a live demo its owner may
 * hide some: the suite then checks the pages that are left instead of failing on the hidden ones.
 */
export async function hiddenModules(page: Page): Promise<string[]> {
  const res = await page.request.get("/api/tenant/modules");
  if (!res.ok()) return [];
  const body = (await res.json()) as { hidden?: unknown };
  return Array.isArray(body.hidden) ? body.hidden.filter((k): k is string => typeof k === "string") : [];
}

/** Tests that change the clinic's settings run only against a server of our own, never a live demo. */
export const OWN_SERVER = /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.E2E_BASE_URL ?? "http://localhost:3000");

/** A page's markup as a list of tags and texts: scripts, styles, templates and React's own comments left out. */
function markupTokens(html: string): string[] {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<template[\s\S]*?<\/template>/gi, "")
    .replace(/<!doctype[^>]*>/gi, "")
    .split(/(?=<)/)
    .map((t) => t.replace(/\s+/g, " ").replace(/\s*\/>$/, ">").trim())
    .map((t) => (t.startsWith("<") ? t.replace(/^<\/?[^\s>]+|\s[^\s=>]+(?==)/g, (m) => m.toLowerCase()) : t))
    .filter(Boolean);
}

/** The first place the page the browser shows differs from the markup the server sent, with a little around it; null when they agree. */
export function firstMarkupDifference(sent: string, shown: string): { server: string[]; client: string[] } | null {
  const server = markupTokens(sent);
  const client = markupTokens(shown);
  for (let i = 0; i < Math.max(server.length, client.length); i++) {
    if (server[i] === client[i]) continue;
    const around = (list: string[]) => list.slice(Math.max(0, i - 3), i + 4).map((t, k) => `${k === Math.min(i, 3) ? "→ " : "  "}${t.slice(0, 170)}`);
    return { server: around(server), client: around(client) };
  }
  return null;
}

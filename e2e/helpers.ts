import { createHash } from "node:crypto";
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

/**
 * What a page loaded besides its own markup: every script and stylesheet with its status, size,
 * a fingerprint of its content and how the cache in front answered, plus requests that failed and
 * errors the browser's console printed. Two loads compared by this say whether the same address
 * brought different content, or a file was missing.
 */
export function watchResources(page: Page): { read: () => Promise<Map<string, string>>; trouble: string[] } {
  const pending: Promise<[string, string]>[] = [];
  const trouble: string[] = [];
  page.on("response", (r) => {
    const type = r.request().resourceType();
    if (type !== "script" && type !== "stylesheet") return;
    const path = new URL(r.url()).pathname;
    const h = r.headers();
    // Who sent it: the app process (by its tag) or the web server in front, and how the cache answered.
    const cache = `${h["x-hcdn-cache-status"] ?? h["x-litespeed-cache"] ?? h["cf-cache-status"] ?? "-"} by:${h["x-app-instance"] ?? h["server"] ?? "?"}`;
    if (r.status() >= 400) trouble.push(`${r.status()} ${path}`);
    pending.push(
      r.body().then(
        (b) => [path, `${r.status()} ${b.length}b ${createHash("sha1").update(b).digest("hex").slice(0, 10)} cache:${cache}`],
        () => [path, `${r.status()} (no body) cache:${cache}`],
      ),
    );
  });
  page.on("requestfailed", (r) => trouble.push(`failed ${new URL(r.url()).pathname}: ${r.failure()?.errorText ?? "?"}`));
  page.on("console", (m) => {
    if (m.type() === "error") trouble.push(`console: ${m.text().split("\n")[0]!.slice(0, 200)}`);
  });
  return { read: async () => new Map(await Promise.all(pending)), trouble };
}

/** How one load's files differ from another's: missing, extra, or the same address with other content. */
export function resourceDifferences(clean: Map<string, string>, other: Map<string, string>): string[] {
  const lines: string[] = [];
  const content = (v: string) => v.replace(/ cache:.*$/, "");
  for (const [path, v] of other) {
    const c = clean.get(path);
    if (c === undefined) lines.push(`only on this load: ${path} ${v}`);
    else if (content(c) !== content(v)) lines.push(`same address, other content: ${path} ${v} (clean: ${c})`);
  }
  for (const [path, v] of clean) if (!other.has(path)) lines.push(`only on the clean load: ${path} ${v}`);
  return lines;
}

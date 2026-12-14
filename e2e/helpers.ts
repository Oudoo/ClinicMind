import { createHash } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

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

// React's own script names the place: the variables it keeps for the element it is under and the
// node it is at, then the function that raises the error. One call is added at its start.
const REACT_PLACE = /var (\w+)=null,(\w+)=null,(\w+)=!1,(\w+)=null,(\w+)=!1,(\w+)=Error\((\w+)\(519\)\);function (\w+)\((\w+)\)\{/;

/** The address of the script of React's that raises the takeover error, among those a page names; null when none does. */
export async function findReactScript(request: APIRequestContext, pagePath: string): Promise<string | null> {
  const html = await (await request.get(pagePath)).text();
  const scripts = [...new Set([...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)].map((m) => m[1]!))];
  for (const src of scripts) {
    const body = await (await request.get(src)).text().catch(() => "");
    if (REACT_PLACE.test(body)) return new URL(src, "http://x").pathname;
  }
  return null;
}

/**
 * What React was matching when it gave up taking the server's markup over. Its error (418) says
 * only that it did; this reads, at that moment, the element it was looking for, where in the page,
 * the nodes it had to choose from, and what had happened in the page until then (files arriving,
 * nodes added to the head and the body, the first key press). It works by adding one line to
 * React's own script on its way to the browser, so nothing on the server changes.
 */
export async function traceTakeover(page: Page, reactScript: string | null): Promise<{ read: () => Promise<{ instrumented: boolean; miss: string[] | null; events: string[] }> }> {
  let instrumented = false;
  await page.addInitScript(() => {
    const started = performance.now();
    const at = () => `${Math.round(performance.now() - started)}ms`.padStart(7);
    const KEYS = ["id", "class", "src", "href", "rel", "name", "type", "hidden", "async", "nomodule", "data-precedence", "data-webpack"];
    const node = (n: Node | null | undefined): string => {
      if (!n) return "nothing";
      if (n.nodeType === 8) return `<!--${(n as Comment).data.slice(0, 20)}-->`;
      if (n.nodeType === 3) return `text ${JSON.stringify((n as Text).data.slice(0, 20))}`;
      const e = n as Element;
      return `<${e.nodeName.toLowerCase()}${KEYS.map((k) => (e.hasAttribute?.(k) ? ` ${k}="${String(e.getAttribute(k)).slice(-48)}"` : "")).join("")}>`;
    };
    const state = { miss: null as string[] | null, events: [] as string[] };
    (window as unknown as { __takeover: typeof state }).__takeover = state;
    const note = (text: string) => {
      if (state.events.length < 140) state.events.push(`${at()}  ${text}`);
    };
    new MutationObserver((records) => {
      for (const r of records) {
        const where = r.target === document.head ? "head" : r.target === document.body ? "body" : null;
        if (!where) continue;
        r.addedNodes.forEach((n) => note(`+ ${where} ${node(n)}`));
        r.removedNodes.forEach((n) => note(`- ${where} ${node(n)}`));
      }
    }).observe(document, { childList: true, subtree: true });
    document.addEventListener("readystatechange", () => note(`document ${document.readyState}`));
    for (const type of ["focusin", "input", "keydown", "click"]) {
      let seen = false;
      window.addEventListener(type, () => { if (!seen) note(`first ${type}`); seen = true; }, true);
    }
    window.addEventListener("error", (e) => note(`ERROR ${String(e.message).slice(0, 60)}`));
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) note(`arrived ${entry.name.split("/").pop()!.replace(/-[0-9a-f]{16}/, "").slice(0, 40)} (asked at ${Math.round(entry.startTime)}ms, here at ${Math.round((entry as PerformanceResourceTiming).responseEnd)}ms)`);
      }).observe({ type: "resource", buffered: true });
    } catch {
      // no resource timing: the rest still holds
    }
    type Fiber = { tag: number; type: unknown; elementType?: unknown; pendingProps?: Record<string, unknown>; return: Fiber | null; stateNode?: unknown };
    const named = (f: Fiber | null): string => {
      if (!f) return "nothing";
      if (typeof f.type === "string") return f.type;
      const t = f.type as { displayName?: string; name?: string } | null;
      return t?.displayName || t?.name || `(${f.tag})`;
    };
    (window as unknown as { __hmDbg: unknown }).__hmDbg = (fiber: Fiber, parent: Fiber | null, next: Node | null, inSingleton: boolean) => {
      if (state.miss) return;
      const props = fiber.pendingProps && typeof fiber.pendingProps === "object" ? Object.keys(fiber.pendingProps).filter((k) => k !== "children").slice(0, 8).map((k) => { const v = fiber.pendingProps![k]; return `${k}=${typeof v === "string" ? JSON.stringify(v.slice(0, 48)) : typeof v}`; }).join(" ") : "";
      const chain: string[] = [];
      let host: Element | null = null;
      for (let f = fiber.return, i = 0; f && i < 40; f = f.return, i++) {
        const sn = f.stateNode as { nodeType?: number; containerInfo?: Node } | null;
        const isHost = (f.tag === 5 || f.tag === 27) && sn?.nodeType === 1;
        if (i < 14) chain.push(isHost ? `<${named(f)}>` : named(f));
        if (!host && isHost) host = sn as unknown as Element;
      }
      state.miss = [
        `at ${at().trim()}, document ${document.readyState}: looking for <${named(fiber)}${props ? ` ${props}` : ""}>`,
        `inside (nearest first): ${chain.join(" ‹ ")}`,
        `React's place in the page: ${node(next)}${next?.parentNode ? ` in ${node(next.parentNode)}` : ""}; ${inSingleton ? "may skip nodes it does not know (head, body)" : "must match the next node"}; under ${named(parent)}`,
        `the nodes of ${host ? node(host) : "?"}: ${host ? Array.from(host.childNodes).slice(0, 30).map(node).join(" ") : "?"}`,
        `head: ${Array.from(document.head.childNodes).map(node).join(" ")}`,
        `body: ${Array.from(document.body?.childNodes ?? []).slice(0, 24).map(node).join(" ")}`,
      ];
      note("React gives up matching here");
    };
  });
  // Only React's own script is touched, so every other file keeps its real timing.
  if (reactScript) {
    await page.route(`**${reactScript}`, async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      if (!REACT_PLACE.test(body)) return route.fulfill({ response });
      instrumented = true;
      const patched = body.replace(REACT_PLACE, (all: string, parent: string, next: string, _a: string, _b: string, singleton: string, _c: string, _d: string, _fn: string, fiber: string) => `${all}try{window.__hmDbg&&window.__hmDbg(${fiber},${parent},${next},${singleton})}catch(_){}`);
      const headers = { ...response.headers() };
      delete headers["content-encoding"];
      delete headers["content-length"];
      return route.fulfill({ status: response.status(), headers, body: patched });
    });
  }
  return {
    read: async () => {
      const state = await page.evaluate(() => (window as unknown as { __takeover?: { miss: string[] | null; events: string[] } }).__takeover ?? { miss: null, events: [] }).catch(() => ({ miss: null, events: [] }));
      return { instrumented, ...state };
    },
  };
}

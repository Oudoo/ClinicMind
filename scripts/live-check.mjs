// Walks a running ClinicMind as each demo account and reports every page that raises a script
// error, a server error or a hydration mismatch, with the first difference between the HTML the
// server sent and the page the browser ended up with. Read only. Prints demo data only, never a
// cookie or a password.
//
//   E2E_BASE_URL=https://cm.growcdx.com E2E_PASSWORD=… node scripts/live-check.mjs [account…]
//
// Exits 1 when any page errs, so the "Live check" workflow turns red.
import { chromium } from "@playwright/test";

const BASE = (process.env.E2E_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const PASSWORD = process.env.E2E_PASSWORD ?? "Demo-Clinic-2026!";
const ACCOUNTS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["owner@demo.clinic", "doctor@demo.clinic", "nurse@demo.clinic", "reception@demo.clinic", "ai@demo.clinic"];

/** The HTML as a list of tags and texts, scripts, styles and React's own comments left out. */
function tokens(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<template[\s\S]*?<\/template>/gi, "")
    .replace(/<!doctype[^>]*>/gi, "")
    .split(/(?=<)/)
    .map((t) => t.replace(/\s+/g, " ").replace(/\s*\/>$/, ">").trim())
    // Tag and attribute names as the browser serialises them (lower case), the text as it is.
    .map((t) => (t.startsWith("<") ? t.replace(/^<\/?[^\s>]+|\s[^\s=>]+(?==)/g, (m) => m.toLowerCase()) : t))
    .filter(Boolean);
}

/** The first place the two token lists differ, with a little context around it. */
function firstDifference(server, client) {
  const n = Math.max(server.length, client.length);
  for (let i = 0; i < n; i += 1) {
    if (server[i] !== client[i]) {
      const around = (list) => list.slice(Math.max(0, i - 3), i + 4).map((t, k) => `${k === Math.min(i, 3) ? "→ " : "  "}${t.slice(0, 160)}`);
      return { at: i, server: around(server), client: around(client) };
    }
  }
  return null;
}

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
let failures = 0;

for (const email of ACCOUNTS) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`script error: ${e.message.split("\n")[0].slice(0, 160)}`));
  page.on("response", (r) => {
    if (r.status() >= 500) errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });

  const login = await page.goto(`${BASE}/login`, { waitUntil: "networkidle" }).catch(() => null);
  const emailField = page.getByLabel(/e-?mail/i);
  if (!(await emailField.waitFor({ timeout: 20_000 }).then(() => true, () => false))) {
    console.log(`\n${email}: no sign-in form at /login (status ${login?.status() ?? "none"}, now at ${page.url().replace(BASE, "")})`);
    console.log(`       page says: ${(await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300)}`);
    failures += 1;
    await context.close();
    continue;
  }
  // The last full document the server sent: the sign-in redirect lands on the dashboard as a new
  // document, and a hydration error there would otherwise go unreported.
  let lastDocument = "";
  page.on("response", (r) => {
    if (r.request().resourceType() === "document" && r.status() < 400) r.text().then((t) => (lastDocument = t)).catch(() => {});
  });
  await emailField.fill(email);
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  try {
    await page.waitForURL(/\/(dashboard|platform)/, { timeout: 30_000 });
  } catch {
    console.log(`\n${email}: could not sign in (${page.url().replace(BASE, "")})`);
    console.log(`       page says: ${(await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300)}`);
    failures += 1;
    await context.close();
    continue;
  }

  // Like the e2e suite: open the closed menu groups straight away, as a person would, without
  // waiting for the page's scripts. A click before they run does nothing and is tried again.
  const menu = page.locator('nav[aria-label="Main"]');
  const closed = menu.locator('button[aria-expanded="false"]');
  for (let i = 0; i < 20 && (await closed.count()); i += 1) await closed.first().click({ timeout: 5_000 }).catch(() => {});
  await page.waitForLoadState("load").catch(() => {});
  await page.waitForTimeout(1_000);
  const landing = new URL(page.url()).pathname;
  if (errors.length) {
    failures += 1;
    console.log(`\n${email}: FAIL while signing in and landing on ${landing}`);
    for (const e of errors) console.log(`       ${e}`);
    if (lastDocument) {
      const diff = firstDifference(tokens(lastDocument), tokens(await page.evaluate(() => document.documentElement.outerHTML)));
      if (diff) {
        console.log(`       first difference at token ${diff.at}`);
        console.log("       server sent:");
        for (const l of diff.server) console.log(`         ${l}`);
        console.log("       browser has:");
        for (const l of diff.client) console.log(`         ${l}`);
      } else console.log("       no difference found in the markup (scripts, styles and comments ignored)");
    }
    errors.length = 0;
  }

  let paths = [landing];
  if (await menu.count()) {
    paths = [...new Set(await menu.locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? "").filter((h) => h.startsWith("/"))))];
  } else {
    console.log(`\n${email}: no main menu on ${landing}; page says: ${(await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300)}`);
  }
  console.log(`\n${email}: ${paths.length} pages`);

  for (const path of paths) {
    const before = errors.length;
    const response = await page.goto(`${BASE}${path}`).catch(() => null);
    await page.waitForTimeout(1_200);
    const sent = response ? await response.text().catch(() => "") : "";
    const fresh = errors.slice(before);
    const errorPage = await page.getByText("This page could not be shown").count();
    if (!fresh.length && !errorPage) {
      console.log(`  ok   ${path}`);
      continue;
    }
    failures += 1;
    console.log(`  FAIL ${path}`);
    for (const e of fresh) console.log(`       ${e}`);
    if (errorPage) console.log("       the error page is shown");
    if (fresh.some((e) => /418|422|423|425|hydrat/i.test(e)) && sent) {
      const now = await page.evaluate(() => document.documentElement.outerHTML);
      const diff = firstDifference(tokens(sent), tokens(now));
      if (diff) {
        console.log(`       first difference at token ${diff.at}`);
        console.log("       server sent:");
        for (const l of diff.server) console.log(`         ${l}`);
        console.log("       browser has:");
        for (const l of diff.client) console.log(`         ${l}`);
      } else {
        console.log("       no difference found in the markup (scripts, styles and comments ignored)");
      }
    }
  }
  await context.close();
}

await browser.close();
console.log(failures ? `\n${failures} problem(s)` : "\nEvery page opened cleanly.");
process.exit(failures ? 1 : 0);

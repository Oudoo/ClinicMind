import { test, expect, type Page } from "@playwright/test";
import { ANONYMOUS, DEMO_PASSWORD, firstMarkupDifference, openMenuGroups, resourceDifferences, watchResources } from "./helpers";

/**
 * Every other demo account, and every page its menu offers: each opens with its heading, without
 * the error page, a script error or a server error. Read only, so it also runs against a live
 * demo (the Hostinger workflow does, after a deploy).
 */
const ACCOUNTS = ["doctor@demo.clinic", "nurse@demo.clinic", "reception@demo.clinic", "ai@demo.clinic", "platform@demo.clinic"];

function watch(page: Page): string[] {
  const errors: string[] = [];
  // Named with the page it happened on: a live check has no other way to say where.
  page.on("pageerror", (e) => errors.push(`script error on ${new URL(page.url()).pathname}: ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 500) errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  return errors;
}

/**
 * The sign-in page as the server sent it on a load that raised no script error. A load that does
 * raise one is described against it: whether what was sent differs (something between the server
 * and the browser changed it, or another build answered) or is the same (the page's own scripts).
 */
let cleanSignIn: string | null = null;
let cleanFiles: Map<string, string> | null = null;
const TELLING_HEADERS = ["x-app-instance", "server", "cache-control", "age", "content-encoding", "x-cache", "cf-cache-status", "x-litespeed-cache", "x-hcdn-cache-status", "platform"];

function describeSignIn(html: string, headers: Record<string, string>): string {
  const sent = TELLING_HEADERS.filter((h) => headers[h]).map((h) => `${h}: ${headers[h]}`).join("; ");
  const whole = html.trimEnd().endsWith("</html>") ? "complete" : "cut short";
  if (cleanSignIn === null) return `sign-in page as sent: ${html.length} characters, ${whole}; no clean load to compare with; ${sent}`;
  if (cleanSignIn === html) return `sign-in page as sent: the same ${html.length} characters as a load without the error, ${whole}; ${sent}`;
  let at = 0;
  while (at < html.length && at < cleanSignIn.length && html[at] === cleanSignIn[at]) at++;
  const around = (text: string) => JSON.stringify(text.slice(Math.max(0, at - 80), at + 160));
  return `sign-in page as sent: ${html.length} characters (${cleanSignIn.length} without the error), ${whole}; first differs at ${at}: ${around(html)} where a clean load has ${around(cleanSignIn)}; ${sent}`;
}

test.use({ storageState: ANONYMOUS });

for (const email of ACCOUNTS) {
  test(`${email}: every page in the menu opens`, async ({ page }) => {
    const errors = watch(page);
    const resources = watchResources(page);
    const signIn = await page.goto("/login");
    const signInHtml = (await signIn?.text().catch(() => null)) ?? "";
    const signInHeaders = signIn?.headers() ?? {};
    await page.getByLabel(/e-?mail/i).fill(email);
    await page.getByLabel(/password/i).fill(DEMO_PASSWORD);
    // The sign-in page as the browser has it once its scripts took over, and the files it loaded.
    await expect(page.getByRole("button", { name: /sign in/i })).toBeEnabled();
    const shown = await page.evaluate(() => document.documentElement.outerHTML);
    const files = await resources.read();
    const trouble = [...resources.trouble];
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page).toHaveURL(/\/(dashboard|platform)/);
    if (errors.some((e) => e.includes("on /login"))) {
      errors.push(describeSignIn(signInHtml, signInHeaders));
      const difference = firstMarkupDifference(signInHtml, shown);
      errors.push(difference ? `the server sent: ${difference.server.join(" ")} | the browser has: ${difference.client.join(" ")}` : "no difference between the markup sent and the page shown");
      if (trouble.length) errors.push(`trouble while loading: ${trouble.join(" | ")}`);
      errors.push(cleanFiles ? `files against a clean load: ${resourceDifferences(cleanFiles, files).join(" | ") || "the same"}` : `files: ${[...files].map(([p, v]) => `${p} ${v}`).join(" | ")}`);
    } else if (signInHtml) {
      cleanSignIn ??= signInHtml;
      cleanFiles ??= files;
    }
    const menu = page.getByRole("navigation", { name: "Main" });
    if (await menu.count()) await openMenuGroups(page);
    const pages = (await menu.count())
      ? await menu.getByRole("link").evaluateAll((links) => [...new Set(links.map((a) => a.getAttribute("href") ?? "").filter((h) => h.startsWith("/")))])
      : [new URL(page.url()).pathname];
    expect(pages.length).toBeGreaterThan(0);
    for (const path of pages) {
      await page.goto(path);
      // The page's own heading, not the name the top bar gives it for screen readers.
      const content = (await page.locator("main").count()) ? page.locator("main") : page.locator("body");
      await expect.soft(content.getByRole("heading").first(), path).toBeVisible();
      await expect.soft(page.getByText("This page could not be shown"), path).toHaveCount(0, { timeout: 1_000 });
    }
    expect(errors).toEqual([]);
  });
}

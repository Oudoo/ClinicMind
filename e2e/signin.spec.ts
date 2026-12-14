import { test, expect } from "@playwright/test";
import { ANONYMOUS, OWN_SERVER, findReactScript, firstMarkupDifference, resourceDifferences, traceTakeover, watchResources } from "./helpers";

/**
 * The sign-in page, load after load, each in a browser that has never seen the site: its scripts
 * take the page over without an error. Against a deployed site this runs for a few minutes, since
 * that is when it has gone wrong: in the minutes after the app was restarted.
 *
 * The host runs more processes of the app when requests pile up, and both failures seen so far came
 * with two of them serving at once, so between loads the test sends a burst of requests together
 * to bring a second process up; every answer carries the tag of the process that sent it.
 *
 * When a load does raise an error, the report says what the server sent (against a load without
 * the error), where the page the browser ended up with first differs from it, and which server
 * process answered (by when it started, from the health probe), so the cause can be read off the
 * log of a failed run.
 */
const LOADS = OWN_SERVER ? 8 : 45;
const GAP_MS = OWN_SERVER ? 0 : 3_000;
/** Loads before which a burst is sent, and how many requests it holds. */
const BURST_BEFORE = OWN_SERVER ? [3] : [6, 12, 20, 30];
const BURST_SIZE = OWN_SERVER ? 8 : 24;
const HEADERS = ["server", "cache-control", "age", "content-encoding", "x-cache", "cf-cache-status", "x-litespeed-cache", "x-hcdn-cache-status", "platform", "vary", "etag"];

test("the sign-in page takes over without a script error, load after load", async ({ browser, request, baseURL }) => {
  test.setTimeout(LOADS * (GAP_MS + 8_000) + 120_000);
  const began = Date.now();
  let clean: string | null = null;
  let cleanFiles: Map<string, string> | null = null;
  const instances = new Set<string>();
  const timeline: string[] = [];
  const failures: string[] = [];
  const at = () => `+${Math.round((Date.now() - began) / 1000)}s`.padStart(6);
  const reactScript = await findReactScript(request, "/login");
  let cleanEvents: string[] | null = null;

  for (let load = 1; load <= LOADS; load++) {
    if (BURST_BEFORE.includes(load)) {
      const answers = await Promise.all(
        Array.from({ length: BURST_SIZE }, () => request.get("/login").then((r) => r.headers()["x-app-instance"] ?? `status ${r.status()}`, () => "no answer")),
      );
      const count = new Map<string, number>();
      for (const a of answers) count.set(a, (count.get(a) ?? 0) + 1);
      for (const a of answers) if (/^[0-9a-f]{6}$/.test(a)) instances.add(a);
      timeline.push(`${at()}  burst of ${BURST_SIZE} together, answered by ${[...count].map(([who, n]) => `${who} x${n}`).join(", ")}`);
    }

    const context = await browser.newContext({ baseURL, storageState: ANONYMOUS });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message.split("\n")[0]!.slice(0, 140)));
    const resources = watchResources(page);
    const trace = await traceTakeover(page, reactScript);
    const response = await page.goto("/login");
    const sent = (await response?.text().catch(() => "")) ?? "";
    const headers = response?.headers() ?? {};
    const who = headers["x-app-instance"] ?? "?";
    if (who !== "?") instances.add(who);
    // As a person or the other tests do: start typing as soon as the form is there. Every third
    // load leaves the form alone, to tell whether the typing has a part in an error.
    const typed = load % 3 !== 0;
    if (typed) await page.getByLabel(/e-?mail/i).fill("someone@example.test");
    await expect(page.getByRole("button", { name: /sign in/i })).toBeEnabled();
    await page.waitForTimeout(400);

    const files = await resources.read();
    const taken = await trace.read();
    if (!errors.length) {
      clean ??= sent;
      cleanFiles ??= files;
      cleanEvents ??= taken.events;
      timeline.push(`${at()}  ok     process ${who}  ${sent.length} characters${typed ? "" : "  (nothing typed)"}`);
    } else {
      timeline.push(`${at()}  ERROR  process ${who}  ${sent.length} characters${typed ? "" : "  (nothing typed)"}`);
      const shown = await page.evaluate(() => document.documentElement.outerHTML);
      const lines = [`load ${load} at ${at()}, process ${who}${typed ? "" : ", nothing typed"}: ${errors.join(" | ")}`];
      lines.push(`  headers: ${HEADERS.filter((h) => headers[h]).map((h) => `${h}: ${headers[h]}`).join("; ")}`);
      lines.push(`  as sent: ${sent.length} characters, ${sent.trimEnd().endsWith("</html>") ? "complete" : "cut short"}${clean === null ? "" : clean === sent ? ", the same as a load without the error" : `, a load without the error has ${clean.length}`}`);
      if (clean !== null && clean !== sent) {
        let i = 0;
        while (i < sent.length && i < clean.length && sent[i] === clean[i]) i++;
        lines.push(`  sent, from where it first differs: ${JSON.stringify(sent.slice(Math.max(0, i - 60), i + 200))}`);
        lines.push(`  clean, at the same place:          ${JSON.stringify(clean.slice(Math.max(0, i - 60), i + 200))}`);
      }
      lines.push(taken.miss ? "  where React gave up:" : `  where React gave up: not recorded (${taken.instrumented ? "its script was read, the place was not reached" : "its script was not found"})`, ...(taken.miss ?? []).map((l) => `    ${l}`));
      lines.push("  what happened in the page, in order:", ...taken.events.map((l) => `    ${l}`));
      const difference = firstMarkupDifference(sent, shown);
      if (difference) lines.push("  the server sent:", ...difference.server.map((l) => `    ${l}`), "  the browser has:", ...difference.client.map((l) => `    ${l}`));
      else lines.push("  no difference between the markup sent and the page shown (scripts, styles and comments aside)");
      if (resources.trouble.length) lines.push("  trouble while loading:", ...resources.trouble.map((l) => `    ${l}`));
      const changed = cleanFiles ? resourceDifferences(cleanFiles, files) : [];
      lines.push(cleanFiles ? `  scripts and styles against a clean load: ${changed.length ? "" : "the same files with the same content"}` : "  scripts and styles (no clean load to compare with):");
      lines.push(...(cleanFiles ? changed : [...files].map(([path, v]) => `${path} ${v}`)).map((l) => `    ${l}`));
      failures.push(lines.join("\n"));
    }
    if (load === 1) timeline.push(`        files of the first load: ${[...files].map(([path, v]) => `${path.split("/").pop()} ${v}`).join("; ")}`);
    await context.close();
    if (GAP_MS) await new Promise((done) => setTimeout(done, GAP_MS));
  }

  if (cleanEvents) timeline.push("a load without the error, what happened in the page, in order:", ...cleanEvents.map((l) => `    ${l}`));
  console.log(`sign-in page, ${LOADS} loads, ${instances.size} server process${instances.size === 1 ? "" : "es"} seen (${[...instances].join(", ")}):\n${timeline.join("\n")}`);
  expect(failures, `\n${failures.join("\n\n")}\n\n${timeline.join("\n")}\n`).toEqual([]);
});

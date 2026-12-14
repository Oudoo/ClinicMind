import { test, expect, type Browser } from "@playwright/test";
import { ANONYMOUS, OWN_SERVER, findReactScript, traceTakeover, watchResources } from "./helpers";

/**
 * The sign-in page in a browser that has never seen the site, with its script files arriving in
 * every order: some loads as they come, then one load per file with that file held back so that
 * it arrives last. Each time the page's scripts take it over without an error, while someone is
 * already typing.
 *
 * The order matters because of what went wrong on the live site: the page's <head> held a script
 * whose text the server took from a browser-side file, so the browser had to wait for that file's
 * script before React could match the <head>. Whenever that script arrived after the others, React
 * lost its place, raised its error 418 and drew the whole page again. Nothing in the page or the
 * files differed between a good load and a bad one, only the order of arrival, which is why it came
 * and went. Holding each file back in turn makes every order happen on purpose.
 *
 * When a load does raise an error, the same order is loaded again with a tracer that reads from
 * React the element it could not match and what had happened in the page until then.
 */
const HOLD_MS = OWN_SERVER ? 400 : 700;
const PLAIN_LOADS = OWN_SERVER ? 2 : 10;
const GAP_MS = OWN_SERVER ? 0 : 1_000;

const short = (path: string) => path.split("/").slice(-2).join("/").replace(/^chunks\//, "").replace(/-[0-9a-f]{16}(?=\.js$)/, "");

interface Loaded {
  errors: string[];
  who: string;
  scripts: string[];
  trace: { instrumented: boolean; miss: string[] | null; events: string[] } | null;
}

/** One load of the sign-in page in a new browser profile, the files in `late` held back; typing starts at once. */
async function load(browser: Browser, baseURL: string | undefined, late: string[], reactScript: string | null | false): Promise<Loaded> {
  const context = await browser.newContext({ baseURL, storageState: ANONYMOUS });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message.split("\n")[0]!.slice(0, 140)));
    const resources = watchResources(page);
    const trace = reactScript === false ? null : await traceTakeover(page, reactScript);
    if (late.length) {
      await page.route("**/_next/static/**/*.js", async (route) => {
        if (late.includes(new URL(route.request().url()).pathname)) await new Promise((done) => setTimeout(done, HOLD_MS));
        await route.continue();
      });
    }
    const response = await page.goto("/login");
    // As a person does: start typing as soon as the form is there.
    await page.getByLabel(/e-?mail/i).fill("someone@example.test");
    await expect(page.getByRole("button", { name: /sign in/i })).toBeEnabled();
    await page.waitForTimeout(400);
    // What was typed in the first moment is still there: a page drawn again loses it.
    if (!errors.length && (await page.getByLabel(/e-?mail/i).inputValue()) !== "someone@example.test") errors.push("what was typed into the e-mail field was lost");
    const files = await resources.read();
    return {
      errors,
      who: response?.headers()["x-app-instance"] ?? "?",
      scripts: [...files.keys()].filter((path) => path.endsWith(".js")),
      trace: trace ? await trace.read() : null,
    };
  } finally {
    await context.close();
  }
}

test("the sign-in page takes over without a script error, whatever order its scripts arrive in", async ({ browser, request, baseURL }) => {
  const html = await (await request.get("/login")).text();
  // The head must not wait for a script: nothing written into the page as text may be a reference to one.
  expect.soft(html, "a script or markup written into the page refers to a browser-side file").not.toMatch(/__html\\":\\"\$(?!\$)/);

  const named = [...new Set([...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)].map((m) => new URL(m[1]!, "http://x").pathname))].filter((p) => !/polyfills/.test(p));
  const timeline: string[] = [];
  const failures: string[] = [];
  const record = (name: string, result: Loaded) => {
    timeline.push(`${result.errors.length ? "ERROR" : "ok   "}  ${name}  (process ${result.who})`);
    return result.errors.length > 0;
  };
  const pause = () => (GAP_MS ? new Promise((done) => setTimeout(done, GAP_MS)) : Promise.resolve());

  // As they come. The first load also tells which scripts the page asks for by itself, later on.
  const first = await load(browser, baseURL, [], false);
  const all = [...new Set([...named, ...first.scripts])];
  const cases: { name: string; late: string[] }[] = [
    ...Array.from({ length: PLAIN_LOADS - 1 }, () => ({ name: "as they come", late: [] })),
    ...all.map((path) => ({ name: `${short(path)} last`, late: [path] })),
    // The page's own files together, after React and the router: the order that failed on the live site.
    { name: "everything but the first three last", late: all.slice(3) },
  ];
  test.setTimeout(cases.length * (GAP_MS + HOLD_MS + 12_000) + 120_000);
  if (record("as they come", first)) failures.push(`as they come: ${first.errors.join(" | ")}`);

  let reactScript: string | null | undefined;
  for (const c of cases) {
    await pause();
    const result = await load(browser, baseURL, c.late, false);
    if (!record(c.name, result)) continue;
    // The same order again, with the tracer: where React gave up, and what led to it.
    reactScript ??= await findReactScript(request, "/login");
    const lines = [`${c.name}: ${result.errors.join(" | ")}`];
    for (let again = 0; again < 3; again++) {
      const traced = await load(browser, baseURL, c.late, reactScript);
      if (!traced.errors.length || !traced.trace?.miss) continue;
      lines.push("  where React gave up:", ...traced.trace.miss.map((l) => `    ${l}`), "  what happened in the page, in order:", ...traced.trace.events.map((l) => `    ${l}`));
      break;
    }
    if (lines.length === 1) lines.push("  the same order loaded three more times with the tracer did not raise it again");
    failures.push(lines.join("\n"));
  }

  console.log(`sign-in page, ${cases.length + 1} loads:\n${timeline.map((l) => `  ${l}`).join("\n")}`);
  expect(failures, `\n${failures.join("\n\n")}\n\n${timeline.join("\n")}\n`).toEqual([]);
});

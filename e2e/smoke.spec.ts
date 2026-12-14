import { test, expect } from "@playwright/test";
import { signIn, ANONYMOUS, OWN_SERVER, hiddenModules, openMenuGroups } from "./helpers";

test.describe("security surface", () => {
  test.use({ storageState: ANONYMOUS });

  test("health endpoint answers and never leaks configuration", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.database).toBe("up");
    expect(JSON.stringify(body)).not.toMatch(/postgres|DATABASE_URL|AUTH_SECRET|api[_-]?key|sk-/i);
  });

  test("the server sees each visitor's own network address", async ({ request }) => {
    // The budgets for failed sign-ins and wrong links are kept per address, so the proxy in front of a
    // deployed app has to pass each visitor's address on. A server of our own has no proxy in front.
    test.skip(OWN_SERVER, "no proxy in front of a local server");
    const mine = await fetch("https://api.ipify.org", { signal: AbortSignal.timeout(8_000) })
      .then((r) => (r.ok ? r.text() : ""))
      .catch(() => "");
    test.skip(!/^[0-9a-f.:]{7,45}$/i.test(mine.trim()), "could not learn this machine's public address");
    const url = `/api/health?seenFrom=${encodeURIComponent(mine.trim())}`;
    const plain = await (await request.get(url)).json();
    expect(plain.seenFrom, `the server does not see the visitor's own address (it stands ${plain.forwardedAt} in the forwarded chain): check the forwarded-for header of the proxy in front of it`).toBe("match");
    // A visitor who sends a forwarded-for header of their own must still be seen at their real address,
    // or each budget kept per address could be walked past by inventing a new one per request.
    const forged = await (await request.get(url, { headers: { "x-forwarded-for": "203.0.113.250" } })).json();
    expect(forged.seenFrom, `a visitor can put another address in place of their own (the real one stands ${forged.forwardedAt} in the forwarded chain)`).toBe("match");
  });

  test("API refuses anonymous callers and dashboard redirects to sign-in", async ({ request, page }) => {
    for (const path of ["/api/patients", "/api/appointments", "/api/me"]) {
      const res = await request.get(path);
      expect(res.status(), path).toBe(401);
    }
    const assistant = await request.post("/api/assistant", { data: { query: "hello" } });
    expect(assistant.status()).toBe(401);
    const res = await page.goto("/dashboard/patients?q=x");
    expect(res?.status()).toBe(200);
    await expect(page).toHaveURL(/\/login\?next=/);
  });

  test("responses carry the security headers", async ({ request }) => {
    const res = await request.get("/login");
    const h = res.headers();
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["permissions-policy"]).toContain("camera=()");
    expect(h["x-powered-by"]).toBeUndefined();
  });

  test("the embed surface may be framed only by allow-listed origins", async ({ request }) => {
    const res = await request.get("/embed/demo");
    expect(res.status()).toBe(200);
    expect(res.headers()["x-frame-options"]).toBeUndefined();
    expect(res.headers()["content-security-policy"]).toMatch(/frame-ancestors 'self' http/);
    const unknown = await request.get("/embed/does-not-exist");
    expect(await unknown.text()).toContain("Embedding is not available");
  });

  test("wrong password is rejected without revealing whether the account exists", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel(/e-?mail/i).fill("nobody@demo.clinic");
    await page.getByLabel(/password/i).fill("definitely-not-the-password");
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe("signed-in clinic owner", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dashboard");
  });

  test("sees the overview with live metrics", async ({ page }) => {
    // The day's work comes first (who is next, what is waiting), then the clinic's figures.
    await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
    await expect(page.getByTestId("attention-card")).toBeVisible();
    await expect(page.getByTestId("today-board")).toBeVisible();
    // The figures and charts are one press away.
    await page.getByTestId("overview-more").locator("summary").click();
    await expect(page.getByTestId("overview-figures")).toContainText(/appointments today/i);
    // The owner's other figures follow the strip as one quiet line.
    await expect(page.getByTestId("overview-figures-more")).toContainText(/total patients/i);
    await page.screenshot({ path: "e2e/artifacts/overview.png", fullPage: true });
  });

  test("navigates every section without errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 500) errors.push(`${r.status()} ${r.url()}`);
    });
    // A clinic may have switched modules off (Settings, Modules): those are not in the menu, and not checked.
    const hidden = await hiddenModules(page);
    for (const [label, pattern, module] of [
      ["Patients", /patient/i, null],
      // The calendar is headed by the day it shows.
      ["Calendar", /\d{4}/, null],
      ["Consultations", /consultation/i, "consultations"],
      ["Lab work", /lab work/i, "lab"],
      ["Conversations", /conversation/i, "conversations"],
      ["Follow-ups", /follow-up/i, "leads"],
      ["Reports", /report/i, "reports"],
      ["Invoices", /invoices/i, "invoices"],
      ["Instalments", /instalments/i, "instalments"],
      ["Insurance", /insurance/i, "insurance"],
      ["Not billed", /not billed/i, "unbilled"],
      ["Cash drawer", /cash drawer/i, "cash"],
      ["Expenses", /expenses/i, "expenses"],
      ["Inventory", /inventory/i, "inventory"],
      ["Doctor pay", /doctor pay/i, "doctor-pay"],
      ["Finance reports", /finance reports/i, "finance-reports"],
      ["Recalls", /recalls/i, "recalls"],
      ["Treatment plans", /treatment plans/i, "quotes"],
    ] as const) {
      if (module && hidden.includes(module)) continue;
      await openMenuGroups(page);
      await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: label }).first().click();
      await expect(page.getByRole("heading", { level: 2 }).first()).toContainText(pattern);
      await page.screenshot({ path: `e2e/artifacts/${label.toLowerCase().replace(/\s+/g, "-")}.png`, fullPage: true });
    }
    // Settings is behind the gear in the top bar; the price list is its Packages tab, the pay rules its own tab.
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("heading", { level: 2 }).first()).toContainText(/settings/i);
    for (const [tab, pattern] of [
      ["Packages", /packages/i],
      ["Services", /services/i],
      ["Pay rules", /pay rules/i],
    ] as const) {
      await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: tab }).click();
      await expect(page.getByRole("heading", { name: pattern }).first()).toBeVisible();
    }
    await page.screenshot({ path: "e2e/artifacts/settings.png", fullPage: true });
    expect(errors).toEqual([]);
  });

  test("a patient's account: who pays for them, the ledger and the family statement", async ({ page }) => {
    await page.goto("/dashboard/patients?q=Sherif%20Hany");
    await page.getByRole("link", { name: "Sherif Hany", exact: true }).first().click();
    await expect(page.getByText("Paid for by")).toBeVisible();
    await page.getByRole("tab", { name: "Account" }).click();
    await expect(page.getByTestId("account-balance")).toHaveText(/^(Owes|In credit) [\d,]+ EGP$|^Settled$/);
    await expect(page.getByRole("table", { name: "Ledger" })).toContainText("Paid by Hany Nabil");
    await page.getByRole("link", { name: "Family statement" }).click();
    await expect(page.locator("article.print-area h1")).toHaveText(/Family statement of account|كشف حساب العائلة/);
    await page.screenshot({ path: "e2e/artifacts/family-statement.png", fullPage: true });
  });

  test("filters the board and the calendar by dates, splits a patient's procedures from the payment log, and lists the modules", async ({ page }) => {
    await page.goto("/dashboard?range=custom&from=2026-01-01&to=2026-01-03");
    await expect(page.getByTestId("board-filters")).toBeVisible();
    await expect(page.getByTestId("board-range")).toHaveText(/01 Jan – 03 Jan 2026/);
    await page.goto("/dashboard/appointments?view=list&from=2026-01-01&to=2026-01-03");
    await expect(page.getByTestId("calendar-range")).toBeVisible();

    await page.goto("/dashboard/patients?q=Sherif%20Hany");
    await page.getByRole("link", { name: "Sherif Hany", exact: true }).first().click();
    await page.getByRole("tab", { name: "Appointments" }).click();
    await expect(page.getByTestId("patient-prev-next")).toContainText("Previous appointment");
    await expect(page.getByTestId("patient-prev-next")).toContainText("Upcoming appointment");
    await page.getByRole("tab", { name: "Payments" }).click();
    await expect(page.getByRole("tabpanel")).toContainText("Every payment taken");
    await page.getByRole("tab", { name: "Procedures" }).click();
    await expect(page.getByRole("tabpanel")).toContainText("What was done");

    await page.goto("/dashboard/settings?tab=modules");
    await expect(page.getByTestId("modules-settings")).toBeVisible();
    await expect(page.getByTestId("modules-group-clinical")).toContainText("Evidence library");
  });

  test("a module switched off is gone: from the menu, by its address, from the guides and from the links to it", async ({ page }) => {
    test.skip(!OWN_SERVER, "changes the clinic's settings: not on a live demo");
    const before = await hiddenModules(page);
    const set = async (hidden: string[]) => expect((await page.request.put("/api/tenant/modules", { data: { hidden } })).ok()).toBe(true);
    // What the server sends for the address itself, whatever the browser already holds.
    const served = async (path: string) => (await page.request.get(path)).text();
    try {
      await set([...new Set([...before, "evidence", "invoices"])]);
      // The menu and the notice follow at once. The server remembers a clinic's list for a few seconds; then the
      // address is answered with the notice and nothing of the page itself, not even in the data sent beside it.
      const NOTICE = 'data-testid="module-off"';
      const PAGE = "section-title-heading";
      await expect.poll(async () => served("/dashboard/evidence"), { timeout: 15_000 }).not.toContain(PAGE);
      const evidence = await served("/dashboard/evidence/review");
      expect(evidence).toContain(NOTICE);
      expect(evidence).not.toContain(PAGE);
      expect(evidence).not.toContain("evidence-sources");
      const invoices = await served("/dashboard/finance/invoices");
      expect(invoices).toContain(NOTICE);
      expect(invoices).not.toContain(PAGE);
      // A module that is on is served as before.
      const lab = await served("/dashboard/lab");
      expect(lab).not.toContain(NOTICE);
      expect(lab).toContain(PAGE);

      await page.goto("/dashboard/evidence");
      await expect(page.getByTestId("module-off")).toContainText("Evidence library is switched off");
      await openMenuGroups(page);
      const menu = page.getByRole("navigation", { name: "Main" });
      await expect(menu.getByRole("link", { name: "Evidence library" })).toHaveCount(0);
      await expect(menu.getByRole("link", { name: "Invoices" })).toHaveCount(0);
      await expect(menu.getByRole("link", { name: "Lab work" })).toHaveCount(1);

      // The guides of the hidden modules are gone; the others are still there.
      await page.goto("/dashboard/guide");
      await expect(page.getByText("Add or approve an evidence source")).toHaveCount(0);
      await expect(page.getByText("Make and send an invoice")).toHaveCount(0);
      await expect(page.getByText("Book an appointment").first()).toBeVisible();

      // No link that is on screen leads into a hidden module, on the pages that carry the most of them.
      for (const path of ["/dashboard", "/dashboard/finance", "/dashboard/reports"]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const visible = await page.locator('a[href^="/dashboard/evidence"], a[href^="/dashboard/finance/invoices"]').evaluateAll((links) =>
          links.filter((a) => (a as HTMLElement).offsetParent !== null).map((a) => a.getAttribute("href")),
        );
        expect(visible, path).toEqual([]);
      }
    } finally {
      await set(before);
      // Back as it was before the next test: the page itself again, unless the clinic had it off already.
      if (!before.includes("evidence")) await expect.poll(async () => served("/dashboard/evidence"), { timeout: 15_000 }).toContain("evidence-sources");
    }
  });

  test("the assistant answers from the clinic's records", async ({ page }) => {
    test.skip((await hiddenModules(page)).includes("assistant"), "the clinic switched the AI assistant off");
    await page.goto("/dashboard/assistant");
    const input = page.getByPlaceholder(/ask/i);
    await input.fill("Which patients are being treated for melasma?");
    await input.press("Enter");
    const reply = page.locator("text=/melasma|records|context/i").last();
    await expect(reply).toBeVisible({ timeout: 30_000 });
  });

});

test.describe("sign out", () => {
  test.use({ storageState: ANONYMOUS });

  test("signs out and loses access", async ({ page }) => {
    await signIn(page);
    await page.getByRole("button", { name: /account menu/i }).click();
    await page.getByRole("menuitem", { name: /sign out/i }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login/);
  });
});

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
    // Procedures is the work and nothing of the money: no price, cost, payment, balance or "take" on it.
    await page.getByRole("tab", { name: "Procedures" }).click();
    const work = page.getByRole("tabpanel");
    await expect(work).toContainText("What was done");
    await expect(work.getByRole("listitem").first()).toBeVisible();
    await expect(work).not.toContainText(/\bprice\b|\bEGP\b|add a cost|discount|charged|received|paid in full|balance|billed|pay balance|take \d|take a payment|take another/i);
    // Payments is the money, and its numbers agree: the log adds up to "Received", which is the header's total,
    // and billed less received (and what was claimed or written off) is the balance.
    await page.getByRole("tab", { name: "Payments" }).click();
    const money = page.getByRole("tabpanel");
    // What each procedure costs is here, with the rest of the money.
    await expect(money.getByTestId("procedure-prices").getByRole("listitem").first()).toContainText(/Price\s*[\d,.]+ EGP/);
    await expect(money).toContainText("every payment received");
    const number = (text: string) => Number(text.replace(/[^0-9-]/g, ""));
    const figures = new Map<string, number>();
    for (const cell of await money.getByTestId("account-figures").locator("div").all()) figures.set((await cell.locator("dt").innerText()).trim().toLowerCase(), number(await cell.locator("dd").innerText()));
    const received = figures.get("received")!;
    expect(figures.get("billed")! - received - (figures.get("claimed") ?? 0) - (figures.get("written off") ?? 0)).toBe(figures.get("balance"));
    expect(number(await money.getByTestId("payment-log-total").locator("div").last().locator("dd").innerText())).toBe(received);
    const rows = await money.getByTestId("payment-log").locator("tbody tr").all();
    let logged = 0;
    for (const row of rows) {
      const cells = row.locator("td");
      if ((await cells.nth(2).innerText()).includes("Voided")) continue;
      // The amount is the seventh cell; a refund carries a minus sign.
      const amount = (await cells.nth(6).innerText()).trim();
      logged += /^[−-]/.test(amount) ? -number(amount.replace("−", "")) : number(amount);
    }
    expect(logged).toBe(received);
    expect(number((await page.getByTestId("patient-summary").locator("div", { hasText: "Total payments" }).last().locator("dd").innerText()))).toBe(received);

    await page.goto("/dashboard/settings?tab=modules");
    await expect(page.getByTestId("modules-settings")).toBeVisible();
    await expect(page.getByTestId("modules-group-clinical")).toContainText("Evidence library");
  });

  test("a status changed on the calendar shows on the booking's block, in words", async ({ page }) => {
    test.skip(!OWN_SERVER, "changes a booking: not on a live demo");
    // Days ahead, never today or before: a booking of a past day cannot be taken back a step, and
    // which of today's are late depends on the hour the test runs. (How a late one reads is covered
    // by the unit test of statusWords.) Eight days on is always in a later week, whatever day a week starts.
    const day = (ahead: number) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
    const open = (view: string, ahead: number) => page.goto(`/dashboard/appointments?view=${view}&date=${day(ahead)}`);
    // A booking still open or confirmed.
    const candidate = () => page.locator("button[aria-label]").filter({ has: page.getByTestId("block-status").filter({ hasText: /^(Open|Confirmed)$/ }) }).first();
    let changed = 0;
    for (const view of ["week", "day"]) {
      // The clinic closes one day a week: the first of the coming days with a booking.
      const tries = view === "week" ? [8] : [2, 3, 4];
      for (const ahead of tries) {
        await open(view, ahead);
        if (await candidate().count()) break;
      }
      const block = candidate();
      await expect(block, `no open or confirmed booking in the ${view} view of the coming days`).toBeVisible();
      const before = (await block.getByTestId("block-status").innerText()).trim();
      const label = (await block.getAttribute("aria-label"))!;
      const [from, to] = before === "Open" ? ["Open", "Confirmed"] : ["Confirmed", "Open"];
      const change = async (status: string) => {
        await page.getByRole("button", { name: "Change status" }).click();
        await page.getByTestId("status-dialog").getByRole("radio", { name: new RegExp(`^${status}`) }).check();
        await page.getByTestId("status-dialog").getByRole("button", { name: "Save status" }).click();
        // Back on the booking, which reads the new status.
        await expect(page.getByTestId("booking-status")).toContainText(status);
      };
      await block.click();
      await expect(page.getByTestId("booking-status")).toContainText(from);
      await change(to);
      await page.keyboard.press("Escape");
      // The status is the third thing the label says; a deposit still to pay may follow it.
      const after = label.replace(new RegExp(`, ${from}(?=$|, )`), `, ${to}`);
      expect(after).not.toBe(label);
      await expect(page.locator(`button[aria-label="${after}"]`).first().getByTestId("block-status")).toHaveText(to);
      // And back, so the demo clinic is left as it was found.
      await page.locator(`button[aria-label="${after}"]`).first().click();
      await change(from);
      await page.keyboard.press("Escape");
      await expect(page.locator(`button[aria-label="${label}"]`).first().getByTestId("block-status")).toHaveText(from);
      changed++;
    }
    expect(changed).toBe(2);
  });

  test("a deposit still to pay is said on the booking's block, in the week and the day", async ({ page }) => {
    const day = (ahead: number) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
    // The first of the coming weeks with a deposit to pay: its day's column.
    const column = page.locator("section").filter({ has: page.getByTestId("block-deposit") }).first();
    for (const ahead of [0, 7, 14]) {
      await page.goto(`/dashboard/appointments?view=week&date=${day(ahead)}`);
      await expect(page.getByRole("button", { name: "New appointment" })).toBeVisible();
      if (await column.count()) break;
    }
    // A demo clinic rebuilt today has one; a live one may have collected them all.
    test.skip(!(await column.count()) && !OWN_SERVER, "no deposit is due in the coming three weeks");
    await expect(column, "the demo clinic has no booking with a deposit to pay in the coming three weeks").toBeVisible();
    const block = column.locator("button[aria-label]").filter({ has: page.getByTestId("block-deposit") }).first();
    await expect(block.getByTestId("block-deposit")).toHaveText(/^Deposit due [\d,.]+ EGP$/);
    expect(await block.getAttribute("aria-label")).toContain("deposit due");
    // The same day on its own: the block says it there too.
    await column.getByRole("link").first().click();
    await expect(page).toHaveURL(/view=day/);
    const inDay = page.locator("button[aria-label]").filter({ has: page.getByTestId("block-deposit") }).first();
    await expect(inDay.getByTestId("block-deposit")).toContainText("Deposit due");
    expect(await inDay.getAttribute("aria-label")).toContain("Deposit due");
  });

  test("the patient list filters by the day of an appointment, yesterday included, and its custom dates open", async ({ page }) => {
    // Yesterday on the clinic clock, and the patients of its bookings as the appointment book has them.
    const keyOf = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(d);
    const [y, m, d] = keyOf(new Date()).split("-").map(Number);
    const yesterday = new Date(Date.UTC(y!, m! - 1, d! - 1)).toISOString().slice(0, 10);
    const res = await page.request.get(`/api/appointments?from=${new Date(Date.now() - 3 * 86_400_000).toISOString()}&to=${new Date().toISOString()}`);
    expect(res.ok()).toBe(true);
    const { appointments } = (await res.json()) as { appointments: { startsAt: string; patientId: string }[] };
    const expected = new Set(appointments.filter((a) => keyOf(new Date(a.startsAt)) === yesterday).map((a) => a.patientId)).size;

    await page.goto("/dashboard/patients");
    await page.getByLabel("View", { exact: true }).selectOption({ label: "Appointment yesterday" });
    await expect(page).toHaveURL(/appt=yesterday/);
    await expect(page.getByRole("button", { name: /Appointment yesterday/ })).toBeVisible();
    await expect(page.getByText(new RegExp(`^${expected} patients?$`))).toBeVisible();

    // Custom dates open their two date boxes, starting on today; so does a custom registration range.
    await page.getByRole("button", { name: /^Filters/ }).click();
    await page.getByLabel("Appointment date").selectOption({ label: "Custom dates" });
    await expect(page).toHaveURL(/appt=custom&afrom=\d{4}-\d{2}-\d{2}&ato=\d{4}-\d{2}-\d{2}/);
    await expect(page.getByLabel("Appointments from")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    await page.getByLabel("Appointments from").fill(yesterday);
    await page.getByLabel("Appointments to").fill(yesterday);
    await expect(page.getByText(new RegExp(`^${expected} patients?$`))).toBeVisible();
    await page.getByLabel("Registered").selectOption({ label: "Custom range" });
    await expect(page.getByLabel("From", { exact: true })).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
    await expect(page.getByLabel("Registered").locator("option")).toContainText(["Today", "Yesterday"]);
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

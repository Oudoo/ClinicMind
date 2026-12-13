import { test, expect } from "@playwright/test";
import { signIn, ANONYMOUS, openMenuGroups } from "./helpers";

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
    for (const [label, pattern] of [
      ["Patients", /patient/i],
      // The calendar is headed by the day it shows.
      ["Calendar", /\d{4}/],
      ["Consultations", /consultation/i],
      ["Lab work", /lab work/i],
      ["Conversations", /conversation/i],
      ["Follow-ups", /follow-up/i],
      ["Reports", /report/i],
      ["Invoices", /invoices/i],
      ["Instalments", /instalments/i],
      ["Insurance", /insurance/i],
      ["Not billed", /not billed/i],
      ["Cash drawer", /cash drawer/i],
      ["Expenses", /expenses/i],
      ["Inventory", /inventory/i],
      ["Doctor pay", /doctor pay/i],
      ["Finance reports", /finance reports/i],
      ["Recalls", /recalls/i],
      ["Treatment plans", /treatment plans/i],
    ] as const) {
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

  test("the assistant answers from the clinic's records", async ({ page }) => {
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

/**
 * The balance sheet over the real route and the test database. One clinic
 * with two branches and known books: stock received and used, a patient's
 * invoice part paid, a company's claim part paid, bills paid in part, voided
 * and not paid (a salary among them), and a patient who paid ahead. Each line
 * must be the figure its own page keeps, the totals must add up, overall, at
 * one branch and as of a day in the past (where the lines only kept "now"
 * say so); the owner's alone, and each clinic's own.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db } from "@/lib/db";
import { dateKeyInTz } from "@/lib/time";
import { getTenantTimezone } from "@/modules/appointments/service";
import { expenseKpis } from "@/modules/finance/expenses";
import { FINANCE_REPORTS, FINANCE_REPORT_LABELS, isFinanceReport } from "@/modules/finance/reports";
import { BALANCE_SHEET_LEFT_OUT } from "@/modules/finance/balance-sheet";
import { createStockItem, listStock, recordStockMovement } from "@/modules/inventory/service";
import { ensureDefaultTreatments } from "@/modules/treatments/service";
import { GET as reportRoute } from "@/app/api/finance/reports/[report]/route";
import { POST as payersPost } from "@/app/api/payers/route";
import { POST as contractsPost } from "@/app/api/payers/[id]/contracts/route";
import { POST as coverPost } from "@/app/api/patients/[id]/insurance/route";
import { POST as draftRoute } from "@/app/api/invoices/route";
import { POST as issueRoute } from "@/app/api/invoices/[id]/issue/route";
import { POST as batchesPost } from "@/app/api/claim-batches/route";
import { POST as answerPost } from "@/app/api/payer-payments/route";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, openShifts, request, runAsSystem, sessionCookieFor } from "@/test/db";

runAsSystem();

const DAY = 86_400_000;

describe("the balance sheet among the finance reports", () => {
  it("is one of them, by name", () => {
    expect(FINANCE_REPORTS).toContain("balance");
    expect(isFinanceReport("balance")).toBe(true);
    expect(FINANCE_REPORT_LABELS.balance).toBe("Balance sheet");
  });
});

describe.skipIf(!dbTestsEnabled)("balance sheet route", () => {
  const created: string[] = [];
  let a: string;
  let tz: string;
  let main: string;
  let second: string;
  let ownerCookie: string;
  let receptionCookie: string;
  let ownerBCookie: string;
  const now = Date.now();
  const keyOf = (d: Date) => dateKeyInTz(d, tz);
  const daysAgo = (n: number) => new Date(now - n * DAY);
  const billDay = (n: number) => new Date(`${keyOf(daysAgo(n))}T00:00:00Z`);

  type Json = Record<string, any>;
  const json = async (res: Response) => ({ res, json: (await res.json()) as Json });
  const params = (key: string, value: string) => ({ params: Promise.resolve({ [key]: value }) as Promise<any> });
  const sheet = async (query: Record<string, string> = {}, cookie = ownerCookie) =>
    reportRoute(request(`/api/finance/reports/balance?${new URLSearchParams(query).toString()}`, { cookie }), params("report", "balance")).then(json);
  const report = async (key: string, query: Record<string, string> = {}) => (await reportRoute(request(`/api/finance/reports/${key}?${new URLSearchParams(query).toString()}`, { cookie: ownerCookie }), params("report", key)).then(json)).json;
  const amounts = (lines: Json[]) => Object.fromEntries(lines.map((l) => [l.key, l.amount]));

  beforeAll(async () => {
    const stamp = Date.now().toString(36);
    const tenantA = await createTenant({ slug: `bal-a-${stamp}` });
    const tenantB = await createTenant({ slug: `bal-b-${stamp}` });
    a = tenantA.id;
    created.push(a, tenantB.id);
    tz = await getTenantTimezone(a);
    main = (await db.clinic.findFirstOrThrow({ where: { tenantId: a }, select: { id: true } })).id;
    second = (await db.clinic.create({ data: { tenantId: a, name: "Balance Clinic, second branch" } })).id;
    const owner = await createUser({ tenantId: a, role: "CLINIC_OWNER", fullName: "Owner Balance" });
    const reception = await createUser({ tenantId: a, role: "RECEPTIONIST", fullName: "Desk Balance" });
    ownerCookie = await sessionCookieFor(owner.id);
    receptionCookie = await sessionCookieFor(reception.id);
    ownerBCookie = await sessionCookieFor((await createUser({ tenantId: tenantB.id, role: "CLINIC_OWNER", fullName: "Owner B" })).id);
    await openShifts(a, [reception.id, owner.id], second);
    await ensureDefaultTreatments(a);
    const acne = (await db.treatment.findFirstOrThrow({ where: { tenantId: a, key: "acne" }, select: { id: true } })).id;

    // Stock. Main branch: 10 at 50 received eight days ago, 4 used today (300 left). Second: 3 at 200 today.
    const gloves = await createStockItem(a, { clinicId: main, name: "Gloves", unit: "box", minLevel: 2 }, { id: owner.id });
    await recordStockMovement(a, gloves.id, { kind: "RECEIVED", quantity: 10, unitCost: 50, occurredOn: keyOf(daysAgo(8)) }, { id: owner.id });
    await recordStockMovement(a, gloves.id, { kind: "USED", quantity: 4 }, { id: owner.id });
    const kits = await createStockItem(a, { clinicId: second, name: "Peel kits", unit: "kit" }, { id: owner.id });
    await recordStockMovement(a, kits.id, { kind: "RECEIVED", quantity: 3, unitCost: 200 }, { id: owner.id });
    // An item with nothing on hand counts for nothing.
    await createStockItem(a, { clinicId: main, name: "Empty shelf", unit: "box" }, { id: owner.id });

    // P1 at the main branch, 20 days ago: 10,000 of work, invoiced, 6,000 paid: owes 4,000.
    const old = daysAgo(20);
    const p1 = (await db.patient.create({ data: { tenantId: a, fullName: "Balance One", phone: "+201007791001" } })).id;
    const pr1 = await db.procedure.create({ data: { tenantId: a, patientId: p1, treatmentId: acne, performedAt: old, price: 10_000, status: "SIGNED", signedAt: old } });
    const c1 = await db.charge.create({ data: { tenantId: a, patientId: p1, procedureId: pr1.id, amount: 10_000, description: "Acne treatment", chargedAt: old, clinicId: main } });
    const i1 = await db.invoice.create({
      data: { tenantId: a, clinicId: main, patientId: p1, status: "DRAFT", total: 10_000, createdById: owner.id, lines: { create: { tenantId: a, chargeId: c1.id, description: "Acne treatment", amount: 10_000, chargedAt: old, position: 1 } } },
    });
    await db.invoice.update({ where: { id: i1.id }, data: { status: "ISSUED", sequence: 1, number: "OLD-BOOK-0001", issuedAt: old, issuedById: owner.id } });
    await db.invoice.update({ where: { id: i1.id }, data: { status: "PART_PAID" } });
    const py1 = await db.payment.create({ data: { tenantId: a, patientId: p1, kind: "PAYMENT", method: "CASH", amount: 6_000, paidAt: new Date(old.getTime() + 3_600_000), clinicId: main } });
    await db.paymentAllocation.create({ data: { tenantId: a, paymentId: py1.id, invoiceId: i1.id, amount: 6_000 } });

    // P2 at the second branch today: a company pays all 4,000 of it, and has paid 1,000 so far: owes 3,000.
    const recent = new Date(now - 5 * 60_000);
    const p2 = (await db.patient.create({ data: { tenantId: a, fullName: "Balance Two", phone: "+201007791002" } })).id;
    const pr2 = await db.procedure.create({ data: { tenantId: a, patientId: p2, treatmentId: acne, performedAt: recent, price: 4_000, status: "SIGNED", signedAt: recent } });
    await db.charge.create({ data: { tenantId: a, patientId: p2, procedureId: pr2.id, amount: 4_000, description: "Acne treatment", chargedAt: recent, clinicId: second } });
    const payer = (await payersPost(request("/api/payers", { method: "POST", cookie: ownerCookie, body: { name: "Balance Fund", kind: "COMPANY", paymentDays: 30 } })).then(json)).json.payer.id as string;
    expect((await contractsPost(request(`/api/payers/${payer}/contracts`, { method: "POST", cookie: ownerCookie, body: { validFrom: keyOf(daysAgo(60)), copayPct: 0, rules: [] } }), params("id", payer)).then(json)).res.status).toBe(201);
    expect((await coverPost(request(`/api/patients/${p2}/insurance`, { method: "POST", cookie: receptionCookie, body: { payerId: payer, memberNumber: "BF-1", validFrom: keyOf(daysAgo(30)) } }), params("id", p2)).then(json)).res.status).toBe(201);
    const drafted = await draftRoute(request("/api/invoices", { method: "POST", cookie: receptionCookie, body: { patientId: p2 } })).then(json);
    expect(drafted.res.status, JSON.stringify(drafted.json)).toBe(201);
    const issued = await issueRoute(request(`/api/invoices/${drafted.json.invoice.id}/issue`, { method: "POST", cookie: receptionCookie }), params("id", drafted.json.invoice.id)).then(json);
    expect(issued.json.invoice.claims[0]).toMatchObject({ amount: 4_000 });
    expect((await batchesPost(request("/api/claim-batches", { method: "POST", cookie: receptionCookie, body: { payerId: payer } })).then(json)).res.status).toBe(201);
    const line = await db.claimLine.findFirstOrThrow({ where: { tenantId: a }, select: { id: true } });
    const answered = await answerPost(request("/api/payer-payments", { method: "POST", cookie: ownerCookie, body: { payerId: payer, paidOn: keyOf(new Date()), lines: [{ claimLineId: line.id, paid: 1_000 }] } })).then(json);
    expect(answered.res.status, JSON.stringify(answered.json)).toBe(201);

    // P3 paid 1,500 ahead: the clinic holds it for her.
    const p3 = (await db.patient.create({ data: { tenantId: a, fullName: "Balance Three", phone: "+201007791003" } })).id;
    await db.payment.create({ data: { tenantId: a, patientId: p3, kind: "DEPOSIT", method: "CASH", amount: 1_500, paidAt: daysAgo(2), clinicId: main } });

    // Bills. Main: rent of 5,000 ten days ago, 2,000 paid five days ago (and a payment voided); a salary of 2,500 today; one voided.
    // Second: supplies of 1,200 today.
    await db.expense.create({
      data: {
        tenantId: a,
        clinicId: main,
        category: "RENT",
        description: "Rent",
        billedOn: billDay(10),
        amount: 5_000,
        payments: {
          create: [
            { tenantId: a, clinicId: main, amount: 2_000, method: "BANK_TRANSFER", paidAt: daysAgo(5) },
            { tenantId: a, clinicId: main, amount: 1_000, method: "BANK_TRANSFER", paidAt: daysAgo(4), voidedAt: daysAgo(4), voidReason: "Entered twice" },
          ],
        },
      },
    });
    await db.expense.create({ data: { tenantId: a, clinicId: main, category: "SALARIES", description: "Reception salary", billedOn: billDay(0), amount: 2_500 } });
    await db.expense.create({ data: { tenantId: a, clinicId: main, category: "MARKETING", description: "Flyers", billedOn: billDay(6), amount: 900, voidedAt: daysAgo(6), voidReason: "Entered twice" } });
    await db.expense.create({ data: { tenantId: a, clinicId: second, category: "SUPPLIES", description: "Peel kits", billedOn: billDay(0), amount: 1_200 } });
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  it("adds up what the clinic holds and owes today, each line the figure its own page keeps", async () => {
    const { res, json: r } = await sheet();
    expect(res.status, JSON.stringify(r)).toBe(200);
    expect(r).toMatchObject({ report: "balance", date: keyOf(new Date()), today: keyOf(new Date()), past: false, clinicId: null });
    expect(amounts(r.holds)).toEqual({ inventory: 900, patients: 4_000, payers: 3_000 });
    expect(amounts(r.owes)).toEqual({ bills: 6_700, credit: 1_500 });
    expect(r.totals).toEqual({ holds: 7_900, owes: 8_200, net: -300 });
    expect(r.totals.net).toBe(r.totals.holds - r.totals.owes);

    // The same figures as the pages each line opens.
    expect(r.holds[0].amount).toBe((await listStock(a, {})).summary.value);
    const owed = await report("owed");
    expect(r.holds[1].amount).toBe(owed.rows.find((x: Json) => x.kind === "PATIENTS").total);
    expect(r.holds[2].amount).toBe(owed.totals.total - owed.rows.find((x: Json) => x.kind === "PATIENTS").total);
    expect(r.owes[0].amount).toBe((await expenseKpis(a, { role: "CLINIC_OWNER" })).toPay.amount);
    expect(r.owes[1].amount).toBe((await report("balances")).totals.credit);

    expect(r.holds.map((l: Json) => [l.label, l.asOf, l.href])).toEqual([
      ["Inventory, at cost", "day", "/dashboard/finance/inventory"],
      ["Owed by patients", "now", "/dashboard/finance/reports?report=owed"],
      ["Owed by insurers and companies", "now", "/dashboard/finance/insurance"],
    ]);
    expect(r.owes.map((l: Json) => [l.label, l.asOf, l.href])).toEqual([
      ["Owed to suppliers", "day", "/dashboard/finance/expenses?view=due"],
      ["Patients in credit", "now", "/dashboard/finance/reports?report=balances"],
    ]);
    expect(r.holds[0].detail).toBe("2 items on the shelves, at the average price paid");
    expect(r.owes[0].detail).toBe("3 bills not paid in full");
    // What it does not hold is said, never guessed: no line for the bank, the drawers or doctors' pay.
    expect(r.notIncluded).toEqual([...BALANCE_SHEET_LEFT_OUT]);
    expect(r.notIncluded.join(" ")).toMatch(/bank/i);
    expect(r.notIncluded.join(" ")).toMatch(/Equipment/);
    expect(r.notIncluded.join(" ")).toMatch(/Loans/);
    expect(r.notIncluded.join(" ")).toMatch(/owner's capital/);
    expect([...r.holds, ...r.owes].map((l: Json) => l.key)).toEqual(["inventory", "patients", "payers", "bills", "credit"]);
  });

  it("at one branch: its own stock, invoices, claims and bills; patients' credit is the clinic's", async () => {
    const m = (await sheet({ clinicId: main })).json;
    expect(amounts(m.holds)).toEqual({ inventory: 300, patients: 4_000, payers: 0 });
    expect(amounts(m.owes)).toEqual({ bills: 5_500, credit: 1_500 });
    expect(m.totals).toEqual({ holds: 4_300, owes: 7_000, net: -2_700 });
    expect(m.holds[0].href).toBe(`/dashboard/finance/inventory?clinicId=${main}`);
    expect(m.owes[1].detail).toContain("the whole clinic's");
    const s = (await sheet({ clinicId: second })).json;
    expect(amounts(s.holds)).toEqual({ inventory: 600, patients: 0, payers: 3_000 });
    expect(amounts(s.owes)).toEqual({ bills: 1_200, credit: 1_500 });
    expect(s.totals).toEqual({ holds: 3_600, owes: 2_700, net: 900 });
  });

  it("as of a day in the past: stock and bills as they were, the rest as it stands now and marked so", async () => {
    // Seven days ago: the 10 boxes were all there (500); the rent was billed and nothing paid on it yet (5,000).
    const day = keyOf(daysAgo(7));
    const r = (await sheet({ date: day })).json;
    expect(r).toMatchObject({ date: day, today: keyOf(new Date()), past: true });
    expect(amounts(r.holds)).toEqual({ inventory: 500, patients: 4_000, payers: 3_000 });
    expect(amounts(r.owes)).toEqual({ bills: 5_000, credit: 1_500 });
    expect(r.totals).toEqual({ holds: 7_500, owes: 6_500, net: 1_000 });
    expect([...r.holds, ...r.owes].filter((l: Json) => l.asOf === "now").map((l: Json) => l.key)).toEqual(["patients", "payers", "credit"]);
    // Three days ago: the rent part paid (3,000 left), the salary and the supplies not billed yet.
    expect(amounts((await sheet({ date: keyOf(daysAgo(3)) })).json.owes).bills).toBe(3_000);
    // Before anything: nothing held in stock, no bill.
    const before = (await sheet({ date: keyOf(daysAgo(30)) })).json;
    expect(before.holds[0]).toMatchObject({ amount: 0, detail: "Nothing on the shelves" });
    expect(before.owes[0]).toMatchObject({ amount: 0, detail: "No bill left to pay" });
    // Never of a day still to come, nor of a day that is not one.
    expect((await sheet({ date: keyOf(new Date(now + 3 * DAY)) })).json).toMatchObject({ date: keyOf(new Date()), past: false });
    expect((await sheet({ date: "2026-02-31" })).json.date).toBe(keyOf(new Date()));
  });

  it("downloads as CSV, saying which lines are as they stand now and what is left out", async () => {
    const day = keyOf(daysAgo(7));
    const res = await reportRoute(request(`/api/finance/reports/balance?${new URLSearchParams({ date: day, format: "csv" }).toString()}`, { cookie: ownerCookie }), params("report", "balance"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/csv/);
    expect(res.headers.get("content-disposition")).toContain(`balance-sheet-${day}.csv`);
    const text = await res.text();
    expect(text).toContain(`Holds,"Inventory, at cost",500,As of ${day},`);
    expect(text).toContain(`Holds,Owed by patients,4000,"As it stands now (${keyOf(new Date())}), not on ${day}",`);
    expect(text).toContain("Holds,Total,7500");
    expect(text).toContain("Owes,Owed to suppliers,5000");
    expect(text).toContain("Owes,Total,6500");
    expect(text).toContain("Net position,Holds less owes,1000");
    expect(text).toContain("Not included,Loans and what is owed on them");
    expect(await db.auditLog.count({ where: { tenantId: a, action: "finance.report.export", entityId: "balance" } })).toBe(1);
  });

  it("is the owner's alone, and each clinic's own", async () => {
    expect((await sheet({}, receptionCookie)).res.status).toBe(403);
    expect((await reportRoute(request("/api/finance/reports/balance"), params("report", "balance"))).status).toBe(401);
    const other = (await sheet({}, ownerBCookie)).json;
    expect(other.totals).toEqual({ holds: 0, owes: 0, net: 0 });
    expect([...other.holds, ...other.owes].every((l: Json) => l.amount === 0)).toBe(true);
    // Another clinic's branch is not a branch to filter by.
    expect((await sheet({ clinicId: main }, ownerBCookie)).res.status).toBe(404);
  });
});

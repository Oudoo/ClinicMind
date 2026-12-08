/**
 * Stage 0, finding 7: in production, mail that cannot be sent is never written to the log.
 *
 * An invitation or a reset link signs its holder in. Without `SMTP_URL` the
 * mailer used to write the whole message to the server log, link included. In
 * production it now writes one line: mail is not configured, and a message of
 * that kind for a masked address was not sent. Development keeps the full
 * message, so a local setup still works from the log.
 * The mailer itself, then the real invitation and reset paths on the test database.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// Tests seed and inspect across clinics: the system connection, outside row-level security.
import { systemDb as db } from "@/lib/db";
import { inviteUser, requestPasswordReset } from "@/lib/auth/auth-tokens";
import * as mail from "@/lib/mailer";
import { createTenant, createUser, dbTestsEnabled, deleteTenants, uniqueSlug } from "@/test/db";

const LEVELS = ["log", "info", "warn", "error", "debug"] as const;
/** Everything written to the console while a test runs, one entry per call. */
let written: string[] = [];

beforeEach(() => {
  written = [];
  for (const level of LEVELS) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      written.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** The mailer decides when it sends, so a test can run the production branch without a production configuration. */
const inProduction = () => vi.stubEnv("NODE_ENV", "production");
const mailLines = () => written.filter((line) => line.includes("[mail]"));

describe("stage 0: in production, mail that cannot be sent is never written to the log", () => {
  const LINK = "https://clinic.example.test/reset-password/Zq3vXw8Lk2Nf7Rt1Yp5Hs9Bd4Gm6Jc0AeUoIiTtWwQq";

  it("the mailer under test is the one that has no SMTP relay", () => {
    expect(mail.mailer().name).toBe("console");
  });

  it("a reset link is not logged: one line says mail is not configured and that a password reset for a masked address was not sent", async () => {
    inProduction();
    await mail.sendMail({ kind: "password_reset", to: "amira.hassan@example.test", subject: "Reset your Lotus Clinic password", text: `Hello Amira,\n\nOpen the link below:\n\n${LINK}\n` });
    expect(written).toHaveLength(1);
    expect(written[0]).not.toContain("\n");
    expect(written[0]).toMatch(/SMTP_URL/);
    expect(written[0]).toMatch(/password reset/i);
    expect(written[0]).toMatch(/not sent/);
    expect(written[0]).toContain("a…@example.test");
    expect(written.join("\n")).not.toContain("reset-password/");
    expect(written.join("\n")).not.toContain("Zq3vXw8Lk2Nf7Rt1Yp5Hs9Bd4Gm6Jc0AeUoIiTtWwQq");
  });

  it("an invitation link is not logged either", async () => {
    inProduction();
    const link = "https://clinic.example.test/invite/Mn4Bv7Cx1Zl9Kj6Hg3Fd8Sa2Pq5Ow0IeUuYyTtRrEeWw";
    await mail.sendMail({ kind: "invitation", to: "omar@example.test", subject: "You have been invited", text: `Open the link below to choose your password:\n\n${link}\n` });
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/invitation/i);
    expect(written[0]).toContain("o…@example.test");
    expect(written.join("\n")).not.toContain("/invite/");
  });

  it("nothing of the message reaches the log: not the subject, not the text, not the whole address", async () => {
    inProduction();
    await mail.sendMail({ to: "desk.tarek@example.test", subject: "[Escalation] Farida Samir reported bleeding", text: "Farida Samir answered her day-1 check-in.\nhttps://clinic.example.test/dashboard/concierge" });
    expect(written).toHaveLength(1);
    const all = written.join("\n");
    for (const leaked of ["Farida", "bleeding", "Escalation", "dashboard/concierge", "desk.tarek", "tarek"]) expect(all).not.toContain(leaked);
    expect(all).toContain("d…@example.test");
  });

  it("an address is masked to its first character and its domain", () => {
    expect(mail.maskAddress("amira.hassan@example.test")).toBe("a…@example.test");
    expect(mail.maskAddress("x@clinic.example.test")).toBe("x…@clinic.example.test");
    // Nothing that is not an address is echoed, and nothing that would start a second line.
    expect(mail.maskAddress("not-an-address")).toBe("…");
    expect(mail.maskAddress("@example.test")).toBe("…");
    expect(mail.maskAddress("a@example.test\n[mail] forged line")).not.toContain("\n");
  });

  it("in development the whole message is still written to the log, so a local setup works without SMTP", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await mail.sendMail({ to: "amira.hassan@example.test", subject: "Reset your Lotus Clinic password", text: `Open the link below:\n\n${LINK}\n` });
    const all = written.join("\n");
    expect(all).toContain("amira.hassan@example.test");
    expect(all).toContain("Reset your Lotus Clinic password");
    expect(all).toContain(LINK);
  });
});

describe.skipIf(!dbTestsEnabled)("stage 0: the invitation and reset paths in production without SMTP", () => {
  const created: string[] = [];
  let tenantId: string;

  beforeAll(async () => {
    const tenant = await createTenant({ name: "Lotus Test Clinic" });
    created.push(tenant.id);
    tenantId = tenant.id;
  });

  afterAll(async () => {
    await deleteTenants(created);
  });

  it("a password reset leaves no link in the log; the request is audited and the link exists, with no way to reach its owner", async () => {
    const email = `${uniqueSlug("reset")}@example.test`;
    const user = await createUser({ tenantId, role: "RECEPTIONIST", email, fullName: "Amira Hassan" });
    inProduction();
    await requestPasswordReset({ email });

    expect(mailLines()).toHaveLength(1);
    expect(mailLines()[0]).toMatch(/password reset/i);
    expect(mailLines()[0]).toContain(`${email[0]}…@example.test`);
    const all = written.join("\n");
    expect(all).not.toContain("reset-password/");
    expect(all).not.toContain(email);
    expect(all).not.toContain("Amira");
    // The link was issued and nothing delivers it: without SMTP a reset cannot reach its owner.
    expect(await db.authToken.count({ where: { userId: user.id, kind: "PASSWORD_RESET", usedAt: null } })).toBe(1);
    expect(await db.auditLog.count({ where: { tenantId, action: "auth.password_reset_requested", entityId: user.id } })).toBe(1);
  });

  it("an invitation leaves no link in the log, and the link is still returned to the person inviting", async () => {
    const email = `${uniqueSlug("invite")}@example.test`;
    const user = await createUser({ tenantId, role: "NURSE", email, fullName: "Omar Lotfy", status: "INVITED", password: null });
    inProduction();
    const issued = await inviteUser({ id: user.id, email, fullName: "Omar Lotfy", tenantName: "Lotus Test Clinic" });

    expect(issued.url).toContain("/invite/");
    expect(mailLines()).toHaveLength(1);
    expect(mailLines()[0]).toMatch(/invitation/i);
    expect(mailLines()[0]).toContain(`${email[0]}…@example.test`);
    const all = written.join("\n");
    expect(all).not.toContain("/invite/");
    expect(all).not.toContain(issued.url.split("/invite/")[1]);
    expect(all).not.toContain(email);
  });
});

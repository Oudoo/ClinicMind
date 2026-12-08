import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GuideArticle } from "../types";

const state = vi.hoisted(() => ({
  provider: "echo" as string,
  reply: "" as string,
  fail: false,
  prompts: [] as { system: string; user: string }[],
  runs: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/db", () => ({
  db: {
    aiRun: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.runs.push(data);
        return { id: `run-${state.runs.length}` };
      }),
    },
  },
}));

vi.mock("@/lib/ai/provider", () => ({
  chatProvider: () => ({
    name: state.provider,
    chatModel: () => `${state.provider}-model`,
    chat: async (messages: { role: string; content: string }[]) => {
      state.prompts.push({ system: messages[0]!.content, user: messages[1]!.content });
      if (state.fail) throw new Error("upstream unavailable");
      return { provider: state.provider, model: `${state.provider}-model`, content: state.reply, latencyMs: 5, finishReason: "stop" };
    },
  }),
}));

const { searchGuides, queryTerms, stem } = await import("../search");
const { answerGuideQuestion, canDo, parseAnswer, suggestedQuestions } = await import("../service");
const { GUIDES } = await import("../library");

const LIB: GuideArticle[] = [
  {
    id: "book-appointment",
    title: "Book an appointment",
    area: "Front desk",
    asks: ["How do I book an appointment?", "schedule a visit", "احجز موعد"],
    keywords: ["calendar", "booking"],
    start: { href: "/dashboard/appointments", label: "Appointments" },
    steps: [{ text: "Open Appointments." }, { text: "Click New appointment." }, { text: "Choose the patient, doctor and time, then click Book." }],
    access: { anyOf: ["appointments:write"], who: "Reception, nurses, doctors and the owner" },
  },
  {
    id: "close-cash-drawer",
    title: "Close the cash drawer",
    area: "Billing",
    asks: ["How do I close the drawer at the end of the day?", "قفل الخزنة"],
    keywords: ["till", "cash up"],
    start: { href: "/dashboard/finance/cash", label: "Cash drawer" },
    steps: [{ text: "Open Cash drawer." }, { text: "Count the cash and click Close drawer." }],
    access: { anyOf: ["payments:write"], who: "Reception and the clinic owner" },
  },
  {
    id: "invite-staff",
    title: "Invite a staff member",
    area: "Clinic",
    asks: ["add a new user", "invite a doctor"],
    start: { href: "/dashboard/settings?tab=team", label: "Settings → Team" },
    steps: [{ text: "Open Settings, then Team." }, { text: "Fill in Invite a member and send." }],
    access: { anyOf: ["users:manage"], who: "The clinic owner" },
  },
];

const receptionist = { tenantId: "t1", userId: "u1", role: "RECEPTIONIST" as const, isClinician: false };
const owner = { tenantId: "t1", userId: "u2", role: "CLINIC_OWNER" as const, isClinician: false };

beforeEach(() => {
  state.provider = "echo";
  state.reply = "";
  state.fail = false;
  state.prompts = [];
  state.runs = [];
});

describe("guide search", () => {
  it("drops question words and stems endings", () => {
    expect(queryTerms("How do I book an appointment?")).toEqual(["book", "appointment"]);
    expect(stem("booking")).toBe("book");
    expect(stem("invoices")).toBe("invoice");
    expect(queryTerms("how can I do it?")).toEqual([]);
  });

  it("finds the guide by title, phrasing, keyword, typo and Arabic", () => {
    expect(searchGuides("how do i book an appointment", LIB)[0]?.article.id).toBe("book-appointment");
    expect(searchGuides("booking a patient in", LIB)[0]?.article.id).toBe("book-appointment");
    expect(searchGuides("apointment", LIB)[0]?.article.id).toBe("book-appointment");
    expect(searchGuides("cash up the till", LIB)[0]?.article.id).toBe("close-cash-drawer");
    expect(searchGuides("ازاي أحجز موعد", LIB)[0]?.article.id).toBe("book-appointment");
  });

  it("returns nothing when no word matches", () => {
    expect(searchGuides("weather tomorrow", LIB)).toEqual([]);
    expect(searchGuides("how do I", LIB)).toEqual([]);
  });
});

describe("who can do it", () => {
  it("follows the role's permissions", () => {
    expect(canDo(LIB[2]!, receptionist)).toBe(false);
    expect(canDo(LIB[2]!, owner)).toBe(true);
    expect(canDo(LIB[0]!, receptionist)).toBe(true);
  });

  it("suggests only tasks the role can do", () => {
    const qs = suggestedQuestions(receptionist, LIB);
    expect(qs).toContain("How do I book an appointment?");
    expect(qs).not.toContain("add a new user");
  });
});

describe("answers without AI", () => {
  it("shows the best guide as written", async () => {
    const a = await answerGuideQuestion(receptionist, "how do I book an appointment", { library: LIB });
    expect(a.mode).toBe("guide");
    expect(a.primary?.id).toBe("book-appointment");
    expect(a.steps).toHaveLength(3);
    expect(a.aiRunId).toBeNull();
    expect(state.runs).toHaveLength(0);
  });

  it("says who can when the role cannot", async () => {
    const a = await answerGuideQuestion(receptionist, "invite a staff member", { library: LIB });
    expect(a.primary?.allowed).toBe(false);
    expect(a.notices.join(" ")).toMatch(/The clinic owner/);
  });

  it("answers none when nothing fits", async () => {
    const a = await answerGuideQuestion(receptionist, "weather tomorrow", { library: LIB });
    expect(a.mode).toBe("none");
    expect(a.primary).toBeNull();
  });
});

describe("answers with AI", () => {
  beforeEach(() => {
    state.provider = "gemini";
  });

  it("uses the model's steps when it names a guide it was given, and records the run", async () => {
    state.reply = JSON.stringify({ guides: ["book-appointment"], summary: "Book it from Appointments.", steps: ["1. Open Appointments.", "Click New appointment."], covered: true });
    const a = await answerGuideQuestion(receptionist, "how do I book an appointment for 0123456789", { library: LIB });
    expect(a.mode).toBe("ai");
    expect(a.steps.map((s) => s.text)).toEqual(["Open Appointments.", "Click New appointment."]);
    expect(a.summary).toBe("Book it from Appointments.");
    expect(a.aiRunId).toBe("run-1");
    expect(state.runs[0]).toMatchObject({ kind: "guide", status: "SUCCEEDED", provider: "gemini" });
    // Numbers are scrubbed before the question reaches the provider.
    expect(state.prompts[0]!.user).not.toContain("0123456789");
    // Only the matching guides are sent.
    expect(state.prompts[0]!.system).toContain("book-appointment");
  });

  it("falls back to the guide when the model names a guide it was not given", async () => {
    state.reply = JSON.stringify({ guides: ["made-up"], steps: ["Press the magic button."], covered: true });
    const a = await answerGuideQuestion(receptionist, "how do I book an appointment", { library: LIB });
    expect(a.mode).toBe("guide");
    expect(a.steps.map((s) => s.text)).not.toContain("Press the magic button.");
  });

  it("falls back to the guide when the reply is not JSON", async () => {
    state.reply = "Sure! Just click around.";
    const a = await answerGuideQuestion(receptionist, "book an appointment", { library: LIB });
    expect(a.mode).toBe("guide");
    expect(a.primary?.id).toBe("book-appointment");
  });

  it("shows the guide with a notice when the provider fails, and records the failure", async () => {
    state.fail = true;
    const a = await answerGuideQuestion(receptionist, "book an appointment", { library: LIB });
    expect(a.mode).toBe("guide");
    expect(a.notices[0]).toMatch(/AI did not answer/);
    expect(state.runs[0]).toMatchObject({ kind: "guide", status: "FAILED" });
  });

  it("does not call the model when no guide matches", async () => {
    const a = await answerGuideQuestion(receptionist, "weather tomorrow", { library: LIB });
    expect(a.mode).toBe("none");
    expect(state.prompts).toHaveLength(0);
  });

  it("reads JSON inside a code fence", () => {
    expect(parseAnswer('```json\n{"guides":["a"],"steps":["x"],"covered":true}\n```')?.guides).toEqual(["a"]);
    expect(parseAnswer("no json here")).toBeNull();
  });
});

describe("the guide library", () => {
  it("has unique ids, steps, a dashboard start and known related ids", () => {
    const ids = new Set<string>();
    for (const g of GUIDES) {
      expect(ids.has(g.id), g.id).toBe(false);
      ids.add(g.id);
      expect(g.steps.length, g.id).toBeGreaterThan(0);
      expect(g.asks.length, g.id).toBeGreaterThan(0);
      expect(g.start.href.startsWith("/"), g.id).toBe(true);
    }
    for (const g of GUIDES) for (const r of g.related ?? []) expect(ids.has(r), `${g.id} → ${r}`).toBe(true);
  });

  it("finds each guide from its own first phrasing", () => {
    for (const g of GUIDES) {
      const top = searchGuides(g.asks[0]!, GUIDES, 3).map((m) => m.article.id);
      expect(top, `${g.id}: "${g.asks[0]}"`).toContain(g.id);
    }
  });
});

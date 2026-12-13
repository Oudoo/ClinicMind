import { describe, expect, it } from "vitest";
import { startsRtl } from "../utils";

describe("which way a message reads", () => {
  it("reads an Arabic message right to left, even with an English name inside", () => {
    expect(startsRtl("أهلاً Khaled، في انتظارك النهارده الساعة 6:00 م")).toBe(true);
  });
  it("reads an English message left to right, even with Arabic inside", () => {
    expect(startsRtl("Hi Khaled, see you at Aura (أورا) at 6")).toBe(false);
  });
  it("goes by the first letter, not by digits or punctuation before it", () => {
    expect(startsRtl("12:30 — موعدك بكرة")).toBe(true);
    expect(startsRtl("“OK” شكراً")).toBe(false);
  });
  it("reads text with no letters left to right", () => {
    expect(startsRtl("👍 12")).toBe(false);
    expect(startsRtl("")).toBe(false);
  });
});

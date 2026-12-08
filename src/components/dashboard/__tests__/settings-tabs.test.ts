import { describe, expect, it } from "vitest";
import { resolveSettingsTab, settingsTabHref, settingsTabsFor } from "../settings-tabs";

describe("settings tabs", () => {
  it("shows the owner every section, the audit log last", () => {
    const tabs = settingsTabsFor("CLINIC_OWNER", true);
    expect(tabs[0]).toBe("branding");
    expect(tabs.at(-1)).toBe("audit");
    expect(tabs).toContain("team");
  });

  it("hides the team and the audit log from reception", () => {
    const tabs = settingsTabsFor("RECEPTIONIST", true);
    expect(tabs).not.toContain("team");
    expect(tabs).not.toContain("audit");
    expect(tabs).toContain("branding");
  });

  it("opens the requested tab only when the role has it", () => {
    const tabs = settingsTabsFor("RECEPTIONIST", true);
    expect(resolveSettingsTab("domain", tabs)).toBe("domain");
    expect(resolveSettingsTab("team", tabs)).toBe("branding");
    expect(resolveSettingsTab(undefined, tabs)).toBe("branding");
    expect(resolveSettingsTab("audit", settingsTabsFor("CLINIC_OWNER", true))).toBe("branding");
  });

  it("links the audit tab to its own page", () => {
    expect(settingsTabHref("audit")).toBe("/dashboard/audit");
    expect(settingsTabHref("branding")).toBe("/dashboard/settings");
    expect(settingsTabHref("team")).toBe("/dashboard/settings?tab=team");
  });
});

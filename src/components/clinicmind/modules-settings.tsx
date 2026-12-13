"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/field";
import { Card, SectionTitle } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/http";
import { cn } from "@/lib/utils";
import { CLINIC_MODULES, MODULE_GROUPS } from "@/modules/clinic-modules/registry";

/**
 * Settings, Modules: every part of the application that can be switched off for this clinic,
 * by section. A section's own switch turns all of its modules on or off at once; each module
 * has its own. Nothing changes until "Save" is pressed, so a slip is undone by leaving the page.
 * Readers who may not change it see the same list with the switches locked.
 */
export function ModulesSettings({ hidden: initial, canEdit }: { hidden: string[]; canEdit: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set(initial));
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = hidden.size !== saved.size || [...hidden].some((k) => !saved.has(k));

  function set(keys: string[], shown: boolean) {
    setHidden((prev) => {
      const next = new Set(prev);
      for (const key of keys) {
        if (shown) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  }

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ hidden: string[] }>("/api/tenant/modules", { method: "PUT", body: { hidden: [...hidden] } });
      setHidden(new Set(res.hidden));
      setSaved(new Set(res.hidden));
      toast({ title: "Modules saved", description: res.hidden.length ? `${res.hidden.length} hidden for everyone in the clinic.` : "Every module is shown.", tone: "success" });
      // The menu is drawn by the layout: read it again.
      router.refresh();
    } catch {
      setError("Could not save the modules. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-3xl space-y-4" data-testid="modules-settings">
      <Card className="space-y-2">
        <SectionTitle
          title="Modules"
          description="Choose which parts of the application this clinic uses. A hidden module leaves the menu for everyone, its page says it is switched off, and the reminders that lead to it stop showing. Nothing is deleted: switching it back on brings everything back."
        />
        <p className="text-xs text-muted-foreground">Dashboard, Calendar, Patients and Settings are always on.</p>
      </Card>

      {error ? <Alert>{error}</Alert> : null}

      {MODULE_GROUPS.map((group) => {
        const modules = CLINIC_MODULES.filter((m) => m.group === group.key);
        const shown = modules.filter((m) => !hidden.has(m.key)).length;
        const all = shown === modules.length;
        return (
          <Card key={group.key} className="overflow-hidden p-0" data-testid={`modules-group-${group.key}`}>
            <div className="flex items-center justify-between gap-4 border-b border-border bg-muted/40 px-5 py-3">
              <div className="min-w-0">
                <h3 className="font-display text-base font-medium">{group.label}</h3>
                <p className="text-xs text-muted-foreground">
                  {group.hint} {shown} of {modules.length} shown.
                </p>
              </div>
              <label className="flex shrink-0 items-center gap-2 text-sm">
                <span className="text-muted-foreground">{all ? "All shown" : shown === 0 ? "All hidden" : "Some hidden"}</span>
                <Switch checked={shown > 0} mixed={shown > 0 && !all} disabled={!canEdit || busy} label={`${group.label}: ${all ? "all shown" : shown > 0 ? "some shown" : "all hidden"}`} onChange={() => set(modules.map((m) => m.key), !all)} />
              </label>
            </div>
            <ul className="divide-y divide-border">
              {modules.map((m) => {
                const on = !hidden.has(m.key);
                return (
                  <li key={m.key} className="flex items-center justify-between gap-4 px-5 py-3">
                    <div className="min-w-0">
                      <p className={cn("text-sm font-medium", !on && "text-muted-foreground line-through")}>{m.label}</p>
                      <p className="text-xs text-muted-foreground">{m.hint}</p>
                    </div>
                    <Switch checked={on} disabled={!canEdit || busy} label={`${m.label}: ${on ? "shown" : "hidden"}`} onChange={() => set([m.key], !on)} />
                  </li>
                );
              })}
            </ul>
          </Card>
        );
      })}

      {canEdit ? (
        <div className="sticky bottom-3 flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 shadow-sm">
          <p className="text-sm text-muted-foreground">{dirty ? "Changes not saved yet." : hidden.size ? `${hidden.size} hidden.` : "Every module is shown."}</p>
          <div className="flex items-center gap-2">
            {dirty ? (
              <Button type="button" variant="outline" disabled={busy} onClick={() => setHidden(new Set(saved))}>
                Undo
              </Button>
            ) : null}
            <Button type="button" variant="success" disabled={busy || !dirty} onClick={() => void save()}>
              {busy ? "Saving…" : "Save modules"}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Only the clinic owner changes which modules are shown.</p>
      )}
    </div>
  );
}

function Switch({ checked, mixed = false, disabled, label, onChange }: { checked: boolean; mixed?: boolean; disabled: boolean; label: string; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60", checked ? (mixed ? "bg-accent/60" : "bg-accent") : "bg-muted-foreground/30")}
    >
      <span className={cn("inline-block h-5 w-5 rounded-full bg-card shadow transition-transform", checked ? "translate-x-[1.375rem]" : "translate-x-0.5")} />
    </button>
  );
}

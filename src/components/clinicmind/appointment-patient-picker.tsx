"use client";

import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/http";
import { cn } from "@/lib/utils";
import { useDebouncedValue } from "./appointment-shared";
import { duplicateInfo, type DuplicateInfo } from "./patient-shared";

export interface PatientOption {
  id: string;
  fullName: string;
  phone?: string | null;
}

interface SearchResult {
  q: string;
  items: PatientOption[];
  failed: boolean;
}

/** What a caller typed looks like a phone number rather than a name. */
const looksLikePhone = (s: string) => /^[+\d][\d\s-]{5,}$/.test(s.trim());

/**
 * Search-as-you-type patient picker (combobox) over `GET /api/patients?q=`.
 * Arrow keys move through the matches, Enter picks one; a chosen patient is
 * shown with a "Change" control. With `allowCreate` (booking a new caller),
 * the list ends with "Add … as a new patient": name and phone right here,
 * the patient created and picked without leaving the form. A phone already on
 * file offers that patient first, "Add anyway" second.
 */
export function PatientPicker({
  value,
  onChange,
  error,
  label = "Patient",
  excludeId,
  allowCreate = false,
}: {
  value: PatientOption | null;
  onChange: (patient: PatientOption | null) => void;
  error?: string;
  label?: string;
  /** A patient not to offer (the one whose record this is). */
  excludeId?: string;
  /** Offer to add the person typed as a new patient (name and phone), then pick them. */
  allowCreate?: boolean;
}) {
  const id = useId();
  const inputId = `${id}-patient`;
  const listId = `${id}-listbox`;
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const [result, setResult] = useState<SearchResult | null>(null);
  const debounced = useDebouncedValue(query.trim(), 250);
  const [creating, setCreating] = useState<{ fullName: string; phone: string } | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<DuplicateInfo | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!debounced) return;
    const controller = new AbortController();
    apiFetch<{ patients: PatientOption[] }>(`/api/patients?q=${encodeURIComponent(debounced)}`, {
      signal: controller.signal,
    })
      .then((res) => setResult({ q: debounced, items: res.patients.filter((p) => p.id !== excludeId).slice(0, 8), failed: false }))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setResult({ q: debounced, items: [], failed: true });
      });
    return () => controller.abort();
  }, [debounced, excludeId]);

  const current = result && result.q === debounced ? result : null;
  const items = current?.items ?? [];
  const open = focused && debounced.length > 0;
  const activeIndex = Math.min(active, Math.max(0, items.length - 1));
  const activeItem = items[activeIndex];

  function select(patient: PatientOption) {
    onChange(patient);
    setQuery("");
    setResult(null);
    setActive(0);
    setCreating(null);
    setDuplicate(null);
    setCreateError(null);
  }

  function startCreate() {
    const typed = query.trim();
    setCreating(looksLikePhone(typed) ? { fullName: "", phone: typed } : { fullName: typed, phone: "" });
    setDuplicate(null);
    setCreateError(null);
  }

  async function create(confirmDuplicate: boolean) {
    if (!creating || saving) return;
    if (!creating.fullName.trim()) {
      setCreateError("Enter the patient's full name.");
      return;
    }
    setSaving(true);
    setCreateError(null);
    try {
      const res = await apiFetch<{ patient: PatientOption }>("/api/patients", {
        method: "POST",
        body: { fullName: creating.fullName.trim(), ...(creating.phone.trim() ? { phone: creating.phone.trim() } : {}), ...(confirmDuplicate ? { confirmDuplicate: true } : {}) },
      });
      select({ id: res.patient.id, fullName: res.patient.fullName, phone: res.patient.phone ?? null });
    } catch (err) {
      const dup = duplicateInfo(err);
      if (dup) setDuplicate(dup);
      else setCreateError("The patient could not be added. Check the name and phone, then try again.");
    } finally {
      setSaving(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!open || !items.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (i + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (activeItem) select(activeItem);
    }
  }

  const hint = error ? <span className="text-danger">{error}</span> : undefined;

  if (value) {
    return (
      <Field label={label} htmlFor={inputId} hint={hint}>
        <div className="flex h-10 items-center justify-between gap-2 rounded-lg border border-input bg-muted px-3 text-sm">
          <span className="truncate font-medium">{value.fullName}</span>
          <button
            id={inputId}
            type="button"
            onClick={() => onChange(null)}
            aria-label={`Change patient (currently ${value.fullName})`}
            className="shrink-0 rounded text-xs text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Change
          </button>
        </div>
      </Field>
    );
  }

  return (
    <Field label={label} htmlFor={inputId} hint={hint}>
      <div className="relative">
        <Input
          id={inputId}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && activeItem ? `${listId}-${activeItem.id}` : undefined}
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          placeholder="Search patients by name or phone…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
        />
        {open ? (
          <ul
            id={listId}
            role="listbox"
            aria-label="Matching patients"
            className="absolute left-0 right-0 z-10 mt-1 max-h-56 overflow-auto rounded-lg border border-border bg-card p-1 shadow-lg"
          >
            {!current ? <li className="px-3 py-2 text-xs text-muted-foreground">Searching…</li> : null}
            {current?.failed ? <li className="px-3 py-2 text-xs text-danger">Search failed. Try again.</li> : null}
            {current && !current.failed && items.length === 0 ? (
              <li className="px-3 py-2 text-xs text-muted-foreground">No patients match “{debounced}”.</li>
            ) : null}
            {items.map((p, i) => (
              <li key={p.id} id={`${listId}-${p.id}`} role="option" aria-selected={i === activeIndex}>
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => select(p)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm",
                    i === activeIndex ? "bg-muted" : "hover:bg-muted",
                  )}
                >
                  <span className="truncate font-medium">{p.fullName}</span>
                  {p.phone ? (
                    <span className="tabular-nums shrink-0 text-xs text-muted-foreground">{p.phone}</span>
                  ) : null}
                </button>
              </li>
            ))}
            {allowCreate && current && !current.failed ? (
              <li role="option" aria-selected={false} className={items.length ? "mt-1 border-t border-border pt-1" : undefined}>
                <button
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={startCreate}
                  className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-accent hover:bg-muted"
                >
                  <UserPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Add “{debounced}” as a new patient</span>
                </button>
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
      {creating ? (
        <div className="mt-2 space-y-3 rounded-lg border border-border bg-muted/50 p-3">
          <p className="text-sm font-medium">New patient</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Full name" htmlFor={`${id}-new-name`}>
              <Input id={`${id}-new-name`} value={creating.fullName} onChange={(e) => setCreating({ ...creating, fullName: e.target.value })} autoFocus={!creating.fullName} dir="auto" />
            </Field>
            <Field label="Phone" htmlFor={`${id}-new-phone`}>
              <Input id={`${id}-new-phone`} inputMode="tel" value={creating.phone} onChange={(e) => setCreating({ ...creating, phone: e.target.value })} autoFocus={!!creating.fullName && !creating.phone} />
            </Field>
          </div>
          {duplicate ? (
            <div className="space-y-2 text-sm" role="alert">
              <p>This {duplicate.code === "duplicate_phone" ? "number" : "national ID"} is already on file:</p>
              <ul className="flex flex-wrap gap-2">
                {duplicate.matches.map((m) => (
                  <li key={m.id}>
                    <Button type="button" size="sm" variant="outline" onClick={() => select({ id: m.id, fullName: m.fullName })}>
                      Book {m.fullName}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {createError ? <p className="text-xs text-danger">{createError}</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setCreating(null)} disabled={saving}>
              Cancel
            </Button>
            <Button type="button" size="sm" variant={duplicate ? "outline" : "primary"} onClick={() => void create(!!duplicate)} disabled={saving}>
              {saving ? "Adding…" : duplicate ? "A different person: add anyway" : "Add patient"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">The rest of their details can be filled in on their record later.</p>
        </div>
      ) : null}
    </Field>
  );
}

"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Alert, Field } from "@/components/ui/field";
import { Card, SectionTitle } from "@/components/ui/primitives";
import { ApiError } from "@/lib/http";
import type { ImportKind, ImportSummary } from "@/modules/import/types";

/**
 * Settings → Import data: bringing the clinic's patients and appointments
 * across from Dentolize, one Excel export at a time. Each step is the same
 * three moves: choose the file, check it (nothing is saved; the server says
 * what would happen), then import. Patients come first because appointments
 * are matched to them by patient number.
 */

const MAX_BYTES = 10 * 1024 * 1024;

const STEPS: { kind: ImportKind; title: string; description: string; fileLabel: string; one: string; many: string }[] = [
  {
    kind: "patients",
    title: "1. Patients",
    description: "In Dentolize, export the patients list to Excel. Each patient keeps their Dentolize number, so you can search for #865 here too.",
    fileLabel: "Patients file (.xlsx)",
    one: "patient",
    many: "patients",
  },
  {
    kind: "appointments",
    title: "2. Appointments",
    description: "In Dentolize, export the appointments to Excel. Dentolize exports them in parts: import every part, one after the other.",
    fileLabel: "Appointments file (.xlsx)",
    one: "appointment",
    many: "appointments",
  },
];

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

async function send(kind: ImportKind, file: File, options: { dryRun: boolean; createDoctors: boolean }): Promise<ImportSummary> {
  const body = new FormData();
  body.set("kind", kind);
  body.set("file", file);
  if (options.dryRun) body.set("dryRun", "1");
  if (options.createDoctors) body.set("createDoctors", "1");
  // Multipart, so not `apiFetch` (which sends JSON); errors are read the same way.
  const res = await fetch("/api/import/dentolize", { method: "POST", body, credentials: "same-origin" });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const field = (key: string) => (data && typeof data === "object" && typeof (data as Record<string, unknown>)[key] === "string" ? ((data as Record<string, unknown>)[key] as string) : null);
    const fallback =
      res.status === 401
        ? "Your session has expired. Please sign in again."
        : res.status === 403
          ? "Only the clinic owner can import data."
          : res.status === 413
            ? "The file is over 10 MB. Export a smaller range from Dentolize and import it in parts."
            : "The file could not be read. Nothing was changed; please try again.";
    throw new ApiError(res.status, field("error") ?? "request_failed", data, field("message") ?? fallback);
  }
  return data as ImportSummary;
}

export function DataImport() {
  return (
    <div className="max-w-3xl space-y-4">
      <SectionTitle
        level="section"
        title="Import data"
        description="Bring your patients and appointments across from Dentolize. Start with the patients: appointments are matched to them by patient number. You can import the same file again; what is already here is left as it is."
      />
      <Card className="space-y-6">
        {STEPS.map((step, i) => (
          <div key={step.kind} className={i ? "border-t border-border pt-6" : undefined}>
            <ImportStep step={step} />
          </div>
        ))}
      </Card>
      <p className="text-sm text-muted-foreground">
        Not imported: balances, payments and insurance. Keep Dentolize at hand for what a patient has paid or still owes.
      </p>
    </div>
  );
}

function ImportStep({ step }: { step: (typeof STEPS)[number] }) {
  const id = useId();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<ImportSummary | null>(null);
  const [result, setResult] = useState<ImportSummary | null>(null);
  const [createDoctors, setCreateDoctors] = useState(false);
  const [busy, setBusy] = useState<"check" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  function choose(next: File | null) {
    setCheck(null);
    setResult(null);
    setCreateDoctors(false);
    setError(null);
    const problem = !next
      ? null
      : !/\.xlsx$/i.test(next.name)
        ? "Choose the Excel file (.xlsx) exactly as Dentolize exported it."
        : next.size > MAX_BYTES
          ? "The file is over 10 MB. Export a smaller range from Dentolize and import it in parts."
          : null;
    if (problem) {
      // Emptied, so the same file can be chosen again once it is the right one.
      if (input.current) input.current.value = "";
      setFile(null);
      setError(problem);
      return;
    }
    setFile(next);
  }

  /** Back to the start of the step, for the next part of the export. */
  function another() {
    if (input.current) input.current.value = "";
    choose(null);
    input.current?.focus();
  }

  async function run(dryRun: boolean, withDoctors: boolean) {
    if (!file || busy) return;
    setBusy(dryRun ? "check" : "import");
    setError(null);
    try {
      const summary = await send(step.kind, file, { dryRun, createDoctors: withDoctors });
      if (dryRun) {
        setCheck(summary);
        setResult(null);
      } else {
        setResult(summary);
        setCheck(null);
        router.refresh();
      }
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "The file could not be read. Nothing was changed; please try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="space-y-4" aria-labelledby={`${id}-title`}>
      <div>
        <h3 id={`${id}-title`} className="text-base font-medium leading-6">
          {step.title}
        </h3>
        <p className="mt-1 max-w-[72ch] text-sm text-muted-foreground">{step.description}</p>
      </div>

      <Field label={step.fileLabel} htmlFor={`${id}-file`}>
        <input
          id={`${id}-file`}
          ref={input}
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          disabled={busy !== null}
          onChange={(e) => choose(e.target.files?.[0] ?? null)}
          className="block w-full text-sm text-muted-foreground file:me-3 file:h-9 file:cursor-pointer file:rounded-lg file:border file:border-solid file:border-border file:bg-card file:px-4 file:text-sm file:font-medium file:text-foreground hover:file:bg-muted disabled:opacity-50"
        />
      </Field>

      {error ? <Alert>{error}</Alert> : null}

      {!check && !result ? (
        <Button type="button" variant="outline" disabled={!file || busy !== null} onClick={() => void run(true, false)}>
          {busy === "check" ? "Checking…" : "Check the file"}
        </Button>
      ) : null}

      {check ? (
        <div className="space-y-4">
          <SummaryLines summary={check} one={step.one} many={step.many} />
          {check.doctors.unmatched.length ? (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 rounded border-input"
                checked={createDoctors}
                disabled={busy !== null}
                onChange={(e) => {
                  // The plan depends on it (a doctor on the team holds their slots), so the file is checked again.
                  setCreateDoctors(e.target.checked);
                  void run(true, e.target.checked);
                }}
              />
              <span>Add these doctors to the team (for the calendar only: they get no sign-in)</span>
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="success" disabled={busy !== null || check.created === 0} onClick={() => void run(false, createDoctors)}>
              {busy === "import" ? "Importing…" : check.created === 0 ? "Nothing new to import" : `Import ${count(check.created, step.one, step.many)}`}
            </Button>
            {busy === "check" ? <span className="text-sm text-muted-foreground">Checking again…</span> : null}
          </div>
        </div>
      ) : null}

      {result ? (
        <div className="space-y-3">
          <Alert tone="success">
            {result.created === 0 ? `Nothing new: every ${step.one} in this file was already here.` : `${count(result.created, step.one, step.many)} imported.`}
          </Alert>
          <SummaryLines summary={result} one={step.one} many={step.many} />
          <Button type="button" variant="outline" onClick={another}>
            Import another file
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** What a check found, or what an import did, a sentence to a line. */
function SummaryLines({ summary, one, many }: { summary: ImportSummary; one: string; many: string }) {
  const planned = summary.dryRun;
  const { doctors } = summary;
  const lines: string[] = [];
  if (planned) lines.push(summary.created === 0 ? `Nothing to add: no new ${many} in this file.` : `${count(summary.created, one, many)} will be added.`);
  if (summary.alreadyThere) lines.push(`${count(summary.alreadyThere, "is", "are")} already here and ${summary.alreadyThere === 1 ? "stays as it is" : "stay as they are"}.`);
  if (summary.patientsAddedFromAppointments) {
    lines.push(
      planned
        ? `${count(summary.patientsAddedFromAppointments, "patient in this file is", "patients in this file are")} not here yet and will be added with their name, phone and number only. Import the patients file first to bring their full details.`
        : `${count(summary.patientsAddedFromAppointments, "patient was", "patients were")} added from this file, with their name, phone and number only.`,
    );
  }
  if (doctors.matched.length) lines.push(`On your team already: ${doctors.matched.join(", ")}.`);
  if (doctors.created.length) {
    lines.push(`${planned ? "Will be added to the team" : "Added to the team"}: ${doctors.created.join(", ")}. They are on the calendar only and have no sign-in.`);
  } else if (doctors.unmatched.length) {
    lines.push(`Not on your team: ${doctors.unmatched.join(", ")}.`);
  }
  if (summary.servicesCreated.length) {
    lines.push(`${planned ? "Will be added to your services" : "Added to your services"}, without prices: ${summary.servicesCreated.join(", ")}.`);
  }

  return (
    <div className="space-y-3 text-sm">
      <ul className="space-y-1.5">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
        {summary.notes.map((note) => (
          <li key={note} className="text-muted-foreground">
            {note}
          </li>
        ))}
      </ul>
      {summary.skippedCount ? (
        <div className="space-y-1.5">
          <p>
            {count(summary.skippedCount, "row is", "rows are")} left out: {summary.skippedReasons.map((r) => `${r.reason.charAt(0).toLowerCase()}${r.reason.slice(1)} (${r.count.toLocaleString("en-US")})`).join("; ")}.
          </p>
          <details className="text-muted-foreground">
            <summary className="cursor-pointer select-none hover:text-foreground">Which rows of the file</summary>
            <ul className="mt-1.5 space-y-0.5 tabular-nums">
              {summary.skipped.map((s) => (
                <li key={`${s.row}-${s.reason}`}>
                  Row {s.row}: {s.reason}
                </li>
              ))}
              {summary.skippedCount > summary.skipped.length ? <li>and {(summary.skippedCount - summary.skipped.length).toLocaleString("en-US")} more</li> : null}
            </ul>
          </details>
        </div>
      ) : null}
    </div>
  );
}

"use client";

import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Alert, Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/input";
import { DictationField } from "@/components/clinicmind/dictate-field";
import { apiFetch } from "@/lib/http";
import { formatDateTimeInTz } from "@/lib/time";
import type { AppointmentDTO } from "@/modules/appointments/dto";
import { MAX_REASON_LENGTH } from "@/modules/appointments/transitions";
import { describeApiError } from "./appointment-shared";

/**
 * Cancelling needs a reason; it is stored on the booking and the patient timeline.
 * `waiting`: the same step said as it is for someone who holds no time yet (taking them off the waiting list).
 */
export function CancelAppointmentDialog({
  appointment,
  timezone,
  waiting = false,
  onOpenChange,
  onDone,
}: {
  appointment: AppointmentDTO;
  timezone: string;
  waiting?: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: (appointment: AppointmentDTO) => void;
}) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setError(waiting ? "Please say why they are coming off the waiting list." : "Please say why the appointment is being cancelled.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ appointment: AppointmentDTO }>(`/api/appointments/${appointment.id}/transition`, {
        method: "POST",
        body: { status: "CANCELLED", reason: trimmed },
      });
      onDone(res.appointment);
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        title={waiting ? "Remove from the waiting list" : "Cancel appointment"}
        description={`${appointment.patient.fullName} · ${waiting ? "wanted " : ""}${formatDateTimeInTz(new Date(appointment.startsAt), timezone)}`}
      >
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error ? <Alert>{error}</Alert> : null}
          <Field label="Reason" htmlFor={reasonId} hint={`Required · up to ${MAX_REASON_LENGTH} characters`}>
            <DictationField onDictated={setReason} disabled={busy}>
              <Textarea
                id={reasonId}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={MAX_REASON_LENGTH}
                required
                autoFocus
                placeholder={waiting ? "e.g. Patient no longer needs the visit" : "e.g. Patient asked to cancel by phone"}
              />
            </DictationField>
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={busy}>
                {waiting ? "Keep on the list" : "Keep appointment"}
              </Button>
            </DialogClose>
            <Button type="submit" variant="danger" disabled={busy || !reason.trim()}>
              {busy ? (waiting ? "Removing…" : "Cancelling…") : waiting ? "Remove from the list" : "Cancel appointment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

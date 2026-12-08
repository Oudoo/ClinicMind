"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BellRing, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/http";
import { formatNumber } from "@/lib/utils";
import { financeErrorMessage } from "./finance-shared";
import { RecordPaymentDialog } from "./payment-record-dialog";

/**
 * The deposit of a booking, taken in the usual payment form: the patient
 * fixed, the kind a deposit, what is still due filled in and the payment
 * linked to the booking, so the booking leaves the list as it is saved.
 */
export function TakeDepositButton({
  appointmentId,
  procedureId,
  patient,
  due,
  timezone,
}: {
  appointmentId: string;
  /** The work planned for the booking, when there is some. */
  procedureId: string | null;
  patient: { id: string; fullName: string };
  due: number;
  timezone: string;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="success" onClick={() => setOpen(true)}>
        <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
        Take the deposit
      </Button>
      {open ? (
        <RecordPaymentDialog
          timezone={timezone}
          patient={patient}
          defaults={{ kind: "DEPOSIT", amount: due, appointmentId, procedureId: procedureId ?? undefined }}
          onOpenChange={setOpen}
          onDone={() => {
            setOpen(false);
            toast({ tone: "success", title: "Deposit recorded", description: `${formatNumber(due)} EGP was due for ${patient.fullName.split(" ")[0]}'s appointment.` });
            router.refresh();
          }}
        />
      ) : null}
    </>
  );
}

/**
 * The ask for the deposit, sent now on WhatsApp. Not offered when no message
 * can reach the patient or one went a few hours ago: the button says why.
 */
export function RemindDepositButton({
  appointmentId,
  patientName,
  blocked,
  again,
}: {
  appointmentId: string;
  patientName: string;
  /** Why no message can go (the patient asked for none, or has no number): the short word for the button, the reason for its hint. */
  blocked: { label: string; reason: string } | null;
  /** The clinic time from which the next one may go, when one went a few hours ago. */
  again: string | null;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const why = blocked?.reason ?? (again ? `Reminded a short while ago. You can remind again after ${again}.` : null);

  async function remind() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ delivery: string }>(`/api/appointments/${appointmentId}/deposit-reminder`, { method: "POST" });
      const first = patientName.split(" ")[0];
      if (res.delivery === "FAILED") toast({ tone: "danger", title: "Not sent", description: "WhatsApp did not take the message. Call the patient instead." });
      else if (res.delivery === "LOGGED") toast({ tone: "info", title: "Not sent: no channel", description: `No WhatsApp channel is connected. The message is on ${first}'s conversation for you to send.` });
      else toast({ tone: "success", title: "Reminder sent", description: `On ${first}'s WhatsApp conversation.` });
      router.refresh();
    } catch (err) {
      toast({ tone: "danger", title: "Not sent", description: financeErrorMessage(err) });
      // Somebody else reminded, or the deposit was paid, since the page loaded.
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button type="button" size="sm" variant="ghost" disabled={busy || Boolean(why)} title={why ?? undefined} onClick={() => void remind()}>
      <BellRing className="h-3.5 w-3.5" aria-hidden="true" />
      {busy ? "Sending…" : blocked ? blocked.label : again ? `Remind after ${again}` : "Remind now"}
    </Button>
  );
}

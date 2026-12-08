"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, MailPlus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Alert, Field, inputClass } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { apiFetch } from "@/lib/http";
import { roleLabel } from "@/lib/utils";

interface InviteResponse {
  error?: string;
  message?: string;
  inviteUrl?: string;
  inviteExpiresAt?: string;
}

/**
 * Invite a staff member. The server e-mails the single-use link and also
 * returns it, so the administrator can hand it over in person when no mail
 * transport is configured.
 */
export function InviteMemberForm({ roles }: { roles: readonly string[] }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState(roles.includes("DOCTOR") ? "DOCTOR" : roles[0] ?? "");
  // Doctors sign by default; anyone else only when the owner says so.
  const [clinician, setClinician] = useState(role === "DOCTOR");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ email: string; url: string } | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, fullName: fullName.trim() || undefined, role, isClinician: clinician }),
      });
      const data = (await res.json().catch(() => ({}))) as InviteResponse;
      if (res.ok && data.inviteUrl) {
        setResult({ email, url: data.inviteUrl });
        setEmail("");
        setFullName("");
        router.refresh();
      } else if (data.error === "email_taken") {
        setError("A user with this e-mail already exists in this clinic.");
      } else if (data.error === "role_not_grantable") {
        setError("You cannot grant that role.");
      } else if (data.error === "delegation_ceiling" && data.message) {
        setError(data.message);
      } else if (res.status === 403) {
        setError("You do not have permission to invite staff.");
      } else {
        setError("Check the e-mail address and try again.");
      }
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3" noValidate>
      {error ? <Alert>{error}</Alert> : null}
      {result ? (
        <Alert tone="success" className="space-y-2">
          <p>
            Invitation created for <span className="font-medium">{result.email}</span>. It has been
            e-mailed (or logged, if no mail transport is configured) and you can also share this link
            directly. It expires in 7 days.
          </p>
          <InviteLink url={result.url} />
        </Alert>
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="E-mail" htmlFor="invite-email">
          <input
            id="invite-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Full name" htmlFor="invite-name">
          <input
            id="invite-name"
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Role" htmlFor="invite-role">
          <select
            id="invite-role"
            value={role}
            onChange={(e) => {
              setRole(e.target.value);
              setClinician(e.target.value === "DOCTOR");
            }}
            className={inputClass}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {roleLabel(r)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4"
          checked={clinician}
          onChange={(e) => setClinician(e.target.checked)}
        />
        <span>
          Clinician
          <span className="block text-xs text-muted-foreground">May sign consultation notes and procedures (doctors and the physician-owner).</span>
        </span>
      </label>
      <Button type="submit" size="sm" disabled={pending || !email}>
        <MailPlus className="h-4 w-4" />
        {pending ? "Inviting…" : "Send invitation"}
      </Button>
    </form>
  );
}

/** Re-issue the invitation of a member who has not set a password yet. */
export function ResendInviteButton({ userId }: { userId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function resend() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/users/${userId}/invite`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as InviteResponse;
      if (res.ok && data.inviteUrl) setUrl(data.inviteUrl);
      else setError(data.message ?? "Could not resend.");
    } catch {
      setError("Could not resend.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button variant="ghost" size="sm" onClick={resend} disabled={pending}>
        <RefreshCw className="h-3.5 w-3.5" />
        {pending ? "Sending…" : "Resend invite"}
      </Button>
      {url ? <InviteLink url={url} /> : null}
      {error ? <span className="max-w-[18rem] text-right text-xs text-danger">{error}</span> : null}
    </div>
  );
}

function InviteLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="max-w-[18rem] truncate rounded bg-background px-2 py-1 font-mono text-xs text-foreground sm:max-w-md">
        {url}
      </code>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          void navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

/**
 * The clinician mark in the team table: whether this person may sign
 * clinical records. Nobody changes their own mark, and `lockedReason` says
 * why this viewer cannot give it (the server refuses it either way).
 */
export function ClinicianToggle({ userId, initial, self, lockedReason }: { userId: string; initial: boolean; self: boolean; lockedReason?: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Taking a mark away is open to every user manager: only giving it is locked.
  const locked = self || (Boolean(lockedReason) && !value);

  async function toggle() {
    if (pending || locked) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isClinician: !value }),
      });
      if (res.ok) {
        setValue(!value);
        router.refresh();
      } else {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        setError(data.message ?? "Could not change it.");
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <span className="inline-flex flex-col">
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={value ? "Clinician: may sign clinical records" : "Not a clinician: cannot sign"}
        onClick={toggle}
        disabled={pending || locked}
        title={self ? "Another owner who is a clinician changes your own mark" : locked ? lockedReason : undefined}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${value ? "bg-accent" : "bg-muted"}`}
      >
        <span className={`inline-block h-4 w-4 rounded-full bg-card shadow transition-transform ${value ? "translate-x-4" : "translate-x-0.5"}`} />
      </button>
      {error ? <span className="mt-1 text-xs text-danger">{error}</span> : null}
    </span>
  );
}

/**
 * A member's role in the team table, as a select for someone who may change
 * it. A change asks first: it takes effect on the person's next click.
 */
export function MemberRoleSelect({ userId, name, role, roles }: { userId: string; name: string; role: string; roles: readonly string[] }) {
  const router = useRouter();
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change() {
    if (!asked || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/users/${userId}`, { method: "PATCH", body: { role: asked } });
      setAsked(null);
      router.refresh();
    } catch (err) {
      setAsked(null);
      setError(err instanceof Error ? err.message : "Could not change the role.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col">
      <Select aria-label={`Role of ${name}`} value={role} disabled={busy} onChange={(e) => setAsked(e.target.value)} className="h-8 w-44 text-xs">
        {roles.map((r) => (
          <option key={r} value={r}>
            {roleLabel(r)}
          </option>
        ))}
      </Select>
      {error ? <span className="mt-1 max-w-[14rem] text-xs text-danger">{error}</span> : null}
      <ConfirmDialog
        open={asked !== null}
        onOpenChange={(open) => (open ? undefined : setAsked(null))}
        title={`Change ${name}'s role to ${roleLabel(asked).toLowerCase()}?`}
        description="What they can open and change follows the new role from their next click. Their clinician mark stays as it is."
        confirmLabel={busy ? "Changing…" : "Change role"}
        busy={busy}
        onConfirm={change}
      />
    </span>
  );
}

/**
 * Disable or enable a member's account from the team table. Both ask first
 * and say what happens.
 */
export function MemberAccessButton({ userId, name, disabled }: { userId: string; name: string; disabled: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function apply() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/users/${userId}`, { method: "PATCH", body: { status: disabled ? "ACTIVE" : "DISABLED" } });
      setOpen(false);
      router.refresh();
    } catch (err) {
      setOpen(false);
      setError(err instanceof Error ? err.message : "Could not change the account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button type="button" size="sm" variant={disabled ? "outline" : "danger-outline"} onClick={() => setOpen(true)} disabled={busy}>
        {disabled ? "Enable" : "Disable"}
      </Button>
      {error ? <span className="max-w-[18rem] text-right text-xs text-danger">{error}</span> : null}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={disabled ? `Enable ${name}'s account?` : `Disable ${name}'s account?`}
        description={
          disabled
            ? "They can sign in again with their password. Sessions and links from before the account was disabled stay ended."
            : "They are signed out everywhere now, and cannot sign in, reset their password or accept an invitation until you enable the account again. Their past work stays on the record."
        }
        confirmLabel={busy ? "Saving…" : disabled ? "Enable account" : "Disable account"}
        tone={disabled ? "primary" : "danger"}
        busy={busy}
        onConfirm={apply}
      />
    </div>
  );
}

import { Ban, Check, CheckCheck, Circle, Hourglass, MessageCircleQuestion, Play, UserCheck, UserX, type LucideIcon } from "lucide-react";
import { Badge, type Tone } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { STATUS_DOT, STATUS_FILL } from "@/modules/appointments/status-colors";
import { STATUS_LABEL, type AppointmentStatus } from "@/modules/appointments/transitions";

/**
 * How each status reads: its word, a mark of its own and its colour (status-colors.ts), so no
 * two steps of the visit look alike and none is told by colour alone.
 */
export const STATUS_STYLE: Record<AppointmentStatus, { tone: Tone; Icon: LucideIcon }> = {
  SCHEDULED: { tone: "default", Icon: Circle },
  CONFIRMED: { tone: "default", Icon: Check },
  CHECKED_IN: { tone: "warning", Icon: UserCheck },
  IN_PROGRESS: { tone: "accent", Icon: Play },
  COMPLETED: { tone: "success", Icon: CheckCheck },
  WAITLISTED: { tone: "default", Icon: Hourglass },
  CANCELLED: { tone: "default", Icon: Ban },
  NO_SHOW: { tone: "danger", Icon: UserX },
};

/**
 * The booking's status. A scheduled booking whose patient was asked to
 * confirm a new time (`awaitingSince`, the request) reads "Awaiting patient"
 * until they answer. `plain` writes it as a mark and a word without the chip,
 * for narrow places (a day's column of the week): it shortens instead of overflowing.
 */
export function AppointmentStatusBadge({
  status,
  awaitingSince,
  plain = false,
  className,
}: {
  status: AppointmentStatus;
  awaitingSince?: string | null;
  plain?: boolean;
  className?: string;
}) {
  const awaiting = status === "SCHEDULED" && Boolean(awaitingSince);
  const style = STATUS_STYLE[status];
  const Icon = awaiting ? MessageCircleQuestion : style.Icon;
  const tone: Tone = awaiting ? "warning" : style.tone;
  const label = awaiting ? "Awaiting patient" : STATUS_LABEL[status];
  const title = awaiting ? "Asked to confirm the new time on WhatsApp: no answer yet" : undefined;
  if (plain) {
    return (
      <span className={cn("flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground", className)} title={title ?? label}>
        <span className={cn("h-2 w-2 shrink-0 rounded-full", awaiting ? "bg-st-delayed" : STATUS_DOT[status])} aria-hidden="true" />
        <span className="truncate">{label}</span>
      </span>
    );
  }
  return (
    <Badge tone={tone} className={cn("gap-1 ring-0", awaiting ? "bg-st-delayed text-white" : STATUS_FILL[status], className)} title={title}>
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      {label}
    </Badge>
  );
}

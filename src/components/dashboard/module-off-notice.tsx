import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

/** Shown in place of a page whose module the clinic switched off (Settings, Modules). */
export function ModuleOffNotice({ label, canManage }: { label: string; canManage: boolean }) {
  return (
    <div className="mx-auto mt-10 max-w-md rounded-lg border border-border bg-card p-6 text-center" data-testid="module-off">
      <h2 className="font-display text-lg font-medium">{label} is switched off</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        This clinic does not use this module. {canManage ? "Switch it back on in Settings, Modules." : "The clinic owner can switch it back on in Settings."}
      </p>
      <div className="mt-4 flex justify-center gap-2">
        <Link href="/dashboard" className={buttonVariants({ variant: "outline" })}>
          Back to the dashboard
        </Link>
        {canManage ? (
          <Link href="/dashboard/settings?tab=modules" className={buttonVariants({ variant: "primary" })}>
            Open Modules
          </Link>
        ) : null}
      </div>
    </div>
  );
}

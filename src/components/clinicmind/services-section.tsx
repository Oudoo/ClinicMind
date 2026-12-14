import Link from "next/link";
import type { ActingContext } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db } from "@/lib/db";
import { listTreatments } from "@/modules/treatments/service";
import { readHiddenModules } from "@/modules/clinic-modules/service";
import { Card, SectionTitle } from "@/components/ui/primitives";
import { ServicesEditor, type ServiceRow } from "./services-editor";

/**
 * Settings → Services: what the clinic offers, one row per service, with its
 * fees, how many sessions a course usually takes, and the way to its packages,
 * follow-up protocol and recall rules. The owner (`prices:manage`) adds and
 * edits services; everyone else reads them.
 */
export async function ServicesSection({ ctx }: { ctx: ActingContext }) {
  const canManage = can(ctx.role, "prices:manage");
  // The sentence under the table points only at the modules this clinic uses.
  const off = new Set(await readHiddenModules(ctx.tenantId));
  const [treatments, protocols, items] = await Promise.all([
    listTreatments(ctx.tenantId, { includeInactive: true }),
    db.protocol.findMany({ where: { tenantId: ctx.tenantId, status: "ACTIVE" }, select: { treatmentId: true } }),
    db.priceItem.findMany({ where: { tenantId: ctx.tenantId, active: true }, select: { treatmentId: true } }),
  ]);
  const countBy = (rows: { treatmentId: string }[]) => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.treatmentId, (counts.get(r.treatmentId) ?? 0) + 1);
    return counts;
  };
  const protocolCount = countBy(protocols);
  const itemCount = countBy(items);
  const rows: ServiceRow[] = treatments.map((t) => ({
    id: t.id,
    key: t.key,
    name: t.name,
    category: t.category,
    consultationFee: t.consultationFee,
    priceFrom: t.priceFrom,
    priceTo: t.priceTo,
    depositAmount: t.depositAmount,
    courseSessions: t.courseSessions,
    active: t.active,
    protocols: protocolCount.get(t.id) ?? 0,
    packages: itemCount.get(t.id) ?? 0,
  }));

  return (
    <div className="space-y-4">
      <SectionTitle
        level="section"
        title="Services"
        description="Everything the clinic offers. For each service: its fees, how many sessions a course usually takes (the default for a procedure recorded without a package), and the way to its packages, follow-up protocol and recall rules."
      />
      <Card className="overflow-hidden p-0">
        <ServicesEditor rows={rows} canManage={canManage} />
      </Card>
      <p className="text-xs text-muted-foreground">
        Packages and prices are on the{" "}
        <Link href="/dashboard/settings?tab=packages" className="text-accent underline-offset-2 hover:underline">
          Packages
        </Link>{" "}
        tab
        {off.has("concierge") ? null : (
          <>
            ; the steps of a service&apos;s follow-up are set under{" "}
            <Link href="/dashboard/concierge?tab=protocols" className="text-accent underline-offset-2 hover:underline">
              Concierge → Protocols
            </Link>
          </>
        )}
        {off.has("recalls") ? null : (
          <>
            {off.has("concierge") ? "; when patients are called back is set under " : ", and when patients are called back under "}
            <Link href="/dashboard/recalls?tab=rules" className="text-accent underline-offset-2 hover:underline">
              Recalls → Rules
            </Link>
          </>
        )}
        .
      </p>
    </div>
  );
}

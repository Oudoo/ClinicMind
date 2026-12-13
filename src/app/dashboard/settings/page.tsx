import { getActingContext } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { Card, SectionTitle, Badge } from "@/components/ui/primitives";
import { EmbedInstructions } from "@/components/clinicmind/embed-instructions";
import { EmbedSecretCard } from "@/components/clinicmind/embed-secret-card";
import { ClinicianToggle, InviteMemberForm, MemberAccessButton, MemberRoleSelect, ResendInviteButton } from "@/components/clinicmind/team-management";
import { BrandingForm } from "@/components/platform/tenant-admin";
import { brandingOf } from "@/modules/platform/service";
import { can, canGrantClinicianMark, grantableRoles } from "@/lib/auth/rbac";
import { BRAND, type TenantBranding } from "@/lib/brand";
import { cn, formatDate, humanize, roleLabel } from "@/lib/utils";
import { NotificationPreferences } from "@/components/clinicmind/notification-preferences";
import { MessagingIntegrationCard } from "@/components/clinicmind/messaging-integration-card";
import { DiscountLimitsCard } from "@/components/clinicmind/discount-limits";
import { discountLimits } from "@/modules/finance/discounts";
import { ReminderSettingsCard } from "@/components/clinicmind/reminder-settings-card";
import { readReminderSettings } from "@/modules/messaging/reminder-settings";
import { getTenantTimezone } from "@/modules/appointments/service";
import { SettingsTabs, resolveSettingsTab, settingsTabsFor } from "@/components/dashboard/settings-tabs";
import { PriceListSection } from "@/components/clinicmind/price-list-section";
import { ServicesSection } from "@/components/clinicmind/services-section";
import { PayRulesEditor } from "@/components/clinicmind/doctor-pay-actions";
import { payDoctors } from "@/modules/finance/doctor-pay";
import { DataImport } from "@/components/clinicmind/data-import";
import { ModulesSettings } from "@/components/clinicmind/modules-settings";
import { readHiddenModules } from "@/modules/clinic-modules/service";

// A disabled account is neither late nor refused: a grey pill on a greyed row.
const STATUS_TONE: Record<string, "default" | "success" | "warning" | "danger"> = {
  ACTIVE: "success",
  INVITED: "warning",
  DISABLED: "default",
};

export const dynamic = "force-dynamic";

/**
 * `/dashboard/settings?tab=` — one section at a time (see settings-tabs.tsx);
 * only the open section's data is read. The audit log is the last tab, at its
 * own route.
 */
export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await getActingContext();
  if (!ctx) return null;
  const sp = await searchParams;
  const tabs = settingsTabsFor(ctx.role, !!ctx.userId);
  const tab = resolveSettingsTab(Array.isArray(sp.tab) ? sp.tab[0] : sp.tab, tabs);

  const tenant = await db.tenant
    .findUnique({
      where: { id: ctx.tenantId },
      include: {
        // Only non-secret embed fields are read here; the hash never reaches a page.
        embed: { select: { enabled: true, allowedOrigins: true, secretPrefix: true, secretRotatedAt: true } },
      },
    })
    .catch(() => null);

  const canManageUsers = can(ctx.role, "users:manage");
  const grantable = grantableRoles(ctx.role);
  const team = canManageUsers && tab === "team"
    ? await db.user.findMany({
        where: { tenantId: ctx.tenantId, deletedAt: null },
        orderBy: { createdAt: "asc" },
        select: { id: true, email: true, fullName: true, role: true, status: true, isClinician: true, createdAt: true },
      })
    : [];

  const branding = (ctx.branding as TenantBranding | null) ?? null;
  const accent = branding?.accent ?? BRAND.primitives.ink;
  const embed = tenant?.embed ?? null;

  return (
    <div className="space-y-6">
      <SectionTitle title="Settings" description="Your clinic's branding, modules, team, services and prices, pay rules, messages and integrations, one section at a time." />
      <SettingsTabs tabs={tabs} active={tab} />

      {tab === "branding" ? (
        <div className="max-w-2xl">
          <Card className="space-y-4">
            <SectionTitle title="Branding" description="Each client runs their own white-labeled version." />
            {can(ctx.role, "tenant:manage") ? (
              <BrandingForm initial={brandingOf(branding)} target={{ kind: "own" }} fallbackProductName={BRAND.productName} />
            ) : (
              <>
                <Row label="Product name" value={branding?.productName ?? BRAND.productName} />
                <Row
                  label="Accent color"
                  value={
                    <span className="flex items-center gap-2">
                      <span className="h-4 w-4 rounded border border-border" style={{ background: accent }} />
                      <span className="tabular-nums text-xs">{accent}</span>
                    </span>
                  }
                />
                <Row label="Logo" value={branding?.logoUrl ? "Custom" : "Default"} />
              </>
            )}
          </Card>
        </div>
      ) : null}

      {tab === "modules" ? <ModulesSettings hidden={await readHiddenModules(ctx.tenantId)} canEdit={can(ctx.role, "tenant:manage")} /> : null}

      {tab === "domain" ? (
        <div className="max-w-2xl">
          <Card className="space-y-4">
            <SectionTitle title="Custom Domain" description="Serve the tool from the client's own domain." />
            <Row
              label="Domain"
              value={tenant?.customDomain ?? <span className="text-muted-foreground">not set</span>}
            />
            <Row
              label="Status"
              value={
                tenant?.customDomainVerified ? (
                  <Badge tone="success">verified</Badge>
                ) : (
                  <Badge tone="warning">pending DNS</Badge>
                )
              }
            />
            <Row label="Subdomain" value={`${ctx.tenantSlug}.${env.ROOT_DOMAIN}`} />
          </Card>
        </div>
      ) : null}

      {tab === "services" ? <ServicesSection ctx={ctx} /> : null}
      {tab === "packages" ? <PriceListSection ctx={ctx} sp={sp} basePath="/dashboard/settings?tab=packages" /> : null}
      {tab === "pay" && can(ctx.role, "tenant:manage") ? (
        <div className="space-y-4">
          <SectionTitle
            level="section"
            title="Pay rules"
            description="How each doctor, the owner and each nurse is paid: a share (percentage) of what is billed or collected for their work, with the lab and material costs taken off first if you choose, or a fixed fee per session; one rule for everything and, where it differs, one per category. Changes apply to every month not closed yet."
          />
          <PayRulesEditor doctors={await payDoctors(ctx.tenantId)} />
        </div>
      ) : null}
      {tab === "discounts" ? <DiscountLimitsCard initial={await discountLimits(ctx.tenantId)} canEdit={can(ctx.role, "tenant:manage")} /> : null}
      {tab === "notifications" ? <NotificationPreferences tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} /> : null}
      {tab === "messaging" ? <MessagingIntegrationCard tenantId={ctx.tenantId} userId={ctx.userId} role={ctx.role} /> : null}
      {tab === "reminders" ? (
        <ReminderSettingsCard initial={await readReminderSettings(ctx.tenantId)} canEdit={can(ctx.role, "tenant:manage")} timezone={await getTenantTimezone(ctx.tenantId)} />
      ) : null}

      {tab === "team" && canManageUsers ? (
        <Card className="space-y-4">
          <SectionTitle
            title="Team"
            description="Staff accounts of this clinic. Invited members choose their password through a single-use link. Disable the account of someone who leaves: they are signed out at once."
            action={<Badge tone="accent">{team.filter((m) => m.status !== "DISABLED").length} members</Badge>}
          />
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left">
                <th className="py-2 pr-4 data-label font-normal">Member</th>
                <th className="py-2 pr-4 data-label font-normal">Role</th>
                <th className="py-2 pr-4 data-label font-normal">Status</th>
                <th className="py-2 pr-4 data-label font-normal" title="May sign clinical notes and procedures">Clinician</th>
                <th className="py-2 pr-4 data-label font-normal">Since</th>
                <th className="py-2 data-label font-normal text-right" />
              </tr>
            </thead>
            <tbody>
              {team.map((member) => {
                const name = member.fullName ?? member.email;
                const self = member.id === ctx.userId;
                const off = member.status === "DISABLED";
                // The same rules the server applies: nobody changes their own account, or one above their ceiling.
                const mayChange = !self && grantable.includes(member.role);
                return (
                  <tr key={member.id} className={cn("border-b border-border last:border-0", off && "text-muted-foreground")}>
                    <td className="py-2.5 pr-4">
                      <div className="font-medium">{name}</div>
                      {member.fullName ? (
                        <div className="tabular-nums text-xs text-muted-foreground">{member.email}</div>
                      ) : null}
                    </td>
                    <td className="py-2.5 pr-4">
                      {mayChange && !off ? (
                        <MemberRoleSelect key={member.role} userId={member.id} name={name} role={member.role} roles={grantable} />
                      ) : (
                        <span className="text-xs text-muted-foreground">{roleLabel(member.role)}</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-4">
                      <Badge tone={STATUS_TONE[member.status] ?? "default"}>{humanize(member.status)}</Badge>
                    </td>
                    <td className="py-2.5 pr-4">
                      {off || (!mayChange && !self) ? (
                        <span className="text-xs">{member.isClinician ? "Yes" : "No"}</span>
                      ) : (
                        <ClinicianToggle
                          key={String(member.isClinician)}
                          userId={member.id}
                          initial={member.isClinician}
                          self={self}
                          lockedReason={canGrantClinicianMark(ctx, member.role) ? undefined : "Only a clinician gives this mark to an owner, a receptionist or an assistant"}
                        />
                      )}
                    </td>
                    <td className="tabular-nums py-2.5 pr-4 text-xs text-muted-foreground">
                      {formatDate(member.createdAt)}
                    </td>
                    <td className="py-2.5 text-right">
                      <div className="flex flex-wrap items-start justify-end gap-2">
                        {member.status === "INVITED" ? <ResendInviteButton userId={member.id} /> : null}
                        {mayChange ? <MemberAccessButton userId={member.id} name={name} disabled={off} /> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          <div className="border-t border-border pt-4">
            <p className="data-label mb-3">Invite a member</p>
            <InviteMemberForm roles={grantable} />
          </div>
        </Card>
      ) : null}

      {tab === "import" && can(ctx.role, "tenant:manage") ? <DataImport /> : null}

      {tab === "embed" ? (
        <Card className="space-y-4">
          <SectionTitle
            title="Embed on your website"
            description="Drop ClinicMind into the clinic's website or another portal."
            action={
              <Badge tone={embed?.enabled ? "success" : "default"}>
                {embed?.enabled ? "embedding enabled" : "embedding off"}
              </Badge>
            }
          />
          <Row
            label="Allowed origins"
            value={
              embed?.allowedOrigins?.length
                ? embed.allowedOrigins.join(", ")
                : "none configured — token requests are refused"
            }
          />
          <EmbedSecretCard
            secretPrefix={embed?.secretPrefix ?? null}
            rotatedAt={embed?.secretRotatedAt?.toISOString() ?? null}
            canRotate={can(ctx.role, "embed:manage")}
          />
          <EmbedInstructions appUrl={env.APP_URL} tenantSlug={ctx.tenantSlug} />
        </Card>
      ) : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="data-label">{label}</span>
      <span className="text-sm font-medium">{value}</span>
    </div>
  );
}

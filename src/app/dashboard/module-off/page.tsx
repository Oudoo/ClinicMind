import type { Metadata } from "next";
import { getActingContext } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { ModuleOffNotice } from "@/components/dashboard/module-off-notice";
import { CLINIC_MODULES } from "@/modules/clinic-modules/registry";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Switched off" };

/**
 * Served by the proxy in place of every page of a module the clinic switched
 * off (Settings, Modules), whatever address was asked for: the module's own
 * page is never rendered, so nothing of it reaches the browser.
 */
export default async function ModuleOffPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const ctx = await getActingContext();
  if (!ctx) return null;
  const { m } = await searchParams;
  const label = CLINIC_MODULES.find((mod) => mod.key === m)?.label ?? "This page";
  return <ModuleOffNotice label={label} canManage={can(ctx.role, "tenant:manage")} />;
}

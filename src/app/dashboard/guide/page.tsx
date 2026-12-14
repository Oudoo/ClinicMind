import type { Metadata } from "next";
import { getActingContext } from "@/lib/auth/session";
import { Card, SectionTitle } from "@/components/ui/primitives";
import { GuideAsk } from "@/components/clinicmind/guide-ask";
import { GuideFooter, GuideSteps } from "@/components/clinicmind/guide-steps";
import { guidesFor } from "@/modules/guide/library";
import { readHiddenModules } from "@/modules/clinic-modules/service";
import { canDo, suggestedQuestions, toCard } from "@/modules/guide/service";
import { GUIDE_AREAS } from "@/modules/guide/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "How do I…" };

/**
 * `/dashboard/guide` — ask how to do something in ClinicMind and get the
 * steps (POST /api/guide), or browse every guide for the tasks this role does.
 * Open to everyone signed in to the clinic.
 */
export default async function GuidePage() {
  const ctx = await getActingContext();
  if (!ctx) return null;
  const actor = { role: ctx.role, isClinician: ctx.isClinician };
  // Only the guides of the modules this clinic uses (Settings, Modules).
  const library = guidesFor(await readHiddenModules(ctx.tenantId));
  const mine = library.filter((g) => canDo(g, actor));

  return (
    <div className="space-y-8">
      <div className="max-w-3xl space-y-4">
        <SectionTitle title="How do I…" description="Ask how to do something in ClinicMind and get the steps, screen by screen." />
        <GuideAsk suggestions={suggestedQuestions(actor, library)} />
      </div>

      <section className="space-y-4">
        <SectionTitle level="section" title="All guides" description={`${mine.length} tasks you can do with your role.`} />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {GUIDE_AREAS.map((area) => {
            const list = mine.filter((g) => g.area === area);
            if (!list.length) return null;
            return (
              <Card key={area} className="space-y-1 self-start">
                <p className="data-label mb-2">{area}</p>
                {list.map((g) => (
                  <details key={g.id} id={g.id} className="group border-b border-border last:border-0">
                    <summary className="cursor-pointer list-none py-2.5 text-sm font-medium hover:text-accent group-open:text-accent">{g.title}</summary>
                    <div className="space-y-4 pb-4 pt-1">
                      <GuideSteps steps={g.steps} />
                      <GuideFooter card={toCard(g, actor)} />
                    </div>
                  </details>
                ))}
              </Card>
            );
          })}
        </div>
      </section>
    </div>
  );
}

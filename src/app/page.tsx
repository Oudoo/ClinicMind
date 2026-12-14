import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { BRAND } from "@/lib/brand";
import { introInitScript } from "@/lib/theme";
import { LandingIntro } from "@/components/landing/intro";
import { PulseField } from "@/components/landing/pulse-field";

/**
 * The public home page: one screen, one sentence and the way in. Black and
 * white, with the rows of a record and a heartbeat moving through them behind
 * the words. On the first visit of a session an intro card plays first
 * (see intro.tsx); the words rise in once it lifts.
 */
export default function LandingPage() {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: introInitScript }} />
      <LandingIntro left="Your clinic," right="one record." />

      <div className="cm-landing relative h-[100svh] min-h-[32rem] overflow-hidden bg-[#0b0b0b] text-white">
        <PulseField className="absolute inset-0 h-full w-full" />
        {/* Calm behind the words, so the sentence always reads first. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_70%_60%_at_22%_55%,rgba(11,11,11,0.94)_0%,rgba(11,11,11,0.7)_45%,rgba(11,11,11,0)_80%)]"
        />

        <div className="relative z-10 mx-auto flex h-full max-w-6xl flex-col pb-[max(2rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))] pt-[max(1.5rem,env(safe-area-inset-top))] sm:pl-8 sm:pr-8">
          <header className="cm-rv flex items-center gap-2.5" style={{ "--d": 0 } as React.CSSProperties}>
            <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true" className="shrink-0">
              <rect x="1" y="1" width="30" height="30" rx="7.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M16 9v14M9 16h14" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            </svg>
            <span className="font-display text-base font-medium">{BRAND.productName}</span>
          </header>

          <main className="flex flex-1 items-center">
            <div>
              <h1
                className="cm-rv max-w-[18ch] font-display text-[2.375rem] font-medium leading-[1.06] tracking-[-0.035em] [text-wrap:balance] sm:text-[3.25rem] lg:text-[4rem]"
                style={{ "--d": 1 } as React.CSSProperties}
              >
                One record of truth for the clinic, with AI that only speaks from it.
              </h1>
              <div className="cm-rv mt-10" style={{ "--d": 2 } as React.CSSProperties}>
                <Link
                  href="/login"
                  className="group inline-flex h-12 items-center gap-2.5 rounded-lg bg-white px-6 text-[0.9375rem] font-medium text-[#0b0b0b] transition-colors hover:bg-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0b0b]"
                >
                  Sign in
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                </Link>
              </div>
            </div>
          </main>
        </div>
      </div>
    </>
  );
}

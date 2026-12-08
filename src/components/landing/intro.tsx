"use client";

import { useEffect } from "react";

const SEEN_KEY = "cm-intro";

/**
 * Runs before the page paints (inline, on the landing page only): the intro
 * plays once per visit, never for reduced motion. It only sets a class on
 * <html>; the CSS keeps the intro hidden without it.
 */
export const introInitScript = `(function(){try{if(!window.matchMedia("(prefers-reduced-motion: reduce)").matches&&!sessionStorage.getItem("${SEEN_KEY}"))document.documentElement.classList.add("has-intro")}catch(e){}})();`;

/**
 * The opening card: a line draws down the middle, the two halves of the
 * phrase rise on either side, and a black curtain lifts into the page. About
 * 2.3 seconds; a click or a key skips it. Afterwards `intro-done` on <html>
 * lets the page's own words rise in.
 */
export function LandingIntro({ left, right }: { left: string; right: string }) {
  useEffect(() => {
    const root = document.documentElement;
    if (!root.classList.contains("has-intro")) {
      root.classList.add("intro-done");
      return;
    }
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try {
        sessionStorage.setItem(SEEN_KEY, "1");
      } catch {
        // storage may be blocked: the intro then plays on the next visit too
      }
      root.classList.remove("has-intro");
      root.classList.add("intro-done");
    };
    const timer = window.setTimeout(finish, 2320);
    const skip = () => {
      window.clearTimeout(timer);
      const el = document.querySelector(".cm-intro");
      if (!el || el.classList.contains("is-skipping")) return;
      el.classList.add("is-skipping");
      window.setTimeout(finish, 440);
    };
    const el = document.querySelector(".cm-intro");
    el?.addEventListener("click", skip);
    window.addEventListener("keydown", skip, { once: true });
    return () => {
      window.clearTimeout(timer);
      el?.removeEventListener("click", skip);
      window.removeEventListener("keydown", skip);
      // Leaving the page mid-intro must not leave the class on the rest of the app.
      root.classList.remove("has-intro");
    };
  }, []);

  return (
    <div className="cm-intro" aria-hidden="true">
      <div className="cm-intro__half cm-intro__half--a font-display">
        <span>{left}</span>
      </div>
      <div className="cm-intro__line" />
      <div className="cm-intro__half cm-intro__half--b font-display">
        <span>{right}</span>
      </div>
      <div className="cm-intro__curtain" />
    </div>
  );
}

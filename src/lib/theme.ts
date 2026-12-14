/**
 * The scripts written into a page as text, which run before it paints: the light or dark choice
 * (where the browser keeps it, and the script that applies it) and the home page's opening.
 *
 * This file must stay free of "use client". The root layout puts the script in the page's <head>,
 * and a value the server takes from a browser-side file reaches the browser as a reference to that
 * file's script: React then cannot match the <head> until that script has arrived, and when it
 * arrives after the others it loses its place in the page, raises its error 418 and draws the whole
 * page again (what someone typed in the first moment included). A plain string has no such wait.
 */
export const THEME_STORAGE_KEY = "cm-theme";

/** Inline script for the root layout: applies the stored theme before first paint. */
export const themeInitScript = `(function(){try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t==="dark"||(!t&&window.matchMedia("(prefers-color-scheme: dark)").matches)){document.documentElement.classList.add("dark")}}catch(e){}})();`;

/** Where the browser notes that the home page's opening has played in this visit. */
export const INTRO_SEEN_KEY = "cm-intro";

/**
 * Runs before the home page paints (inline, on that page only): the opening plays once per visit,
 * never for reduced motion. It only sets a class on <html>; the CSS keeps the opening hidden
 * without it. Kept here, with no "use client", for the reason given at the top of this file.
 */
export const introInitScript = `(function(){try{if(!window.matchMedia("(prefers-reduced-motion: reduce)").matches&&!sessionStorage.getItem("${INTRO_SEEN_KEY}"))document.documentElement.classList.add("has-intro")}catch(e){}})();`;

"use client";

import { useEffect, useRef } from "react";

/**
 * The landing page's background: thin white lines across a black field, like
 * the rows of a record, with a heartbeat travelling through them. Each line
 * carries the beat a little later than the one above, so the pulse moves as a
 * slow diagonal; it fades towards the edges and stays low behind the words.
 * Pauses when the tab is hidden; one still frame for reduced motion.
 */
export function PulseField({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 0;
    let height = 0;
    let frame = 0;
    let running = true;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas!.clientWidth;
      height = canvas!.clientHeight;
      canvas!.width = Math.round(width * dpr);
      canvas!.height = Math.round(height * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    // One heartbeat over x in [0, 1]: a small P wave, the sharp QRS spike, a rounded T wave.
    function beat(x: number): number {
      const g = (c: number, w: number, a: number) => a * Math.exp(-((x - c) ** 2) / (2 * w * w));
      return g(0.18, 0.025, 0.12) - g(0.38, 0.008, 0.18) + g(0.42, 0.01, 1) - g(0.46, 0.01, 0.32) + g(0.7, 0.05, 0.26);
    }

    function draw(t: number) {
      ctx!.clearRect(0, 0, width, height);
      const gap = width < 640 ? 22 : 28;
      const rows = Math.ceil(height / gap) + 1;
      const step = width < 640 ? 6 : 8;
      const span = Math.max(width * 0.55, 420); // the width of one beat on screen
      const speed = 0.11; // screen widths per second
      for (let r = 0; r < rows; r++) {
        const y0 = r * gap + gap / 2;
        const ny = (y0 / height) * 2 - 1;
        // Lines further from the middle row are fainter.
        const rowFade = 1 - Math.min(1, Math.abs(ny)) * 0.55;
        const head = ((t * speed + r * 0.035) % 1.15) * (width + span) - span;
        ctx!.beginPath();
        for (let x = 0; x <= width + step; x += step) {
          const local = (x - head) / span;
          const pulse = local >= 0 && local <= 1 ? beat(local) : 0;
          const drift = Math.sin(x * 0.006 + t * 0.6 + r * 0.4) * 0.6;
          const nx = (x / width) * 2 - 1;
          // Quieter behind the words (left and centre), stronger towards the right edge.
          const calm = 0.35 + 0.65 * Math.min(1, Math.max(0, (nx + 0.2) / 1.1));
          const y = y0 - pulse * gap * 1.6 * calm * rowFade - drift;
          if (x === 0) ctx!.moveTo(x, y);
          else ctx!.lineTo(x, y);
        }
        ctx!.strokeStyle = `rgba(255,255,255,${(0.07 + 0.11 * rowFade).toFixed(3)})`;
        ctx!.lineWidth = 1;
        ctx!.stroke();
      }
    }

    function loop(now: number) {
      if (!running) return;
      draw(now / 1000);
      frame = requestAnimationFrame(loop);
    }

    function onVisibility() {
      if (document.hidden) {
        running = false;
        cancelAnimationFrame(frame);
      } else if (!still && !running) {
        running = true;
        frame = requestAnimationFrame(loop);
      }
    }

    resize();
    const observer = new ResizeObserver(() => {
      resize();
      if (still) draw(4.2);
    });
    observer.observe(canvas);
    if (still) draw(4.2);
    else frame = requestAnimationFrame(loop);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      running = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <canvas ref={ref} aria-hidden="true" className={className} />;
}

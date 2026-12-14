"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useHiddenModules } from "./hidden-modules";

/**
 * A link into a module that a clinic may have switched off (Settings, Modules).
 * While the module is on it is an ordinary link; while it is off the words stay
 * as plain text (an invoice number in a sentence still reads), or nothing is
 * shown when `whenOff="nothing"`.
 */
export function ModuleLink({
  href,
  className,
  offClassName,
  whenOff = "text",
  children,
}: {
  href: string;
  className?: string;
  /** Classes for the plain text shown while the module is off (the link's own, without the link styling). */
  offClassName?: string;
  whenOff?: "text" | "nothing";
  children: ReactNode;
}) {
  const { isOff } = useHiddenModules();
  if (isOff(href)) return whenOff === "nothing" ? null : <span className={offClassName}>{children}</span>;
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}

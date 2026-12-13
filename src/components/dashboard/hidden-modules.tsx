"use client";

import { createContext, useContext } from "react";
import { isHiddenPath } from "@/modules/clinic-modules/registry";

/** The modules this clinic switched off (Settings, Modules), for the parts of a page that link into them. */
const HiddenModulesContext = createContext<readonly string[]>([]);

export const HiddenModulesProvider = HiddenModulesContext.Provider;

/** `hidden` holds the keys; `isOff(href)` says whether a link leads into a hidden module. */
export function useHiddenModules(): { hidden: readonly string[]; isOff: (href: string) => boolean } {
  const hidden = useContext(HiddenModulesContext);
  return { hidden, isOff: (href: string) => isHiddenPath(href, hidden) };
}

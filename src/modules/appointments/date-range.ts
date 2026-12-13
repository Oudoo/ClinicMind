import { addDays, dateKeyInTz, endOfDayInTz, formatDateInTz, fromDateKey, startOfDayInTz, startOfWeekInTz } from "@/lib/time";

/**
 * The stretch of days a list of appointments covers, chosen from the address
 * (`?range=today|yesterday|tomorrow|week|month|custom&from=YYYY-MM-DD&to=YYYY-MM-DD`).
 * Days are whole days on the clinic clock; the week starts where the calendar's does.
 * A custom stretch reads either way round and is capped at a year, so one request never
 * asks for the whole book. Anything unreadable falls back to today.
 */
export const RANGE_PRESETS = ["today", "tomorrow", "yesterday", "week", "month", "custom"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];

export const RANGE_LABEL: Record<RangePreset, string> = {
  today: "Today",
  tomorrow: "Tomorrow",
  yesterday: "Yesterday",
  week: "This week",
  month: "This month",
  custom: "Custom dates",
};

export const MAX_RANGE_DAYS = 366;

export interface ResolvedRange {
  preset: RangePreset;
  from: Date;
  to: Date;
  /** First and last day, as local date keys (what the date fields show). */
  fromKey: string;
  toKey: string;
  /** "Sunday 13 December 2026" for one day, "13 Dec – 19 Dec 2026" for more. */
  label: string;
  singleDay: boolean;
}

export function resolveRange(params: { range?: string; from?: string; to?: string }, now: Date, timeZone: string): ResolvedRange {
  const today = startOfDayInTz(now, timeZone);
  const asked = (RANGE_PRESETS as readonly string[]).includes(params.range ?? "") ? (params.range as RangePreset) : params.from || params.to ? "custom" : "today";

  let preset: RangePreset = asked;
  let first = today;
  let last = today;
  switch (asked) {
    case "tomorrow":
      first = last = addDays(today, 1, timeZone);
      break;
    case "yesterday":
      first = last = addDays(today, -1, timeZone);
      break;
    case "week":
      first = startOfWeekInTz(today, timeZone);
      last = addDays(first, 6, timeZone);
      break;
    case "month": {
      const key = dateKeyInTz(today, timeZone);
      first = fromDateKey(`${key.slice(0, 7)}-01`, timeZone) ?? today;
      // The first of next month, less a day.
      const next = fromDateKey(`${dateKeyInTz(addDays(first, 32, timeZone), timeZone).slice(0, 7)}-01`, timeZone) ?? addDays(first, 31, timeZone);
      last = addDays(next, -1, timeZone);
      break;
    }
    case "custom": {
      const a = params.from ? fromDateKey(params.from, timeZone) : null;
      const b = params.to ? fromDateKey(params.to, timeZone) : null;
      if (!a && !b) {
        preset = "today";
        break;
      }
      // One end given: that day alone.
      first = a ?? b!;
      last = b ?? a!;
      if (first.getTime() > last.getTime()) [first, last] = [last, first];
      const cap = addDays(first, MAX_RANGE_DAYS - 1, timeZone);
      if (last.getTime() > cap.getTime()) last = cap;
      break;
    }
    default:
      break;
  }

  const fromKey = dateKeyInTz(first, timeZone);
  const toKey = dateKeyInTz(last, timeZone);
  const singleDay = fromKey === toKey;
  const label = singleDay
    ? formatDateInTz(first, timeZone, { weekday: "long", day: "2-digit", month: "long", year: "numeric" })
    : `${formatDateInTz(first, timeZone, { day: "2-digit", month: "short", ...(fromKey.slice(0, 4) === toKey.slice(0, 4) ? {} : { year: "numeric" }) })} – ${formatDateInTz(last, timeZone)}`;
  return { preset, from: first, to: endOfDayInTz(last, timeZone), fromKey, toKey, label, singleDay };
}

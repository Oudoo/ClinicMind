---
name: ClinicMind
description: The interface of a clinic's working day, for staff who read it hundreds of times a day.
colors:
  page: "hsl(0 0% 98%)"
  rail: "hsl(240 5% 96%)"
  surface: "hsl(0 0% 100%)"
  muted: "hsl(240 5% 96%)"
  ink: "hsl(0 0% 9%)"
  ink-muted: "hsl(240 4% 36%)"
  rule: "hsl(240 5% 90%)"
  field-border: "hsl(240 4% 82%)"
  accent: "hsl(218 68% 36%)"
  accent-tint: "hsl(218 60% 96%)"
  on-accent: "hsl(0 0% 100%)"
  success: "hsl(152 63% 28%)"
  warning: "hsl(30 92% 33%)"
  danger: "hsl(0 72% 45%)"
typography:
  page-title:
    fontFamily: "IBM Plex Sans, IBM Plex Sans Arabic, system-ui, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 600
    lineHeight: 1.27
    letterSpacing: "-0.02em"
  section-heading:
    fontFamily: "IBM Plex Sans, IBM Plex Sans Arabic, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.6
    letterSpacing: "-0.01em"
  figure:
    fontFamily: "IBM Plex Sans, IBM Plex Sans Arabic, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  body:
    fontFamily: "IBM Plex Sans, IBM Plex Sans Arabic, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: "IBM Plex Sans, IBM Plex Sans Arabic, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.33
  code:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
spacing:
  row: "12px"
  card: "20px"
  section: "32px"
components:
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "20px"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.lg}"
    height: "36px"
  button-outline:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    height: "36px"
  badge:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.md}"
    height: "20px"
  nav-item-active:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "32px"
---

# Design System: ClinicMind

> **Unslop direction (design/unslop, November 2026).** Calm, exact, quietly warm: the consultation
> room in daylight. Graphite surfaces, prescription ink as the one accent, IBM Plex with its
> Arabic sibling. Three places get the richness: today's hour rail on the overview, the
> escalation countdown on the concierge board and the collected-per-day chart in finance. The
> signature detail is the ink "Signed" mark (`SignedMark`), used on every signed visit,
> procedure and day close and nowhere else. Badges are hairlines with a coloured word; only
> danger keeps a tint. One solid button to a screen, one accent per chart.

> Written from the code as it stands after the interface pass over every screen (November 2026),
> without an interview. `PRODUCT.md` says who the product is for; this file says how its screens
> are built. The tokens live in `src/app/globals.css` and `tailwind.config.ts`, the shared parts
> in `src/components/ui/`.

## Overview

A working tool, read at a desk with a patient waiting. Screens are quiet and dense: one neutral
ground, white surfaces for content that belongs together, one accent, and colour kept for state.
Every screen opens on what the person should do now, then on what happened.

The navigation, the overview and the appointments are the reference screens: when a rule here
is unclear, read how they do it. The public home page is the one persuasive surface and has its
own section below.

## Colors

All colours are CSS variables, so the dark theme and a clinic's own accent need no rebuild.

- **Ground and surfaces.** The page is `page`; content sits on `surface`. `muted` fills quiet
  chips and hovered rows.
- **Navigation.** The rail and the top bar are clinic blue with white text (`.cm-navy` in
  `globals.css`). The class redefines the tokens inside it, so a link, the search field or an
  icon button placed there reads on the blue without a variant of its own.
- **Appointment statuses.** One solid colour per step of a visit, with white text, the same on
  the calendar, the dashboard and every list: open (cyan), confirmed (navy), checked in (teal),
  in progress (purple), completed (green), delayed (orange), cancelled (magenta), no show
  (maroon), waiting list (olive). The tokens are `--st-*`; the classes, the words and the order
  of the legend live in `src/modules/appointments/status-colors.ts`. Use them from there, never
  a colour of your own. "Delayed" is not stored: it is a booked or confirmed visit whose time
  has passed with nobody checked in.
- **Text.** `ink` for content, `ink-muted` for labels and secondary lines. Both read at 4.5:1 or
  better on every ground above.
- **Accent.** One colour, prescription ink (`#1D4B9A`) by default: the primary button, the current item, links, and
  the visit under way. A clinic may replace it (`src/lib/brand.ts`), so never rely on it being
  ink, and never use it for meaning that `success`, `warning` or `danger` carry.
- **State.** `success` done or settled, `warning` someone is waiting or money is owed, `danger`
  late, overdue or a no-show. Each is dark enough to be text on white and on its own 10% tint.
  A state is never told by colour alone: it has a word, and a mark of its own.
- **Dark theme.** The same roles with lighter state colours. Accent-coloured text is lightened
  there by a rule in `globals.css`, because the fill colour is too dim to read on a dark surface.

## Typography

One family for the interface, IBM Plex Sans, with its Arabic sibling IBM Plex Sans Arabic for
patient documents and Arabic names, and tabular figures wherever numbers line up (times, counts,
money). IBM Plex Mono is for codes, reference numbers and chart axes only: an invoice
number, a national ID, a procedure code. It is never a label style.

| Role | Size | Use |
| --- | --- | --- |
| `page-title` | 22px, 600 | The one title of a page (`SectionTitle` outside a card) |
| `section-heading` | 15px, 600 | A heading inside a card, or `SectionTitle level="section"` |
| `figure` | 24px, 600 | A headline number in a `StatStrip` |
| `body` | 14px | Rows, forms, sentences |
| `label` | 12px, 500 | Field, column and figure labels (`.data-label`), chips |

Labels are sentence case. No capitals for emphasis, no letter-spacing on labels, nothing below
12px. Arabic is never letter-spaced or set in capitals.

## Layout

- **Shell.** A 240px rail on wide screens and a drawer below `lg`; a 56px top bar with the
  patient search, notifications, the theme switch and the account. The rail scrolls on its own.
- **Navigation.** Four pages are always in view: Overview, Appointments, Patients, Reports.
  Everything else is in three groups (Front desk, Clinical, Money) whose order and starting
  state follow the role (`navPlan` in `src/components/dashboard/shell.tsx`). Settings and "How
  do I…" are in the top bar, beside the notifications. A new page goes into the group of the
  work it belongs to, never into the top four. Settings is one page per section (`?tab=`):
  branding, domain, team, services, packages (the price list), pay rules, import data, notifications,
  messaging, reminders, discounts, embed, audit log.
- **The assistant** is a round button at the bottom left of every screen, for clinicians: a
  panel with Chat (the clinic's records) and Evidence (the literature and the library).
- **A page** is a title, then its content in order of urgency: what to do now, the list being
  worked, supporting figures, charts last. `space-y-4` inside a block, `space-y-8` between blocks.
- **Lists are rows.** One surface, rows divided by rules, 12px of vertical padding, the action at
  the end of the row. A row stacks on a phone with the status beside the time.
- **Figures** sit together in one surface (`Bento` with `Metric` or `Kpi`, or `StatStrip`), set
  apart by space, not in a card each. A worklist page opens on its list; figures support it.
- **Filters** apply as soon as they are chosen (`FilterForm`); a text search applies on Enter.
- **Small screens.** Nothing scrolls sideways at 390px. Touch targets in the menu are 44px.

## Elevation & Depth

Flat. A surface is told from the ground by its border and a 1px shadow, not by lift. Menus and
dialogs are the only things that float, with one shadow each. No blur, no glass, no gradients as
decoration.

## Shapes

8px corners on surfaces, buttons and fields; 6px on chips and menu items; full circles for the
account initials and status dots. Borders are 1px in `rule`. No coloured stripe down one side of
a card or row.

## Components

- **Card** (`Card`, `.bento`): one bordered surface for content that belongs together. Never
  inside another card: divide with rules or space instead.
- **SectionTitle**: the page title at the top of a page, a section heading inside a card. Its
  action drops below the text on a narrow screen.
- **Bento** with **Metric** or **Kpi**: several figures in one surface, each with a label, the
  figure, the change against the period before (`DeltaChip`, on `Kpi`) and one line of context.
  A figure is coloured only when it is a state, and its hint says why. **StatStrip** is the same
  idea from a list of data (the overview, where the figures depend on the role).
- **Badge**: a short state beside the thing it describes, 20px high, sentence case. Give it an
  icon or `dot` when it is a status. Tone by meaning: `success` done, paid, settled; `warning`
  waiting, owed, due; `danger` late, overdue, refused; `accent` under way; `default` neutral.
  A plain fact (a count, a category) is text, not a badge.
- **Words for stored values**: nothing from the database is shown as stored (`PART_PAID`,
  `whatsapp_cloud`). A module's label map says it; otherwise `humanize()` and `roleLabel()` in
  `src/lib/utils.ts`.
- **Appointment status** (`AppointmentStatusBadge`): a solid pill in the status colour, with its
  word and a mark of its own. `plain` is a coloured dot and the word, for a narrow place.
- **Calendar** (`AppointmentCalendar`): opens on today as a time grid, a column per doctor (or
  per room when the day's bookings carry rooms, as records brought from another system do), each
  booking a block in its status colour as tall as it is long. Week is a column per day; List is
  the month as a table with its three counts. The legend names the colours and hides one when
  pressed. Pressing a block opens the booking with its next step as the one green button;
  pressing an empty slot books that time in that column.
- **Dashboard**: today's appointments as coloured bars (the round button takes a visit to its
  next step), the invoices to collect beside them, then what needs attention. The clinic's
  figures and charts are folded under one line: the day's work is never buried under them.
- **Simple first**: a screen opens on the few things done every day; settings, rarely used
  filters and figures sit one press away (a tab, a folded section, the booking's panel).
- **Next step**: where bookings are listed for someone who may change them, the usual next move
  (confirm, check in, start, complete: `NEXT_STATUS`) is one outlined button on the row; every
  other move is in the row's menu. Moves that record something clinical or financial ask first.
- **Buttons** are colour-coded by what they do, the same way on every screen, so a hand knows
  them before the eye reads them: `primary` (the accent) creates, books, saves, sends and signs;
  `success` (green) takes money and moves a visit on (check in, complete, record payment);
  `danger` (red) takes something back or removes it (cancel, no-show, void, refund, discard);
  `outline` and `ghost` are the rest. Each has a quieter `*-outline` form for rows and toolbars.
  One solid button to a view.
- **Select**: carries a chevron (`.select-caret`). A filter applies when it is chosen; it has no
  "Apply" button (`FilterForm`).
- **Empty state**: what is missing and what to do about it. A dashed box on the page; inside a
  card, `inCard` drops the box.
- **Dialog**: a title that says what will happen, one main action. On a phone the actions stack
  at full width with the main one on top. Confirming something that cannot be taken back (a
  cancellation, a no-show, a void) is the one place for a solid red button.

## The home page

`src/app/page.tsx` is the only page that persuades: it is for someone deciding whether this is
for their clinic, and for staff on their way to signing in. It keeps the product's own look and
uses it as the argument: one statement of the offer, then a working day hour by hour, where each
moment is a real piece of a screen (the day's list, a draft note, a cited answer, an invoice, a
recall, the day close) with the demo clinic's sample data. The pieces are pictures: inert, and
described by a label. The first one moves a visit through its steps; visitors who ask for less
motion see it at rest. No customer names, figures or testimonials exist, so the page has none:
do not add any. Sign in is the only action.

## Do's and Don'ts

**Do**

- Open a screen on the next action for the person's role, then the history.
- Say a state in words, with its mark and tone, the same way everywhere.
- Use the tokens (`bg-card`, `text-muted-foreground`, `text-warning`), never a raw colour.
- Keep times, counts and money in tabular figures; write money as whole EGP.
- Check a changed screen at 1440px and 390px, in the dark theme, and with a long Arabic name.

**Don't**

- Don't build a page out of equal cards, or put a card inside a card.
- Don't put a small label above a heading to introduce it; write a better heading.
- Don't use monospace, capitals or letter-spacing to make a label look technical.
- Don't show a sum of unlike things ("35 open"); name each thing and its count.
- Don't add a chart or a figure before the work it supports.
- Don't suggest that a financial record can be edited or deleted.

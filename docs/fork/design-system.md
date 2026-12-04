# Fork design system

The fork's own screens (Bots and the bot Workspace, Inbox, fork settings blocks, and their mobile
counterparts) share one visual language: quiet, low-noise, and clearly layered. Hierarchy comes
from surfaces and space, not from lines and color.

This page extends T3 Code's design. It never replaces it:

- [Web UI](../internals/10_web-ui.md) still applies: primitives own their look, no `className`
  restyles, no raw elements dressed up as controls.
- [Inbox design](./inbox-design.md) owns color roles and icons. This page owns layering, density,
  and the shared patterns below.

## Three layers

```text
fork screens        Bots, Workspace, Inbox, fork settings blocks   uses the two layers below
fork patterns       surface, section, row, pill, show more          defined here
upstream base       theme tokens, components/ui, mobile ui,         read-only
                    SettingsSection/Row, Sidebar, ComposerBanner
```

1. **The upstream base is read-only.** Don't edit upstream tokens, primitives, or their looks to
   get a fork style. Every upstream edit is a merge conflict on the next sync.
2. **Fork patterns only add.** They are built from upstream tokens (`foreground`,
   `muted-foreground`, `ring`, mobile `grouped-card`) and upstream primitives (`Button`, `Badge`,
   `Tooltip`, `Collapsible`, `ListSection`). No new CSS variables, no fixed colors. When upstream
   changes a theme, the fork follows for free.
3. **Whoever draws the frame sets the language.** Fork content inside an upstream frame (a sidebar
   group, a block on an upstream Settings page, a composer banner) uses that frame's components:
   `CollapsibleSectionHeader`, `SettingsSection`/`SettingsRow`, `ComposerBanner`. A canvas the fork
   draws itself (the Workspace panel, the Bots page, the Inbox list and panels, mobile bot screens)
   uses the patterns on this page. When unsure, follow upstream.

The web patterns live in [`fork/ui/styles.ts`](../../apps/web/src/fork/ui/styles.ts) and
[`fork/ui/disclosure.tsx`](../../apps/web/src/fork/ui/disclosure.tsx). The Workspace section layout
uses `WorkspaceSection` in [`BotsPage.tsx`](../../apps/web/src/fork/bot/BotsPage.tsx). The mobile
reference is [`BotWorkspaceRouteScreen.tsx`](../../apps/mobile/src/fork/bots/BotWorkspaceRouteScreen.tsx).

## Principles

### One ink, many alphas

Every neutral is the foreground color at some alpha, so it stays neutral under any theme. `accent`
and `muted` are theme surfaces that custom themes may tint; fork canvases don't use them for
hover or cards.

| Use                            | Web                                                                           | Mobile                             |
| ------------------------------ | ----------------------------------------------------------------------------- | ---------------------------------- |
| Soft surface (card)            | `bg-foreground/5`                                                             | `bg-grouped-card`                  |
| Hover, focus-within            | `bg-foreground/5` (stacks to ~10% on cards)                                   | pressed: `bg-row-hover`            |
| Selected, pressed              | `bg-foreground/8`                                                             | `bg-row-hover`                     |
| Pill action                    | `bg-foreground/8`, hover `/12`                                                | `bg-row-hover`                     |
| Text: primary                  | `text-foreground`                                                             | `text-foreground`                  |
| Text: secondary (body, notes)  | `text-muted-foreground`                                                       | `text-foreground-muted`            |
| Text: tertiary (times, counts) | `text-muted-foreground/70`                                                    | `text-foreground-muted opacity-70` |
| Color                          | status and "about you" only, per [color roles](./inbox-design.md#color-roles) | same                               |

The tertiary tier is for metadata the user can skip. Anything they must read stays secondary or
stronger. Background changes ease with `transition-colors duration-120`; nothing loops.

### Surfaces

A block of content uses at most one surface level:

- **Canvas**: the page itself (`bg-background`, `bg-sidebar`, mobile `bg-screen`).
- **Soft surface**: a borderless, shadowless `rounded-xl bg-foreground/5` card for a group of
  related rows. On mobile, `ListSection` already draws this.
- **No card**: free text, a single fact, or a panel holding only one group sits on the canvas,
  set apart by its title and space.
- **Overlay**: menus, popovers, dialogs. Their primitives own borders and shadows.

Borders belong to inputs, overlays, and structural lines (reply-thread rails, time dividers),
never to content cards. Surfaces don't nest; inside a card, group with space and a small title.
Selection is `bg-foreground/8` with `text-foreground`; `primary` is kept for focus and "about you".

Check every new surface in light and dark, on both `background` and `card` parents: in dark mode
`bg-foreground/5` on pure black is faint. If it reads too weak, adjust the one shared surface class,
not call sites.

### Section titles

- Outside and above the card: web `text-xs font-medium text-muted-foreground`; mobile
  `textRole="footnote"` with `font-t3-medium text-foreground-muted`.
- No icons, subtitles, or parenthesized counts or notes. One icon action may sit at the right of
  the title row (add, configure); no text buttons there.
- Title to content: `gap-1.5` web, `gap-2` mobile. Between sections: `gap-5` in panels, `gap-6`
  on pages and on mobile.
- A folding title shows its count at the right. On hover or focus the count gives way to a chevron
  in the same grid cell, so nothing shifts. The row gets `hover:bg-foreground/5`, like the
  sidebar's header rows. Touch screens show the chevron always; mobile folds on tapping the row.
- A folding title without a count keeps its chevron visible.

### Rows and status

- Rows inside a card are set apart by space (`gap-0.5` to `gap-2`), never by `border-t`,
  `divide-y`, or upstream `separated`/`divided` props.
- One row shape: `[status icon] [title, truncating] [time or one action]`.
- Say each state once. The left icon carries status; the right carries only a relative time
  (`3h`, `tabular-nums`, tertiary). Add a `Badge` only for states that wait on the user, with a
  leading dot (`size-1.5 rounded-full bg-current`). Finished rows dim their title to
  `text-muted-foreground` instead of adding "Done".
- A row's one secondary action replaces its time on hover, in the same grid cell, and is always
  visible on touch screens.

### Actions

- No underlined buttons. An inline secondary action brightens text
  (`text-muted-foreground hover:text-foreground`); a standalone one is a neutral pill or
  `Button variant="ghost-muted" size="xs"`. Underline only marks a navigational title link on
  hover and links inside Markdown prose.
- Icon-only actions are `Button size="icon-xs"` (or `icon-sm`) with `variant="ghost-muted"`, an
  `aria-label`, and a tooltip. On desktop they appear on row hover or focus; on touch screens they
  stay visible. At most one icon stays visible per row; the rest go in a "more" menu.
- Primary actions use `Button variant="default"` on web. Mobile may use the upstream
  `prominent-action` token.
- An approval reads as: a tertiary `text-2xs` label ("Needs you"), the content, then the primary
  action and a `ghost-muted` Discard. Bot draft approvals and Inbox reply drafts share this shape.

### Long lists and long text

- Show the first few rows (5–6 in a panel, 8–10 on a page), then a centered "Show more" /
  "Show less" text button (`text-xs text-muted-foreground hover:text-foreground`). Always this
  wording, on both clients.
- Lists such as Done and history group by time first: Today, This week, Older, each with its own
  Show more. A type filter may sit above. Profile's Library shows the newest files first.
- Long text clamps at `max-h-44` with `mask-b-from-50%`; "Show more" appears only when something
  was cut.

### Empty states

- **Blocks the user sets up** (connectors, routines, library, profile): keep the title and the
  card, with one secondary line that points to chat ("Ask in chat to set a routine") and the add
  action as the title's icon.
- **Blocks the system fills** (done, memory, history, failures, threads): when empty, render
  nothing, title included. Never leave a "No items" line.
- **A page's main block** (Work's Active): when it is empty and the archive below starts folded,
  keep its title and one soft-surface card with a short secondary line ("Nothing active.") so the
  page keeps an anchor instead of looking blank.
- **Whole-page empty**: upstream `Empty` on web; on mobile a fork empty view on `bg-grouped-card`,
  not the bordered `EmptyState` card.

### Type and shape

- Content uses `text-sm` and `text-xs`; `text-2xs` only for small labels; no arbitrary sizes.
  Weights are normal and medium; semibold is for titles.
- Radii: rows `rounded-md`, rows inside cards `rounded-lg`, cards `rounded-xl`, pills
  `rounded-full`. Mobile cards use `MOBILE_SHAPE.group`.

### Prefer chat to chrome

Before adding a screen, setting, or list, ask whether the user could just say it to the bot. A
bot's memory, routines, and preferences are best changed in conversation; the Workspace shows
what exists and how it stands, and stays quiet when there is nothing to show.

### Not adopted

Heavy backdrop blur (GPU cost), inverted primary buttons on web (would restyle `Button`),
hairline 0.5px borders and negative letter-spacing (need arbitrary values and fight the upstream
type ramp), and per-bot accent colors (more color noise; avatars only, if ever).

## Desktop and mobile

One set of concepts, words, and layers; each client keeps its own interaction habits.

| Concern          | Desktop / web                       | Mobile                                       |
| ---------------- | ----------------------------------- | -------------------------------------------- |
| Soft surface     | `rounded-xl bg-foreground/5`        | `ListSection` / `bg-grouped-card`            |
| Section title    | `text-xs` muted                     | `footnote` muted; iOS `px-2`, Android `px-4` |
| Row              | `py-1` compact, `py-1.5` in cards   | `ListRowLayout` (`min-h-14`)                 |
| Secondary action | appears on hover                    | always visible, or in the row's detail       |
| Folding title    | count turns into a chevron on hover | count always shown; tap the row              |
| Icons            | `lucide-react`                      | `AppSymbol`, same concept as on web          |

Design a feature for both clients at once: list its blocks, mark each as user-configured or
system-filled, pick its surface, then build each client.

## Patterns

```tsx
// Soft surface; rows inside are set apart by space.
const SURFACE = "flex flex-col gap-2 rounded-xl bg-foreground/5 px-3.5 py-3";
// A card of clickable rows: a thin inset keeps each row's hover inside it.
const CARD = "flex flex-col rounded-xl bg-foreground/5 p-1";
const CARD_ROW = "flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 hover:bg-foreground/5";
// A compact row on the canvas; the negative margin lets hover reach past aligned text.
const LIST_ROW =
  "-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-xs transition-colors duration-120 hover:bg-foreground/5";
const PILL =
  "cursor-pointer rounded-full bg-foreground/8 px-2 py-0.5 text-xs text-foreground outline-none hover:bg-foreground/12 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:text-muted-foreground";
const INLINE_ACTION = "cursor-pointer text-muted-foreground hover:text-foreground";
const SHOW_MORE = "cursor-pointer self-center text-xs text-muted-foreground hover:text-foreground";
```

Folding section title, with the count and chevron sharing one cell:

```tsx
<button
  type="button"
  aria-expanded={!collapsed}
  onClick={toggle}
  className="group/fold -mx-1.5 flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left text-xs font-medium text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
>
  <span className="min-w-0 flex-1 truncate">{title}</span>
  <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end">
    <span className="col-start-1 row-start-1 font-normal tabular-nums group-hover/fold:invisible group-focus-visible/fold:invisible pointer-coarse:invisible">
      {count}
    </span>
    <ChevronDownIcon
      aria-hidden
      className={cn(
        "invisible col-start-1 row-start-1 size-3.5 group-hover/fold:visible group-focus-visible/fold:visible pointer-coarse:visible",
        collapsed && "-rotate-90",
      )}
    />
  </span>
</button>
```

A row's time that gives way to its one action:

```tsx
<span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end text-xs">
  <span className="col-start-1 row-start-1 text-muted-foreground/70 tabular-nums group-hover/row:invisible group-focus-within/row:invisible pointer-coarse:invisible">
    {time}
  </span>
  <button
    type="button"
    className={cn(
      PILL,
      "col-start-1 row-start-1 -my-0.5 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
    )}
  >
    Reopen
  </button>
</span>
```

## Before building a fork screen

1. Who draws the frame? Upstream frame: use its components. Fork canvas: use this page.
2. List the screen's blocks and mark each user-configured or system-filled.
3. Pick a surface per block, then titles, rows, status, and empty states from the rules above.
4. Check light and dark on desktop and mobile with screenshots before calling it done.

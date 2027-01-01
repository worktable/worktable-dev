# Design system

**Theme:** Neutral Drafting Room — Cobalt × Bronze
Neutral structure, paper for content, real tools for primary action.
This file records the durable usage rules. Exact values and generated adapters
come from the canonical theme configuration below.
The phone app follows them natively, as [`apps/mobile/DESIGN.md`](apps/mobile/DESIGN.md) says.

## Theme source

[`packages/ui/src/theme/theme-config.ts`](packages/ui/src/theme/theme-config.ts) is the only human-edited source for structural colors, accents, statuses, charts, backdrop geometry, control finishes, overlay elevation, browser shell colors, and the BlockNote, Mermaid, and drawing adapter palettes. Read that file for exact values; do not copy its values into documentation or product CSS.

Run `bun run generate:theme` after changing the configuration. It generates these tracked files; review and commit the output:

- `packages/ui/src/styles/theme.generated.css`, the pure semantic CSS variable contract.
- `apps/web/src/styles/blocknote-theme.generated.css`, BlockNote-compatible hardcoded colors.
- `packages/ui/src/theme/mermaid-theme.generated.ts`, Mermaid-compatible constants, consumed by `packages/ui/src/theme/mermaid-config.ts`.
- `packages/types/src/drawing-theme.generated.ts`, shared Quickdraw canvas and ink palettes for the editor and agent previews.
- `packages/ui/src/lib/html-doc-theme.generated.ts`, the roles Worktable serves to every HTML Doc, by mode.

The browser shell color, the drawing and Mermaid canvases, drawing handles, and the BlockNote menu, hover, selection, and text colors derive from the semantic surface and text roles through `oklchToHex`; do not hand-type hex values for these. Content palettes stay explicit in the configuration: drawing inks, Mermaid node fills, and Mermaid line and text colors.

`bun run check:theme` rejects drift. Product CSS consumes `@worktable/ui/theme.css`; React continues using standard Tailwind semantic utilities.

Additional deployment-specific outputs are declared in
`scripts/generation-targets.json` for the checkout that owns them.

### Static brand assets

The theme-independent Worktable logo palette lives under `themeConfig.brand` in
`packages/ui/src/theme/theme-config.ts`. It is derived from the light primary
and button-face cobalt recipe, but exported brand artwork does not change with
the application theme.

`scripts/generate-brand-assets.ts` owns the filled app-icon lockup and all blue
brand variants. The lockup preserves the uploaded optical geometry, including
the larger mark and its downward offset. Files marked as generated under
`assets/brand`, app `public` directories, and `apps/desktop/ui` must not be
edited directly. Run `bun run generate:brand` after changing the static brand
palette or geometry; `bun run check:brand` verifies committed SVG and raster
outputs without rewriting them.

### Semantic color roles

| Role                     | Tailwind/CSS contract                             | Usage                                                               |
| ------------------------ | ------------------------------------------------- | ------------------------------------------------------------------- |
| Canvas                   | `bg-background`, `--background`                   | Application and page background                                     |
| Conversation             | `data-surface="conversation"`                     | An open thread's pane; a step brighter than the canvas in light mode, black with restated fills in dark mode |
| HTML Doc pane            | `data-surface="html-doc"`                         | An HTML Doc's pane; black in dark mode, as the page inside it is; unchanged in light mode |
| Desktop sidebar          | `.desktop-sidebar-surface`, `--sidebar-desktop`   | Recessed side-by-side navigation glass                              |
| Sidebar space text       | `text-sidebar-space-foreground`                   | Medium-emphasis workspace and space labels                          |
| Sidebar item text        | `text-sidebar-item-foreground`                    | Resting file, folder, record, widget, and navigation labels         |
| Reading foreground       | `text-reading-foreground`, `--reading-foreground` | Long-form editor, Markdown, and documentation prose                 |
| Panel / raised / overlay | `bg-card`, `bg-popover`                           | Content panels and opaque portaled surfaces                         |
| Card                     | `.card-surface`, `--card-border`                  | Cards and grouped lists on the canvas; see Cards below              |
| Hover fill               | `bg-surface-hover`, `--surface-hover`             | Translucent hover and pressed state for rows and items on any surface |
| Inset fill               | `bg-surface-inset`, `--surface-inset`             | Translucent static inset: zebra rows, table headers, footers, wells |
| Decorative neutral       | `bg-surface-tint`                                 | Quiet non-status badges, chips, icon wells, and decorative emphasis |
| Selected neutral         | `bg-surface-selected`                             | Current rows, tabs, and selected controls                           |
| Field                    | `.well`, `--well-bg`                              | Inputs and control tracks; always flat                              |
| Interactive field hover  | `.well-interactive`, `--well-hover-bg`            | Quiet fill and border response for editable/clickable field wells   |
| Active control           | `bg-control-active`, `--control-active`           | Flat enabled-state fill for switches and binary controls            |
| Resize handle            | `bg-resize-handle`, `--resize-handle`             | Calm graphite highlight for draggable pane and column separators    |
| Primary                  | `bg-primary`, `text-primary-text`, `ring-primary` | Cobalt actions, links, icons, and focus                             |
| Bronze                   | `bg-accent-bronze`, `.bronze-knob`                | Material details such as presence and annotation dots               |
| Technical notation       | `.inline-code-accent`, `--code-accent-*`          | Primary cobalt for code, commands, and compact hints                |
| Illustration accent      | `*-illustration-accent/<opacity>`                 | Cobalt markers and surfaces inside noninteractive product mockups   |
| Status                   | `success`, `warning`, `info`, `destructive`       | Genuine state and feedback only                                     |
| Recognition              | `--recognition-<color>`, `-ink`, `-soft`          | Tells Worktables, Spaces and people apart on tiles, chips, avatars  |

`--accent-bronze-soft` is a deprecated compatibility alias for `--surface-tint`. Do not introduce new internal use.

### Color Rules

- **Cobalt = action and focus.** Primary buttons remain tactile. Links, active text, icons, check marks, borders, and focus rings may use cobalt. Selected-surface fills stay neutral. Noninteractive product illustrations use the explicit illustration accent with an opacity modifier, never the primary role.
- **Bronze = material.** Keep it for details such as presence and annotation dots. Never use it as a general decorative surface tint or primary action. Switch thumbs are flat cobalt controls.
- **Technical notation = primary cobalt.** It shares the primary palette through its generated `--code-accent-*` finish. Use it for inline code, commands, environment variables, compact key hints, and docs tips; it does not imply clickability.
- **Destructive stays red (hue ~22–28).** The primary no longer competes with it — keep it that way.
- **Recognition = which one.** Eight muted hues around the color wheel and a quiet slate (`RECOGNITION_COLORS` in `@worktable/types`) identify a Worktable, a Space or a person wherever it appears: a solid tile or avatar carrying white initials, or an icon in `-ink` on its `-soft` fill, which stands a clear step from the sidebar and page in both modes so the chip reads as a shape. Sidebar Space rows draw the icon alone in `-glyph`, with no fill, so a long list of Spaces stays quiet beside its names. They never mark actions, state or text, and the set leaves out red and cobalt so neither is mistaken for them. A new Space gets the hue used least and farthest from the others (`spreadRecognitionColor`), saved so it never changes; Spaces from before saved colors get theirs once at startup. More hues would not help: at a lightness that keeps white initials readable, about eight muted hues stay clearly apart once red and cobalt are left out. A Worktable without a chosen color takes a stable default from its id. Personal groups have no color, since a color only one person sees cannot identify anything.
- **Surfaces are opaque; fills are translucent.** Canvas, card, and popover are opaque steps. Hover and inset fills are translucent so one role reads the same on any surface. Do not put opacity modifiers on surface roles (`bg-muted/30`, `bg-card/60`) or add `dark:` surface overrides in components; add or retune a role in the theme instead.
- **Sidebar text uses semantic hierarchy.** Space labels use `text-sidebar-space-foreground`; resting file, folder, record, widget, and navigation labels use `text-sidebar-item-foreground`. Hover and selected states may rise to the full sidebar foreground or primary text roles. `sidebar-primary` is the primary text color, so the selected row reads in the lighter cobalt in dark mode.

## Control finishes

Primary keys remain physical objects. Secondary actions and fields are flat neutral surfaces. Utilities live outside `@layer`. The button and field finishes (`.btn-key`, `.btn-key-outline`, `.well`, `.well-interactive`) are in `packages/ui/src/styles/control-finishes.css`, which `globals.css` imports; the rest are in `globals.css`. Desktop's trusted shell is a small React app that imports `globals.css` and the shared components, so it paints the same controls:

| Class                 | What it does                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `.btn-key`            | Primary button finish: shallow rimmed face, layered 2px under-edge and shadow; rises on hover and collapses on `:active` |
| `.btn-key-outline`    | Flat neutral fill, subtle border, no gradient, shadow, or press translation                                              |
| `.well`               | Flat translucent field fill and subtle border, with no inset shadow                                                      |
| `.well-interactive`   | Hoverable field finish using canonical fill and border tokens without changing field depth                               |
| `.card-surface`       | Card fill with the quiet `--card-border` perimeter; no shadow                                                            |
| `.card-surface-interactive` | Clickable card: raises only the perimeter to `--input-hover` on hover                                              |
| `.bronze-knob`        | Radial-lit bronze circle for material details such as agent and annotation dots                                          |
| `.inline-code-accent` | Primary cobalt ink over a quiet borderless surface for compact technical notation                                        |
| `.overlay-floating`   | Opaque dropdown, popover, context-menu, and floating-toolbar surface with the shared quiet perimeter and low elevation   |
| `.overlay-dialog`     | Dialog elevation and visible modal perimeter; the component supplies its own border geometry                             |
| `.overlay-drawer`     | Full dialog-equivalent perimeter plus direction-aware elevation that casts back into the visible viewport                |
| `.navigation-drawer`  | Opaque mobile-navigation shell surface with its canonical edge border and elevation                                      |

Rules:

1. Only primary buttons use the top-lit key edge, hover lift, and 3px hover-to-press travel.
2. Outline buttons, secondary actions, fields, textareas, selects, checkboxes, and switch tracks stay flat.
3. Editable and clickable field wells use `.well-interactive`; hover changes fill and border through `--well-hover-bg` and `--input-hover`, while cobalt focus takes precedence and disabled, invalid, and read-only fields do not advertise editability. `--field-focus-shadow` provides the mode-aware focus halo for non-Tailwind adapters such as docs search.
4. **Primary shadows are tinted ink, never pure black in light mode** — use `--key-shadow` and do not hand-roll structural shadows.
5. Button sizes: default 40px (`h-10`), sm 36px, xs 32px (dense chrome only — audit before reaching for it), lg 44px. Inputs are `h-10`. Base radius `0.75rem`.

### Cards

Cards are quiet paper on the canvas: one fill step and a perimeter quieter than dividers, with no shadow. Use `Card` from `@worktable/ui/components/card` for titled content blocks, and the `card-surface` utility for grouped lists, settings sections, pinned items, and table containers that need their own layout. Add `card-surface-interactive` when the whole card is a link or button. Radius, padding, and layout stay with the call site. Elevation belongs to overlays; a card that needs a shadow is an overlay and uses `.overlay-floating`.

### Action hierarchy

Give each state at most one primary action. Use the primary key treatment for
the path most users should take next. Use a flat outline treatment for a
legitimate alternative, and present lower-priority utilities such as export,
advanced options, or support as links or menus.

Do not render three adjacent actions with equal visual weight. Copy length,
button treatment, grouping, and page alignment must express the intended path.

### Overlay elevation

Portaled surfaces use semantic elevation recipes from the canonical theme: `--overlay-floating-shadow` for menus and popovers, `--overlay-dialog-shadow` for centered dialogs, and directional `--overlay-drawer-*-shadow` values for edge-pinned drawers. They use the same `--overlay-border`, which is deliberately quieter than the general content border. Dialogs and drawers both draw the complete rounded perimeter; edge placement hides the off-viewport portion of a drawer naturally while preserving continuous corner treatment. They additionally use `.dialog-backdrop` and the mode-aware `--dialog-background-clip`: light mode uses a quieter backdrop and composites the perimeter over the dialog surface, while dark mode preserves padding-box compositing. This is an optical correction for the modal context, not a second border color. Product-specific surfaces and third-party adapters must consume `.overlay-floating`, `.overlay-dialog`, `.overlay-drawer`, `.dialog-backdrop`, or those variables instead of adding `shadow-md`, `shadow-lg`, foreground rings, or hand-authored structural shadows. Compact inverted tooltips remain borderless because they communicate transient labels rather than containing interactive surface content.

Application notifications use the shared `Toaster` and `toast` exports from `@worktable/ui/components/sonner`; product code must not import Sonner directly. The adapter preserves Sonner's behavior while applying the opaque popover surface, `.overlay-floating` elevation, semantic status icons, General Sans typography, and shared `xs` button treatment for toast actions. An answer that can still be undone says what it did and to what ("Added Ana to House Project"), at the top over the page header, where the next answer isn't written.

Keep the header on one row, at least 48px tall above the safe area. On touch screens allow 44px for frequent actions. A selection takes the one direct action slot on a phone, followed in priority by the primary and then secondary action. Keep displaced actions in the title menu. Put the full path there too.

Dock the browser sidebar only when the content beside it has room. Count the saved pane widths and allow 360px for a conversation beside its list. At smaller widths, show the list or the selected thread with a way back. Automatic collapse preserves saved widths. A navigation drawer contains focus until dismissal. Escape returns focus to its opener and navigation moves focus to the new page.

On narrow screens the header title opens the page menu, a `HeaderSheet` from `@worktable/ui/components/header-sheet`. It unrolls from beneath the header at full width with `.header-sheet` and `.header-sheet-backdrop`, then rolls back up faster than it opened. It holds the page's location and every page action except the main one, which stays in the header. Folders in it expand in place with the shared collapsible height transition. The whole stretch between the leading button and the header actions opens it. Its bottom handle closes it on tap, or follows a drag up and slides it back under the header, springing back when released early.

Use the navigation colors for the sidebar drawer, including when it renders in a dialog portal. It uses `--navigation-surface`, `--navigation-backdrop`, and `--navigation-drawer-shadow` through `.navigation-drawer` and `.navigation-backdrop`. The navigation surface is opaque so nested translucent sidebar roles resolve against the canonical canvas instead of recompositing the dimmed page. App and docs mobile navigation must share this contract.

### Typography

| Font           | Variable         | Usage         |
| -------------- | ---------------- | ------------- |
| General Sans   | `--font-sans`    | Interface text and headings, body text |
| Fraunces       | `--font-display` | Long-form reading headings |
| JetBrains Mono | `--font-mono`    | Code          |

Use the body weight and tracking defined in `packages/ui/src/styles/globals.css`.
Long-form prose uses `--reading-foreground`, which is deliberately softer than UI `--foreground`; headings, labels, links, statuses, and syntax colors keep their existing semantic roles.


Use General Sans for controls, screen headings, previews, greetings and prompts. Reserve Fraunces for reading headings in long-form content. Keep the same reading hierarchy in the editor, viewer, preview, print and public pages. Honor fonts chosen by an author.

### HTML Docs

Worktable serves every HTML Doc a theme generated from `themeConfig.htmlDoc` into `packages/ui/src/lib/html-doc-theme.generated.ts`, and `packages/server/src/html-doc-theme.ts` turns it into the page's first style. Dark mode sits on black with cards at the app's canvas, and light mode is the app's light theme with statuses dark enough to read as text.

Every role in that file is a contract with saved pages, so rename none of them: `--background`, `--foreground`, `--reading-foreground`, `--card`, `--card-foreground`, `--card-border`, `--popover`, `--popover-foreground`, `--primary`, `--primary-foreground`, `--primary-text`, `--secondary`, `--secondary-foreground`, `--muted`, `--muted-foreground`, `--accent`, `--accent-foreground`, `--border`, `--input`, `--input-hover`, `--ring`, `--surface-hover`, `--surface-inset`, `--surface-selected`, `--well-bg`, `--well-hover-bg`, `--destructive`, `--success`, `--warning`, `--info`, `--chart-1` to `--chart-5`, `--shadow`, `--radius`, `--font-sans`, `--font-display` and `--font-mono`. Pages written earlier use the `--ad-*` names, which carry the same values; a page that defines its own `--ad-*` values keeps them.

The theme and its base styles sit in the `worktable` cascade layer, so any rule a page writes for an element wins. Inherited text styles sit on `:root`, so a page's own `html` or `body` rules still reach its content; weight, tracking and smoothing match the app's body text, and the body font size and the page title's display font are set on their elements. The base's fills and lines for code, tables and controls mix from the text color, so they suit a page that paints its own palette in only one mode. The base paints the background on `body`, as nearly every page does: a light-only page that paints `html` and not `body` shows a black body in dark mode. Printing always uses the light values.

### Document content

Docs read the same in every format and every stage. `packages/ui/src/styles/document-content.css` owns the reading look: spacing, heading scale, lists and checklists, quotes, code, tables, captions, toggles, diagrams, and the text color palette. The Markdown viewer, the saved preview a rich text Doc shows while it opens, and public share pages use it directly; share pages embed it through the generated `document-content.generated.ts`. `apps/web/src/styles/blocknote.css` maps the same `--doc-*` values onto BlockNote's markup, and `apps/web/src/styles/document-controls.css` styles the controls the app adds once a Doc is interactive, so they load with the viewer and editor rather than with every page. Change a value in the shared file, not in one renderer. Markdown, the preview, and the editor hold text at the same line position, which no test checks: compare them in the running product.

Headings one to three use the display font; four to six read at body size and use the body font. Controls inside a Doc, such as code Wrap and Copy, table Expand, and diagram tools, are quiet icon buttons named by their tooltip, and appear without moving the text around them.

## Loading and transition states

Choose the smallest state treatment that preserves the user’s sense of place:

| Scope                 | Treatment                            | Use                                                                                                                     |
| --------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| App entry is blocked  | Full transition screen               | Startup, authentication, session restoration, workspace provisioning, or another prerequisite before the app can appear |
| A route is changing   | Top progress line                    | Navigation while the existing application shell remains valid                                                           |
| Content is resolving  | Skeleton shaped like the content     | Lists, documents, panels, and other data regions whose layout is already known                                          |
| One action is pending | Busy state on the initiating control | Saves, submissions, refreshes, and isolated operations                                                                  |

A full transition screen uses the filled Worktable icon, one semibold General Sans heading, one General Sans live-status line, and one indeterminate cobalt progress line over the faded drafting backdrop. Keep the heading stable. Change the status only when naming a genuinely distinct phase helps the user; do not restate the heading in a second line. Replace progress with recovery actions when the state needs intervention, and honor reduced-motion preferences.

This is a cross-runtime product contract, not a requirement for one shared component. Desktop’s trusted shell is the reference implementation (`apps/desktop/ui/src/screens/progress.tsx`), and the Gateway mirrors it in its self-contained HTML response. Add a shared React primitive only when a concrete React surface needs this full-screen lifecycle; ordinary web route, content, and action loading states continue to use their scoped treatments above.

## Glass System

Glass panes use `backdrop-filter` for frosted blur effects. Three tiers:

| Class          | Blur | Saturate | Usage                         |
| -------------- | ---- | -------- | ----------------------------- |
| `.glass`       | 28px | 1.3      | Sidebar, header               |
| `.glass-heavy` | 40px | 1.4      | Reserved heavy glass          |
| `.glass-light` | 16px | 1.15     | Reserved for lighter overlays |

**Rules:**

- Glass utilities live OUTSIDE `@layer utilities` in globals.css. Tailwind v4 strips unprefixed `backdrop-filter` from `@layer` blocks. Always keep them outside.
- Both `-webkit-backdrop-filter` and `backdrop-filter` must be declared (Chrome needs unprefixed).
- Use opaque backgrounds for portaled menus and popovers so their contrast does not depend on the content behind them.
- Mobile navigation drawers are opaque shell surfaces, not glass. Use `.navigation-drawer`; do not apply `.glass-heavy` to navigation.

### Surface opacity

Use the semantic surface recipes in the theme and shared styles. Do not copy
opacity values into components. Sidebar and header glass may reveal the canvas;
menus, dialogs, and mobile navigation need their prescribed opaque surfaces.

## Scroll Fade

Scroll-aware fade masks that dissolve content at container edges instead of hard clips.

### Vertical (`scroll-fade`)

```tsx
import { useScrollFade } from "@/hooks/use-scroll-fade"

function MyComponent() {
  const scrollRef = useScrollFade<HTMLDivElement>()
  return (
    <div ref={scrollRef} className="scroll-fade overflow-y-auto">
      ...
    </div>
  )
}
```

For `<ScrollArea>` components, use the drop-in replacement:

```tsx
import { ScrollFadeArea } from "@/components/scroll-fade-area"
;<ScrollFadeArea fadeSize={24} className="min-h-0 flex-1">
  ...
</ScrollFadeArea>
```

### Horizontal (`scroll-fade-x`)

```tsx
import { useScrollFadeX } from "@/hooks/use-scroll-fade-x"

function MyTable() {
  const scrollRef = useScrollFadeX<HTMLDivElement>()
  return (
    <div ref={scrollRef} className="scroll-fade-x overflow-x-auto">
      ...
    </div>
  )
}
```

### How It Works

- **CSS:** `mask-image` gradients controlled by data attributes. Default fade: 32px vertical, 24px horizontal.
- **Hooks:** Callback refs (work with conditional rendering). rAF-throttled scroll listeners + ResizeObserver on container and first child.
- **Scroll-aware:** Fade only appears at edges where there's more content. At top of page = no top fade. Scrolled to bottom = no bottom fade.
- **Custom size:** Override `--sf-size` via inline style or the `fadeSize` prop on `ScrollFadeArea`.

### Where It's Applied

| Container                             | Type        | Size |
| ------------------------------------- | ----------- | ---- |
| Main content area (`<main>`)          | Vertical    | 32px |
| Below a pinned Space tab row          | Top         | 20px |
| Sidebar (via `ScrollFadeArea`)        | Vertical    | 32px |
| Editor and primary artifact scrollers | Vertical    | 32px |
| Thread conversation                   | Vertical    | 32px |
| Doc sidebar (outline panel)           | Vertical    | 32px |
| Tables, code blocks, feature matrices | Horizontal  | 24px |
| Icon picker grids                     | Vertical    | 20px |

### Rules

- **Every scrollable container should have scroll-fade.** If it scrolls vertically, add `scroll-fade` + `useScrollFade`. If horizontally, add `scroll-fade-x` + `useScrollFadeX`.
- **Keep the title bar and tabs together.** Leave out full-width rules under both rows. Underline only the active tab. When content moves under a fixed header or pinned tabs, fade the content at that edge. Keep the labels, active indicator and actions fully visible. At the start of a list, show the first row at full contrast.
- **Keep the first line of a Doc readable.** In reading previews, Markdown, text files and the editor, use `scroll-fade-bottom worktable-reading-scroll` with `useScrollFade`. Once the reader scrolls away from the top, a 1px divider appears inside the reading pane. It stops before the side panels and disappears back at the top. Fade the bottom only while more content follows. Use the same treatment on phones, including embedded Docs.
- **Scroll fade CSS lives outside `@layer`** (same Tailwind v4 issue as glass).

## Tabs

Views of one thing, side by side: a Space's Latest, Files and Threads, a Doc's Comments and Visitors, and the sections of Settings on a phone. They all use `SwipeTabs` (`packages/ui/src/components/swipe-tabs.tsx`), so they look and move the same: a swipe changes the tab, the names and the line under them follow the finger, and a tap slides to the tab.

```tsx
<SwipeTabs
  label="Space"
  value={tab}
  onValueChange={setTab}
  tabs={[
    { value: "latest", label: "Latest", content: <Latest /> },
    { value: "files", label: "Files", content: <Files /> },
  ]}
/>
```

| Where the tabs are             | Use                                                                       |
| ------------------------------ | ------------------------------------------------------------------------- |
| A page that scrolls as a whole | As above. The names stay at the top, and each tab keeps its place         |
| A panel, sheet or dialog       | `panes`, in a parent of a set height. Each tab brings its own scroll area |

Rules:

- **If it looks like tabs, it swipes.** Do not build a tab row from buttons, or use the plain `Tabs` for a view people reach on a phone. `Tabs` with its pill is for a small choice inside a page or form.
- **A filter is not a tab.** All or Saved in Version History narrows one list, so it stays a pair of toggle buttons with `aria-pressed`.
- **Tabs are for few enough names to remember.** Settings, with a dozen, is the exception: its names scroll sideways. On a wider screen a long set becomes a list at the side.
- A tab's content mounts when it first comes into view, and stays. Work with a cost beyond reading (a check with another server) waits until the tab is the one shown.
- A sheet keeps one height for all its tabs, so the names stay put.
- Buttons for the tab shown go beside the names, in `actions`.
- A scroll area inside a tab holds its scrolling with `overscroll-y-contain`, never `overscroll-contain`, which also stops the swipe.
- When one item takes over a tab, such as a comment opened in full, set `locked`: the names hide and the swipe stops until the person goes back.
- Do not put a `:has()` rule on anything around the tabs. It makes the browser restyle the whole panel on every frame of a swipe.

## Touch and motion

| Piece                                   | Use                                                                                           |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| `press-row`                             | A row people tap: it tints under the finger                                                   |
| `press-tile`                            | A card or tile people tap: it gives a little                                                  |
| `FadeRow` (`components/fade-row`)       | Cards or chips in one sideways row: the edges fade, and a mouse gets arrows                   |
| `EmptyPlace` (`components/empty-place`) | A page or tab with nothing in it: an icon, what is missing, and the next step if there is one |
| `leave()` (`lib/motion`)                | An item leaving a list: the gap closes before the list changes                                |
| `showTopOf()` (`lib/motion`)            | After folding a long list: brings its top back into view                                      |

Rules:

- Everything people tap answers the press at once. Do not leave the browser's grey flash or a hover style as the only answer.
- A sideways row never shows a scroll bar. Its fading edge says there is more.
- Every movement respects reduced motion. In script, ask `reducedMotion()` from `lib/motion`.

## Context Panels

Record details, annotations, and version history use the shared `DesktopContextPanel` shell at `xl` and wider. The shell is inset 12px on every side and uses the card surface with `.overlay-floating` for its quiet perimeter and floating shadow, with full rounding. It consumes layout width rather than covering the artifact.

Rules:

- Persistent navigation panes such as the Threads list remain docked with a quiet divider. They are part of the page structure, not floating contextual inspectors.
- Only one contextual panel is open at a time. Opening annotations closes history and compare; opening history closes annotations.
- Panel content and controls may differ, but surface geometry and elevation do not. Record details keep their wider resizable content width; annotations and history use the compact contextual width.
- The panel shell owns elevation. Repeated annotation and version-history entries are flat rows with quiet separators and selected-state emphasis, not independently raised cards. Semantic record-property groups may retain quiet bordered sections without adding another shadow.
- Version compare is the exception to the single-artifact layout. Its history controls collapse into a narrow floating rail with the same perimeter and inset.
- Below `xl`, contextual content uses a bottom drawer. The drawer owns its border, rounding, shadow, backdrop, and safe-area behavior; do not nest the desktop panel surface inside it.
- Panel headers remain fixed while their bodies scroll. Nested scroll bodies retain edge-aware fades.

## Pane Resize

Drag-resizable panes use the shared primitive: `useResizable` (`packages/ui/src/hooks/use-resizable.ts`) + `ResizeHandle` (`packages/ui/src/components/resize-handle.tsx`). The hook owns pointer-capture drag, px clamping, localStorage persistence, double-click reset, arrow/Home/End keyboard resize, and separator ARIA; the handle renders an invisible 8px grab strip with a 2px neutral graphite bar on hover/focus/drag. Table column resizing keeps its table-owned drag behavior but uses `ResizeHandle` for the same visible affordance.

```tsx
const resize = useResizable({
  edge: "right", // the pane edge the handle sits on
  defaultSize: 288,
  minSize: 220,
  maxSize: 480,
  storageKey: "worktable-sidebar-width",
})

;<aside
  className={`relative ... ${resize.isResizing ? "" : "transition-[width] ..."}`}
  style={{ width: open ? resize.size : 0 }}
>
  ...
  <ResizeHandle
    {...resize.handleProps}
    aria-label="Resize sidebar"
    className="right-0"
  />
</aside>
```

Rules:

- **Suspend width transitions while `isResizing`** or the pane lags the cursor; keep them for open/close toggles.
- **Never bypass the body `data-resizing` mechanism.** It disables pointer events on iframes mid-drag (globals.css); without it a widget iframe under the cursor swallows the pointer stream and freezes the drag.
- The app sidebar, Threads navigation pane, and record-detail panel use it today. Any contextual panel that becomes resizable must adopt the same primitive rather than hand-rolling drag logic.

## Sidebar Patterns

### Hover-to-reveal actions

Action buttons (3-dot menus, plus buttons) on sidebar items show only on hover:

```tsx
<div className="group/space relative flex items-center ...">
  <span className="flex-1 ...">Item name</span>
  <div className="opacity-0 transition-opacity group-hover/space:opacity-100 has-[[data-popup-open]]:opacity-100">
    <DropdownMenuTrigger ... />
  </div>
</div>
```

- Use named groups (`group/space`, `group/doc`, `group/folder`) to avoid conflicts.
- `has-[[data-popup-open]]:opacity-100` keeps the trigger visible while its dropdown is open.
- Trigger buttons: `h-6 w-6`, `rounded-md`, `hover:bg-sidebar-accent hover:text-sidebar-foreground`.
- Touch screens have no hover, so actions always show there. A row then keeps only its menu: the + choices move to a New submenu at the top of it (`RowNewActions`, `NewSubmenu`), and a group heading's New Space is already in its menu.
- Menus open from a vertical three-dot icon (`MoreVertical`) everywhere: sidebar rows and headings, records, and the page header.

### Collapsible sections

Sidebar sections auto-expand when you navigate into them, but can be manually collapsed even while viewing content inside:

```tsx
const userCollapsedRef = useRef(false)

useEffect(() => {
  if (isInSpace && !expanded && !userCollapsedRef.current) setExpanded(true)
  if (!isInSpace) userCollapsedRef.current = false
}, [isInSpace, expanded])

const handleToggle = (open: boolean) => {
  if (!open && isInSpace) userCollapsedRef.current = true
  setExpanded(open)
}
```

### Alignment

All action buttons (plus icons, dropdown triggers) use consistent right padding: `pr-1` on their wrappers. Section headers ("Spaces", "Documents") also use `pr-1` to align their plus buttons with the row-level triggers.

## Background backdrop

Both modes use the shared unlayered recipe in `packages/ui/src/styles/backdrop.css`: a very low-opacity 24px orthogonal neutral grid in independently masked bottom-left and bottom-right patches, with a quiet neutral wash beneath each patch. Multi-stop masks fade gradually through the full patch so no hard transition is visible. The top and central reading area remain clear. Geometry and mode colors come from `theme-config.ts`, and print removes the backdrop explicitly.

Sidebar rows share `--sidebar-item-radius`; `--sidebar-hover` is deliberately quieter than the selected `--sidebar-accent`. App and docs navigation must use those roles rather than general surface fills.

## Anti-Patterns

- **Don't put `backdrop-filter` in `@layer utilities`.** Tailwind v4 strips the unprefixed version.
- **Use opaque overlay surfaces.** Menus and popovers must keep predictable contrast over any content.
- **Don't hand-roll cards or fills.** Use `card-surface` rather than `border border-border bg-card`, and `bg-surface-hover` or `bg-surface-inset` rather than `bg-muted/NN`.
- **Don't combine a hard edge and a scroll fade at the same boundary.** Choose the treatment that matches the surrounding surface.
- **Don't use `useRef` for scroll fade on conditionally rendered elements.** Use `useScrollFade` (callback ref) or `ScrollFadeArea`.
- **Don't forget `has-[[data-popup-open]]`** on hover-to-reveal triggers. Without it, the trigger disappears when the dropdown opens.

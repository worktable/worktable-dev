# Mobile design system

The app is Worktable on a phone, not a second product. `DESIGN_SYSTEM.md` at the
root of the repository decides color, type, copy and tone. This says how those
become native, and which component to reach for.

Colors come from `packages/ui/src/theme/theme-config.ts` through `theme.ts`.
Never write a color, a font size or a radius in a screen. If `layout.ts` doesn't
have what you need, the screen is usually showing something that has a style
already.

## Navigation

Home, Inbox, Threads and Spaces each have a stack in the system tab bar.
Switching tabs keeps the path and draft. Tapping the selected tab again returns
to its root, or scrolls the visible root list to the top. Use `useScrollTop`
for each root list, including both Inbox views. Search, new threads, capture
and full-screen tasks can cover the bar. Disconnected Private Notes stands alone.

The outer frame protects the top and sides. The bottom bar and the screen's
safe area handle the lower edge. Leave space at the end of lists for Android's
floating Create button. On iPhone, Create goes in the top toolbar. On Threads
it opens a new thread directly.

Use one compact `Top` title for every screen. A chevron means the title opens
a menu with the full name, location and actions. Plain titles stay still.
Reserve one trailing action. A selection takes precedence over the page's main
action. Keep the other commands in the menu. Put storage, delivery and offline
status beside the work they affect.

Keep the title and tabs on one continuous surface. Only the active tab gets
an underline. Use `PageScroll` for a page or `renderPageScroll` on a list so
rows fade as they pass under the header. Keep the first row at full contrast
at the top. Fade the bottom only while more rows follow. Leave the tab
labels and actions outside the fade.

## Type

General Sans is the interface family. System controls follow the platform.
Embedded Docs keep the web reading styles. The reading pane draws a thin
divider below the bar once the reader scrolls. Keep the first line at full
contrast and fade only the bottom when more text follows.

| Style     | Size    | For                                     |
| --------- | ------- | --------------------------------------- |
| `display` | 26 / 33 | The greeting, and sign-in               |
| `place`   | 21 / 28 | Standalone titles and previews          |
| `heading` | 17 / 24 | Navigation titles and section headings  |
| `title`   | 16 / 22 | The name of a thing, a sheet or a Space |
| `label`   | 16 / 22 | A row's first line, a choice, a field   |
| `body`    | 15 / 22 | Words to read                           |
| `detail`  | 14 / 20 | What stands under a row's first line    |
| `small`   | 12 / 16 | Times and counts                        |

Only the content of messages has sizes of its own, to match the web app's.

Text follows the phone's text size, up to more than three times its own. Try a
screen at the largest one. A word never breaks in the middle, and nothing leaves
its card or the screen:

- Things people read keep growing: messages, names, previews, what someone types.
  `useFit` holds words back only where their longest one would no longer fit.
- Labels in a fixed place stop early, with `maxFontSizeMultiplier`: badges and
  the one-line navigation title.
- When `useLarge` says so, what stood beside a name goes under it. The name wins
  over its time and count, and `Under` draws those two.
- A field is a `TextField`, which redraws a draft when the size changes.
- A box with a limited height grows with the text too, and keeps its button in
  reach.

## Space on the page

The margin is 16. In a row, text starts at 64 after a picture (36 wide) and at
50 after an icon (22 wide), and so does the line under it. A list puts lines
between its rows with `FaceDivider` or `IconDivider`; a row never draws its own.

Radii go up with size: 6 for a well, 10 for a tile, 12 for a control, 16 for a
card, 24 for a sheet.

## Components

| Need                                    | Use                                 |
| --------------------------------------- | ----------------------------------- |
| A row in a list                         | `RowLink`                           |
| A row with its own shape                | `PressRow` with `layout.item`       |
| A card or tile                          | `PressTile`                         |
| Someone's face, or several              | `Face`, `Faces`, `Avatar`           |
| Who did it, to what, and when           | `Latest`, `Byline`, `WorkRow`       |
| Two weeks at a glance                   | `Tracker`                           |
| Views of one thing                      | `SwipeTabs`                         |
| Things to go through one by one         | `Swipe`                             |
| Files that came together, opened        | `FilePreviews`                      |
| Narrowing a list                        | `Filters` with `Filter`, `Find`     |
| The rest of a list                      | `More` in place, `Onward` to a page |
| Things to do with what was held         | `ActionSheet`, or `Actions`         |
| Picking one of several                  | `Sheet` with `Option`               |
| Picking a Space, a group, an icon       | `SpaceChoices`, `Groups`, `Icons`   |
| Naming or renaming                      | `NameForm`                          |
| Saying that something was done          | `notice`, with its undo             |
| A day or a time                         | `dates.ts`                          |
| An agent's question, wherever it shows  | `QuestionCard`, `AnswerBox`         |
| Loading, nothing there, something wrong | `Busy`, `Empty`, `Failure`          |

**Buttons.** `primary` is the web app's cobalt key, and there is at most one in
view. `outline` is another way on. `compact` is an icon in a bar. Anything else
is a link among words.

**Icons.** `docIcon` gives a Doc the icon it has in the web app's sidebar. A Doc
has the same icon wherever it is listed. No row has a chevron to say that it can
be tapped.

**Menus.** A thing has one menu, wherever it is listed: `DocSheet`, `SpaceSheet`,
`GroupSheet`, `ThreadSheet`, `MessageSheet`. Its actions are a list of `Act`, made
with `acts` so that one that doesn't apply is left out. What can be made is in
`CreateSheet`, and what is about the person or this phone is in `AccountSheet`.

**Color.** Cobalt means something to do, something chosen or something new. A
Space's own color stays on its icon and the wells around its Docs, never on
text. Folders are a light cobalt.

## Touch

Everything answers a finger at once. A row tints; a card gives a little; a
button moves. Aim for at least 44pt on iOS and 48dp on Android.

Holding a row opens its menu. Keep its actions available from the open item too.

Holding words selects them, in a message as anywhere else on the phone. What can
be done with them floats beside them, with Comment first. Holding the rest of a
message, such as its name, opens what can be done with the message. `SelectWords`
does this on both phones.

`SwipeTabs` are views of one thing, and they swipe. A filter isn't a tab, and
the four places at the bottom don't swipe either. Use `Sideways`, or `Shelf` for
cards, for anything that scrolls sideways: a plain ScrollView grows to fill the
page, and inside a tab it can lose its swipe to the tabs.

`Swipe` goes through things one at a time, such as what waits in the Inbox: the
next one follows the finger. It only moves on. Answering is always a tap, so a
slip never answers.

What an opened file is part of can be finished under it: put that in
`ViewerFoot`.

An action that needs an answer first leads on inside its sheet, with a way back.
Return the same `<Sheet>` for each step and change its title and what is in it;
another component's sheet would close and open again. What was typed stays while
someone looks at another step.

A sheet closes by pulling it down, tapping outside it or going back. The page
behind it darkens where it is. Only the sheet moves.

## Keyboard

A page with a box to write in under something that scrolls puts both in a
`KeyboardRoom`. They move up with the keyboard as one, and nothing is laid out
again. On Android, touching or scrolling what is behind the box leaves the
keyboard open. Any other page gets shorter by it.

## Motion

`motion.tsx` has the one curve and the one length, 180 ms. A sheet has further to
go and takes 240. What appears or goes in a list opens and folds with
`Presence`, so nothing around it jumps. Someone who asked their phone for less
motion gets none of it.

Haptics are for Done, a reaction and a long press on a message. Nothing else
buzzes.

## Changing things

`useWrite` makes a change: it shows at once, is taken back if the server says no,
and then the lists that hold it are read again. `docs.ts`, `space-changes.ts`,
`thread-changes.ts` and `arrange.ts` have every change there is, in words from
one place. A screen calls those and never the server.

A change that only takes something away can be undone from its notice. One that
can't be undone asks first, in the same sheet.

## Loading and trouble

A screen shows what this phone saw last, then reads again without a spinner.
Only a first visit shows `Busy`, in the shape of what is coming. A spinner is
for something someone just asked for.

`live.tsx` listens for what others change. A screen that shows a list of work is
kept up to date there, not with a timer. `Refresh` is for someone who pulls down
to be sure. `Safe` keeps one part that breaks from taking the screen with it.

Being offline is said once, above the list or in the thread. It never blocks
what is already here.

## Sharing with the web app

What a list holds, its order and its names come from `apps/web/src/lib`, such as
`latest-docs.ts`, `space-files.ts` and `archiving.ts`. Change the rule there and
both follow. A rule both need goes in a file of its own that imports nothing but
other rules, as `recent-list.ts` and `activity-sentence.ts` do. Only drawing it belongs here.

## The phone's own parts

What Android does better than JavaScript can is in `modules/worktable-device`,
each a small view or function: `SelectWords` for words in a message,
`KeyboardRoom` for the box above the keyboard, `PasteArea` for pictures pasted
into it, `TextMarks` for the fill behind names and code, `SidewaysArea` for
swipes inside tabs. Where a phone has none of its own, the plain view takes its
place.

Web pages open in `WorktableView`, which gives them the app's bar, menu and Back.
A page says what it is called and what can be done with it, and the app draws
that. `embedded/` in the web app is the other half.

One outline stands in for a page until its words are drawn in their own font, and
nothing is swapped after that. `WebFrame.ts` decides when. The bar starts with the
name the app knows, and a page leaves its name out until it knows it.

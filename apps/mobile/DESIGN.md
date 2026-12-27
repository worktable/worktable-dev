# Mobile design system

The app is Worktable on a phone, not a second product. `DESIGN_SYSTEM.md` at the
root of the repository decides color, type, copy and tone. This says how those
become native, and which component to reach for.

Colors come from `packages/ui/src/theme/theme-config.ts` through `theme.ts`.
Never write a color, a font size or a radius in a screen. If `layout.ts` doesn't
have what you need, the screen is usually showing something that has a style
already.

## Places and things

A **place** is somewhere work lives: a tab, a Space, a folder, Private Notes.
Its name is in the display type (`<Top place>`). A **thing** is one piece of
work: a thread, a Doc, a file. Its name is in the text type.

A name that opens a menu has a small chevron beside it (`<Top menu>`). A name
without one does nothing.

## Type

| Style     | Size    | For                                     |
| --------- | ------- | --------------------------------------- |
| `display` | 26 / 33 | The greeting, and sign-in               |
| `place`   | 21 / 28 | The name of a place, in its bar         |
| `heading` | 17 / 24 | A part of a page                        |
| `title`   | 16 / 22 | The name of a thing, a sheet or a Space |
| `label`   | 16 / 22 | A row's first line, a choice, a field   |
| `body`    | 15 / 22 | Words to read                           |
| `detail`  | 14 / 20 | What stands under a row's first line    |
| `small`   | 12 / 16 | Times and counts                        |

Only the content of messages has sizes of its own, to match the web app's.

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
| Narrowing a list                        | `Chip`, `Find`                      |
| The rest of a list                      | `More` in place, `Onward` to a page |
| Things to do with what was held         | `Sheet` with `Choice`               |
| Picking one of several                  | `Sheet` with `Option`               |
| An agent's question, wherever it shows  | `QuestionCard`, `AnswerBox`         |
| Loading, nothing there, something wrong | `Busy`, `Empty`, `Failure`          |

**Buttons.** `primary` is the web app's cobalt key, and there is at most one in
view. `outline` is another way on. `compact` is an icon in a bar. Anything else
is a link among words.

**Icons.** `docIcon` gives a Doc the icon it has in the web app's sidebar. A Doc
has the same icon wherever it is listed. No row has a chevron to say that it can
be tapped.

**Color.** Cobalt means something to do, something chosen or something new. A
Space's own color stays on its icon and the wells around its Docs, never on
text. Folders are a light cobalt.

## Touch

Everything answers a finger at once. A row tints; a card gives a little; a
button moves. Targets are at least 44 across.

Holding a row opens what can be done with it. Tapping the open tab again goes to
the top of its list.

Holding words selects them, in a message as anywhere else on the phone. What can
be done with them floats beside them, with Comment first. Holding the rest of a
message, such as its name, opens what can be done with the message. `SelectWords`
does this on Android; iPhone still picks the words on a page of their own.

`SwipeTabs` are views of one thing, and they swipe. A filter isn't a tab, and
the four places at the bottom don't swipe either. Use `Sideways`, or `Shelf` for
cards, for anything that scrolls sideways: a plain ScrollView grows to fill the
page, and inside a tab it can lose its swipe to the tabs.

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

## Loading and trouble

A screen shows what this phone saw last, then reads again without a spinner.
Only a first visit shows `Busy`, in the shape of what is coming. A spinner is
for something someone just asked for.

Being offline is said once, above the list or in the thread. It never blocks
what is already here.

## Sharing with the web app

What a list holds, its order and its names come from `apps/web/src/lib`, such as
`latest-docs.ts`, `space-files.ts` and `archiving.ts`. Change the rule there and
both follow. Only drawing it belongs here.

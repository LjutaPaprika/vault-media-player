# Pad navigation

One navigator moves around every screen with a controller, the way a TV or console menu does. It replaces the
per-screen lists each page used to keep (Sidebar, MediaGrid, ShowDetailPage, MusicPage, MovieModal, ...), which
covered only some pages (not Home, Stats, Storage or most of Settings) and only some of what was on them (the
show page's Back button, Autoplay switch and the sidebar were out of reach, and left/right did nothing).

## Decisions (user, 2026-11-26)

- **Spatial, everywhere.** A direction moves the highlight to the nearest item that way on screen, sidebar included.
- **Sidebar:** moving only highlights; A opens the section and stays in the sidebar; Right steps into the page
  (opening the section first if it isn't open). (User, after trying it: stay until I move into the page.)
- **B is back one level:** closes a popup or menu, else leaves a detail page, else goes to the sidebar.
- **Shoulders:** LB/RB open the previous/next section from anywhere; LT/RT move a page at a time in long lists.

## Pillars

1. **Everything you can click, you can reach.** No screen needs its own wiring; new screens work as built.
2. **Where you'd expect.** Right goes right, to what lines up best; leaving and coming back returns to the same item.
3. **One press, one step.** Edges, not levels; holding repeats at a steady, then faster, rate. Never a double step.
4. **Out of the way.** Mouse users never see the controller highlight; screens that need the pad for themselves
   (the book reader, binding a button, arcade games) take it whole.

## Buttons

| Button | Does |
|---|---|
| D-pad / left stick | Move (hold to repeat: 300 ms, then every 110 ms, 60 ms after six) |
| A | Press the highlighted item (sidebar: open the section, staying in the sidebar) |
| B | Back one level (popup/menu, detail page, else the sidebar). Same chain as Esc |
| X | The highlighted item's right-click menu, where it has one |
| LB / RB | Previous / next section (from the sidebar the highlight stays there) |
| LT / RT | A page up / down in the list being scrolled |

A range slider takes left/right as steps; a dropdown takes left/right as the previous/next choice.

## How it works

- `spatial.ts` (pure): picks the best item in a direction from rectangles. Tested on grids, lists, the sidebar and
  the show page's two columns.
- `padInput.ts` (pure): turns pad readings into presses with hold-repeat; stick hysteresis, one axis at a time.
- `padNav.ts` (DOM): each frame reads the pad, finds what can be reached (buttons, links, inputs, `[data-pad]`)
  inside the top layer (`[data-pad-scope]`: modals and menus) or the whole window, and acts.
  - Regions: `[data-pad-region="sidebar"]`, `"content"` and `"player"` (the music bar). A move stays in the region
    while anything lies that way there, and the sidebar joins the content only sideways. Crossing lands on the
    region's remembered item (the sidebar: the open section) instead of whatever happens to line up.
  - Items scrolled out of view in their own row or list are reachable only from inside it, by stepping along.
  - Nothing more that way: Up/Down scroll the list a little (text below the last item); LT/RT scroll pages that
    have nothing to select (Stats).
  - Memory: the last item per page (by element, else `data-pad-id`), so Back from a show lands on its card.
  - Lost focus (a page swapped its content): waits for `[data-pad-default]` or the remembered item, up to 600 ms.
  - `focusZone` in the app store follows the highlight, so keyboard handlers keyed on it keep working.
- `hooks.ts`: `usePadCapture(active)` hands the whole pad to a screen; `usePadIntercept(handler, active)` lets a
  screen take single buttons first (the album page: Y lifts a track, left/right seek; the game window: X toggles
  the controller add-on); `usePadBack(close, open)` makes B close a menu.
- B sends Esc through the existing back chain (modals and detail pages already answer it). Only when nothing
  takes it does it reach App, which then goes to the sidebar (a keyboard Esc there still goes back a page).
- Markup: `data-pad-skip` (never reach: the title bar's window buttons), `data-pad-default` (where a screen starts),
  `data-pad-id` (a stable name for memory), `data-pad-scope` (a layer that traps the highlight),
  `data-pad` (+ `tabIndex={-1}`) for clickable non-buttons such as track rows.
- The highlight shows only while the pad was the last input (`html[data-pad-mode]`); moving the mouse hides it.
  Items that draw their own highlight carry `data-pad-own-ring` and get no extra ring (two read as a double outline).

## Targets and results (2026-11-26)

| Target | Result |
|---|---|
| Handling a press: well inside one frame | 1.8–2.7 ms on Movies (264 cards) |
| Every page and popup reachable and leavable by pad alone | All 14 sections, show/album pages, movie and game windows, menus (CDP walk) |
| One press, one step; no D-pad + stick doubles | Tests (padInput.test.ts) |

QA walks drive an isolated instance with a fake pad over `navigator.getGamepads`, with every launch and drive
write stubbed in its main process (through `--inspect`): a stray A once started a game from a test instance.

## Not covered yet

- The album page's old left/right = seek ±10 s is gone (left/right now move); seek with the player bar's slider.

- The manga, EPUB-scroll and PDF readers have no controller page turning (files with the user's own pending edits).
- The arcade branches (feat/last-lantern ... feat/maze) claim the pad with focusZone today; on merging they must call
  `usePadCapture` while a game runs.

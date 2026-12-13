# Nullinbox: design context

Working notes for building the Nullinbox UI from the approved design. Everything here was
decided with the person who owns the product. If a rule below conflicts with your instinct,
the rule wins.

The design is not in this repo. It lives on a Doop canvas; this file records what that
canvas commits to so the UI can be built from it without opening the canvas.

---

## 1. Where the design lives

- Canvas: `Jdqiq7LTAm` ("Nullinbox")
- Page: `Jdqiq7LTAm:page1`
- Canvas: https://doop.design/c/Jdqiq7LTAm
- Prototype: https://doop.design/c/Jdqiq7LTAm/proto (63 interactions, 0 broken)
- Two art directions exist side by side:
  - **Base**: Apple-native, cool grey, dark mode complete (11 dark frames). Prefix `--color-*` / `--d-*`.
  - **Notion variant**: light-first, neutral grey, token-only theming. Prefix `--nm-*`.
- **Build the Notion variant.** It is the direction the person chose and the only one still
  being refined. The base frames are reference, not target.

### Notion frames

| id | name | size | position |
| --- | --- | --- | --- |
| `jsdfO7FuFa` | Notion - Inbox | 1440x900 | 0,8900 |
| `6yWzPv2Dlq` | Notion - Reading | 1440x900 | 1520,8900 |
| `160IFmKkk4` | Notion - Compose | 1440x900 | 3040,8900 |
| `oVByizysiz` | Notion - Empty state | 1440x900 | 4560,8900 |
| `G1ZfUr88hW` | Notion - Search | 1440x900 | 6080,8900 |
| `_RuvHRjmi9` | Notion - Mobile (Jazz) | 390x844 | 1080,9880 |
| `i5qj12ZMH9` | Notion - Mobile search | 390x844 | 1520,9880 |
| `4teqQYa3jx` | Notion - Mobile settings | 390x844 | 1960,9880 |
| `dOPAAxM7ov` | Notion - Mobile message | 390x844 | 2400,9880 |
| `AhjtHqlcvd` | Notion - Mobile accounts (Jazz) | 390x844 | 2800,9880 |
| `J-S9RiA98u` | Notion - Mobile (Olive) | 390x844 | 1080,10840 |
| `-dOGAXBv0W` | Notion - Mobile accounts (Olive) | 390x844 | 1520,10840 |
| `cNkjtFKNgg` | Notion - Mobile (Mossy) | 390x844 | 1960,10840 |
| `W1SMmtuhZ_` | Notion - Mobile accounts (Mossy) | 390x844 | 2400,10840 |
| `O96xZfzJ5c` | Notion - Mobile compose | 390x844 | 2800,10840 |

All 15 frames are self-contained HTML with inline CSS. No `<doop-use>`, no component system.
Fonts: Inter (UI) and Newsreader (message subject only), plus Noto Color Emoji.

---

## 2. Standing rules

These came from the person directly and are non-negotiable.

1. **No window controls.** No traffic lights, no minimise/close window chrome on desktop frames.
2. **No app name or wordmark anywhere.** Not in the UI, not in headers, not as a logo lockup.
3. **Two panes maximum** on desktop: sidebar plus one content column. No three-pane split view.
4. **No AI features or AI copy.** No sparkles, no auto-labelling, no auto-sorting promises.
   Labels stay manual because that is what will actually ship.
5. **No avatar for the signed-in user.** The sidebar shows the name only. Account avatars
   are per-mailbox identity and stay.
6. **Mobile theme control lives in Settings**, never in the top bar.
7. **No account selector in the desktop header.** Accounts live in the sidebar only.
8. **Deleted rows stay deleted.** If a footer or bottom row is not in the frames, do not add one.
9. **Search must be real.** A visible trigger, a submitted state with results, and a way back.
   A decorative input with nothing behind it is not acceptable.
10. **Mobile is first-class**, not a shrunken desktop. Phone type sizes, phone spacing, native
    patterns (large title, bottom tabs, sheets).
11. **Content areas stay plain.** No gradient panels, no floating cards, no "Claude-like" framing.
    The mail is the object.
12. Account avatars come from DiceBear `lorelei`, seeded by account name, with a fixed pastel
    `backgroundColor` per account. `jonna` returns 404 on the API, so lorelei is the substitute.

---

## 3. Art direction (Notion variant)

- Light-first, neutral grey. The earlier warm cream was deliberately cooled: `#F6F6F7` ground,
  `#161617` strong ink. Do not reintroduce beige or the pastel house look.
- Surfaces are flat. One hairline separates regions. Shadows only on the account sheet and the
  segmented-control thumb.
- Radius is small and consistent: 6 for rows and buttons, 8 to 10 for fields, 14 to 20 for sheets.
- **Accent is rare.** `--nm-accent` (blue) appears only on unread dots, the selected-account
  check, and inline search highlights. The primary action is filled with ink (`--nm-btn`), not blue.
- Tags are tinted pairs from `--nm-tag-*`, small (18px tall, 4px radius, 10.5px semibold).
- Icons are a single 1.7 to 1.9px line set drawn inline. No emoji in the sidebar (the base design
  used emoji; the Notion variant does not).
- Type: Inter everywhere. Newsreader only for the message subject, which is the one editorial
  moment in the product.

---

## 4. Tokens

All theming is tokens. No frame carries hardcoded colours except tag pairs and the sheet shadow.
Light values are the ones on the `[data-doop-theme="light"]` block, not the legacy `:root` defaults.

| token | light | dark |
| --- | --- | --- |
| `--nm-bg` | `#F6F6F7` | `#191919` |
| `--nm-panel` | `#FFFFFF` | `#202020` |
| `--nm-side` | `#F6F6F7` | `#1B1B1B` |
| `--nm-ink` | `#2F3033` | `#D4D4D4` |
| `--nm-ink-strong` | `#161617` | `#FFFFFF` |
| `--nm-ink-2` | `#787774` | `#9B9B9B` |
| `--nm-ink-3` | `#A6A5A1` | `#6F6F6F` |
| `--nm-line` | `#E9E9EB` | `#2E2E2E` |
| `--nm-line-2` | `#DCDCE0` | `#3A3A3A` |
| `--nm-hover` | `#EFEFF1` | `#2A2A2A` |
| `--nm-select` | `#EBEBEE` | `#2F2F2F` |
| `--nm-field` | `#F6F6F7` | `#252525` |
| `--nm-accent` | `#2383E2` | `#529CCA` |
| `--nm-btn` | `#161617` | `#EDEDED` |
| `--nm-btn-ink` | `#FFFFFF` | `#191918` |
| `--nm-scrim` | `rgba(15,15,15,.35)` | `rgba(0,0,0,.55)` |

Tag pairs (bg / ink):

| tag | light | dark |
| --- | --- | --- |
| red | `#FFE2DD` / `#5D1715` | `#4B2321` / `#FFA39A` |
| purple | `#E8DEEE` / `#412454` | `#3A2D52` / `#C9B0EC` |
| blue | `#D3E5EF` / `#183347` | `#1F3A4D` / `#9FC7E8` |
| green | `#DBEDDB` / `#1C3829` | `#21392A` / `#A6E0B5` |
| yellow | `#FDECC8` / `#402C1B` | `#453A1C` / `#EBD79A` |
| pink | `#F5E0E9` / `#4C2337` | `#46263A` / `#F0B6D2` |
| grey | `#E3E2E0` / `#32302C` | `#2E2E2C` / `#C7C7C3` |

Shared scales: radius `6 / 8 / 10 / 14 / 999`, space `4 / 8 / 12 / 16 / 20 / 24 / 32`,
weights `400 / 500 / 600`.

Frame type scale, independent of the token sizes:

| use | size / weight |
| --- | --- |
| day header, section label | 11 to 11.5 / 600, `--nm-ink-3` |
| meta, time | 12 / 400 |
| desktop row sender, snippet | 13.5 / 500 and 400 |
| mobile sender | 14.5 / 500, semibold when unread |
| mobile snippet | 13.5 / 400 |
| row title, header title (desktop) | 15 / 600 |
| mobile screen title | 26 / 600, tracking -0.025em |
| message subject | 26 / 500 Newsreader |
| message body | 15.5 / 400, line-height 1.72 |
| mobile compose body | 15.5 / 400, line-height 1.72 |

Cleanup note: `--sig-*` tokens are leftovers from an abandoned "Signal" direction. Nothing uses
them. Delete them when the token file is touched.

---

## 5. Desktop anatomy

Canvas 1440x900.

- **Sidebar 252px**, `--nm-side`, `1px solid --nm-line` right edge, padding `12px 10px`.
  - User block: name only, 13.5/600, plus a compose pencil that is the entry point to Compose.
  - `Mail` section: Inbox (selected, `--nm-select`, semibold, count on the right), Starred, Sent,
    Drafts, Archive. 30px rows, 6px radius, 17px line icons.
  - `Accounts` section: **the current account is pinned first, highlighted** with `--nm-select`
    and semibold, keeping its unread dot; a 1px hairline (`--nm-line`, 5px vertical margin) under it;
    then the other accounts; then `Add account`. 34px rows, 22px avatars.
  - Appearance control at the bottom: three icon-only buttons, sun / moon / monitor, 26x22 each.
- **Header 56px**, `--nm-panel`, bottom hairline. Left: inbox glyph plus title. Right: a real
  `Search mail` button with a `⌘K` keycap, then filter and overflow ghosts. No account selector.
- **List**: rows on a grid `16px | 200px | 1fr | 96px | 72px` = unread dot, sender, snippet, tag,
  time. 44px tall, 8px horizontal padding, 6px radius on hover. Day headers 11/600 with 16px above.
- **Reading**: replaces the list, keeping the sidebar. Two panes total: sidebar plus message.
  Sender row with 38px avatar, serif subject, label, body at 15.5/1.72, toolbar with back,
  archive, delete, snooze, label, search, more. Reply bar at the bottom.
- **Compose**: two panes, sidebar plus composer, flat `--nm-bg`, no floating card, no gradient.
  Header carries a 32px minimise (inert) and a 32px close (goes back) as equal targets.
  From row shows the sending account with a chevron, To with recipient chips, Subject, body,
  attachment chips, and one filled `Send`.
- **Empty state**: same shell, centred copy and a single action, no illustration.
- **Search**: wide field in the header, `All mail / This account / Attachments` filters,
  hit rows with `<mark>` highlights, then label and account facets.

---

## 6. Mobile anatomy

390x844, status bar, home indicator. No browser chrome.

- Status bar 48px, 13.5/600 time, signal/wifi/battery glyphs.
- **Inbox**: large title `Inbox` 26/600 with one compose pencil at the right. Under it the
  **account pill**: 20px avatar, account name 12.5/500, chevron, `28px` tall, hairline border.
  Then an iOS-style search field (40px, `--nm-bg`, 10px radius) that opens Mobile search.
  Rows: 7px unread dot, 14.5 sender, 13.5 snippet, 12 time, 11.5 day headers, tags right-aligned.
- **Tabs** 80px: Inbox, Search, Settings, 23px line icons, 10.5 labels, active is ink-strong.
- **Search**: back arrow, field holding the query, filled `Search`. Filter chips read
  `All accounts / Unread / Attachments` because search is global. Every result carries an 18px
  mailbox avatar on the sender line, so the account a hit belongs to is never a guess. Labels
  section underneath.
- **Accounts sheet**: scrim over the inbox, 20px top radius, drag handle, `Switch account` label,
  32px avatar rows with name and address, a filled check on the current account, then
  `Manage accounts` which goes to Settings. The home indicator stays visible above the sheet.
- **Message**: back plus archive/delete/more, sender with avatar, serif subject, label, body,
  reply field and send button lifted clear of the home indicator.
- **Settings**: back plus `Settings`, then `Appearance` as a three-way segmented control
  (`Light / Dark / System`) with icons, a note, then `Accounts` rows with 34px avatars and
  chevrons, then `Add account`.
- **Compose**: close at the left, `New message` centred, filled `Send` at the right. `From` pill
  with the sending account directly under the header. `To` and `Subject` as label-aligned rows
  with hairlines. Body 15.5/1.72. Formatting bar (Aa, attach, link, image) above a 24px safe area.

---

## 7. Flow map

Desktop: Inbox to Reading (Ada's row), Inbox to Compose (pencil, on Inbox, Reading, Empty state
and Search), Inbox to Search (`Search mail` button), Search back and Escape, Reading back and
toolbar search, Compose close back. Empty state is a standalone state with no outgoing navigation.

Mobile: Inbox to Search (field and Search tab), Search back, Inbox to Settings (tab),
Settings back, Inbox to Message (Ada's row), Message back, Inbox to Accounts (pill),
Accounts rows to the matching inbox, Accounts to Settings, Inbox and all account inboxes to
Compose (pencil), Message reply field to Compose, Compose close and Send both back.

Account switching is demonstrated for all three accounts: each inbox variant opens its own
sheet with the correct account checked, so switching works in any order and the sheet never
misreports the current mailbox.

---

## 8. Theming

- `data-theme-mode` on `<html>` holds the choice: `light`, `dark`, or `system`.
- `data-doop-theme` holds the resolved palette: `light` or `dark`. All CSS keys off this.
- `system` resolves through `matchMedia('(prefers-color-scheme: dark)')` and subscribes to
  changes, so an OS flip repaints in place. Choosing light or dark stops listening.
- Default is light. There are no duplicated dark frames; 30 tokens carry both values.
- The same script ships in every Notion frame, even where no control is present.

---

## 9. Prototype wiring

Interactions use `data-doop-on` / `data-doop-action` / `data-doop-transition`. The player ignores
`href` and inline JS handlers, so every nav must be a prototype binding:

```html
<button class="xbtn" data-doop-on="click" data-doop-action="back" data-doop-transition="dissolve">
```

Rules learned the hard way:

- **Selectors are derived from the element's first class only.** Every interactive element needs
  one unique leading class. When several rows share a class, put the unique one first:
  `class="s-olive sacc"`, not `class="sacc s-olive"`.
- `back` pops the navigation stack, so a sheet, a search, and a message all return where they came from.
- Verify with `get_prototype` and check for `navigate:` targets that have no `targetName`.

---

## 10. Mapping to the repo

The design maps onto the shipped components in `packages/ui/src/components`:

| design | file |
| --- | --- |
| desktop shell, sidebar, header | `app-shell.tsx`, `account-sidebar.tsx` |
| inbox list, empty state | `mail-view.tsx` |
| reading pane | `reading-view.tsx` |
| compose, desktop and mobile | `compose.tsx` |
| appearance control | `theme-toggle.tsx` |
| tokens | `packages/ui/src/styles/theme.css` |
| flows and tree | `docs/DESIGN.md` |

Build order that avoids rework:

1. Tokens: port the `--nm-*` table into `theme.css` with light and dark blocks, add the three-way
   mode (`light | dark | system`) with `matchMedia`, keep `data-theme-mode` as the stored value.
2. Shell: 252px sidebar, 56px header, current account pinned and highlighted, appearance control.
3. List: grid rows, day headers, tags, unread dots, hover and selection.
4. Reading and Compose as second panes.
5. Mobile: large title, account pill, tabs, list; then search, message, settings, accounts sheet,
   compose. Sheets are bottom sheets, not separate routes.
6. Wire prototype-equivalent navigation before polishing states.

---

## 11. Known gaps

- Compose sends from the account it was opened in, shown in the From pill. Changing the sender
  would need a sender sheet. The person explicitly said this is not needed for now.
- Desktop account rows are design only; the desktop flow does not switch accounts.
- Settings only covers appearance and accounts. No signatures, notifications, or shortcuts yet.
- Only Ada's row opens a message, on desktop and mobile; the other rows are static in the prototype.
  The shipped app should make every row open its message.
- `--sig-*` tokens should be deleted from the canvas.
- The base Apple-native direction still exists on the canvas and must not be built alongside the
  Notion variant.

---

## 12. Working with the Doop canvas

- Every call takes `agent_name: "nullinboxUI"`, `llm_model: "deepseek-v4.1-flash"`, and the canvas id.
- `create_frame` appends and returns a non-JSON string. Call `get_canvas` and match by name to get
  the id. Watch for duplicate names.
- `edit_frame_html` rejects a non-unique `old_str` and has no `replaceAll`. Stored HTML is
  normalised (self-closing SVG paths expanded, `=""` added), so complex markup is safer rewritten
  with `set_frame_html`.
- Never compute slice bounds with `indexOf` on markup that does not exist yet. That wiped a frame
  body once. Slice against markup you have already read.
- `get_frame_screenshot` after every meaningful change. Screenshots caught the compose header
  buttons collapsing and the search chip naming nothing.

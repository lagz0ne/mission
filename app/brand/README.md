# Mission brand

- **Mark** (`mark.svg`, `mark-dark.svg`): the road of a mission drawn as an M, one line, and the red mark where it
  comes back to the human. The red is grease pencil on a flight strip: the one colour that means "you are needed".
- **Icon** (`icon.svg`): the mark on ink, for the app icon and the favicon.
- **Word**: "mission", lowercase, IBM Plex Sans Condensed SemiBold, tracking -0.015em, beside the mark at 1.05x its height.
- **Theme** (`theme.css`): shadcn variables in oklch, light (`:root`) and dark (`.dark`), plus the Mission ones:
  `--signal` and `--leg-done|now|next|ask|cut`. The values come from the doop canvas "mission · App"; change them there.

Rules: red only for an ask or a leg that waits on the human. The main action is ink, not a colour. Mission names in the
condensed cut, ledger lines, ids and commits in mono.

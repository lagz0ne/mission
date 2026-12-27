import { data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

// The tab's own state: which project the board shows, and the theme. No server: the theme and the last chat stay in
// the tab's local storage; the rest starts over at a reload.

/** The project the board shows; "all" for every project. */
export const project = data({ label: "shell.project", initial: "all" });

/** Dark is the default look: `cmds/index.html` starts with `class="dark"` on html, unless the tab kept light. */
export const dark = data({ label: "shell.dark", initial: true });

/** Where the tab keeps its look, "light" or "dark"; `cmds/index.html` reads it before the first paint. */
export const themeKey = "mission.theme";

/** The browser's bar in each look: the colour of the app's own bars (brand/theme.css, --card), so they meet. */
export const barColor = { light: "#ffffff", dark: "#1a1a1a" } as const;

/** The tab's local storage in the page; none in a test that does not give it. */
export const store = tag<Pick<Storage, "getItem" | "setItem">>({ label: "shell.store" });

/** Shows one project (its name) or every project ("all"). */
export const pick = operation({
  label: "shell.pick",
  input: z.string().check(z.minLength(1)),
  depends: { project: project.controller },
  run: ({ project }, { input }) => {
    project.set(input);
    return input;
  },
});

/** Light to dark and back: the cell, the class on html that the theme's `.dark` block reads, and the tab keeps it. */
export const toggleTheme = operation({
  label: "shell.toggleTheme",
  depends: { dark: dark.controller, store: store.optional },
  run: ({ dark, store }) => {
    const next = !dark.get();
    dark.set(next);

    globalThis.document?.documentElement.classList.toggle("dark", next);
    globalThis.document
      ?.querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", next ? barColor.dark : barColor.light);

    if (store.present) store.value.setItem(themeKey, next ? "dark" : "light");
    return next;
  },
});

/** The look the tab kept, read at the start: the cell follows it (the page's class is set already). */
export const keptTheme = operation({
  label: "shell.keptTheme",
  depends: { dark: dark.controller, store: store.optional },
  run: ({ dark, store }) => {
    const light = store.present && store.value.getItem(themeKey) === "light";
    dark.set(!light);
    return !light;
  },
});

/** A mission is active while its last step is no more than this many days old; the tab keeps it (Settings). */
export const activeDays = data({ label: "shell.activeDays", initial: 7 });

/** Where the tab keeps the active days. */
export const activeKey = "mission.activeDays";

/** The older missions shown too, in the Missions list and the swipe; a reload shows the active ones again. */
export const older = data({ label: "shell.older", initial: false });

/** Sets how many days a mission counts as active, and the tab keeps it. */
export const setActiveDays = operation({
  label: "shell.setActiveDays",
  input: z.int().check(z.gte(1), z.lte(365)),
  depends: { days: activeDays.controller, store: store.optional },
  run: ({ days, store }, { input }) => {
    days.set(input);
    if (store.present) store.value.setItem(activeKey, String(input));
    return input;
  },
});

/** The active days the tab kept, read at the start; none kept (or not a whole 1 to 365), 7. */
export const keptActiveDays = operation({
  label: "shell.keptActiveDays",
  depends: { days: activeDays.controller, store: store.optional },
  run: ({ days, store }) => {
    const kept = Number(store.present ? store.value.getItem(activeKey) : "");
    const value = Number.isInteger(kept) && kept >= 1 && kept <= 365 ? kept : 7;
    days.set(value);
    return value;
  },
});

/** Shows the older missions too, or the active ones only. */
export const setOlder = operation({
  label: "shell.setOlder",
  input: z.boolean(),
  depends: { older: older.controller },
  run: ({ older }, { input }) => {
    older.set(input);
    return input;
  },
});

/**
 * The missions menu, wide: auto folds it while a lead's chat and its brief share the width (the human, 12-14: "when
 * we do that, the mission will be collapse automatically"), open or shut as the Rail's toggle left it. Over: shown by
 * hand below lg (the toggle, Ctrl+B and the Rail's key give open from lg), so between md and lg it lies over the chat
 * until another mission shows (showMission, or a pick in it: over to open). Open alone is a column from lg and folded
 * below, so a kept open never covers the chat, at the start or when the window narrows.
 */
export const menu = data<"auto" | "open" | "over" | "shut">({
  label: "shell.menu",
  initial: "auto",
});

/**
 * Where the tab keeps the menu open or shut by hand (the human, 12-15: "when the sidebar is opened, selecting the
 * entry on the mission list should not collapse it"): as in VS Code, Slack or Linear, it folds only when the person
 * folds it, and a reload keeps their choice. Over is kept as open; auto, the start, is not kept.
 */
export const menuKey = "mission.menu";

/** Folds or opens the missions menu (over: open, and over the chat below lg), or gives the fold back (auto). */
export const setMenu = operation({
  label: "shell.setMenu",
  input: z.enum(["auto", "open", "over", "shut"]),
  depends: { menu: menu.controller, store: store.optional },
  run: ({ menu, store }, { input }) => {
    menu.set(input);
    const kept = input === "shut" ? "shut" : "open";
    if (store.present && input !== "auto") store.value.setItem(menuKey, kept);
    return input;
  },
});

/** The menu the tab kept, read at the start: open, shut, or auto. */
export const keptMenu = operation({
  label: "shell.keptMenu",
  depends: { menu: menu.controller, store: store.optional },
  run: ({ menu, store }) => {
    const kept = store.present ? store.value.getItem(menuKey) : null;
    const value = kept === "open" || kept === "shut" ? kept : "auto";
    menu.set(value);
    return value;
  },
});

/** A lead's brief, wide: open beside its chat, or folded to a strip at the right edge (false); the tab keeps it. Folded
 *  at first (slice 3, the mockup 12-22): the chat has the width; the Doer row or the toggle opens it. */
export const briefOpen = data({ label: "shell.briefOpen", initial: false });

/** Where the tab keeps the brief folded or open. */
export const briefKey = "mission.brief";

/** Opens or folds a lead's brief, wide (the human, 12-14: "the mission detail should also be collapsable to the right"). */
export const setBrief = operation({
  label: "shell.setBrief",
  input: z.boolean(),
  depends: { open: briefOpen.controller, store: store.optional },
  run: ({ open, store }, { input }) => {
    open.set(input);
    if (store.present) store.value.setItem(briefKey, input ? "open" : "folded");
    return input;
  },
});

/** The brief the tab kept, read at the start: open only when the tab kept it open; else folded. */
export const keptBrief = operation({
  label: "shell.keptBrief",
  depends: { open: briefOpen.controller, store: store.optional },
  run: ({ open, store }) => {
    const value = store.present && store.value.getItem(briefKey) === "open";
    open.set(value);
    return value;
  },
});

/**
 * The panes' widths in px, wide (the human, 12-14: "a draggable handle to resize panes, keeping each pane's min
 * width"): the missions menu (16 to 24rem) and a lead's brief (28rem and up; the page keeps the chat's 30rem beside it).
 */
export const paneLimits = {
  menu: { min: 256, max: 384, base: 320 },
  brief: { min: 448, max: 1200, base: 448 },
} as const;

/** The missions menu's width and a lead's brief's, wide; the tab keeps them. */
export const panes = data({ label: "shell.panes", initial: { menu: 320, brief: 448 } });

/** Where the tab keeps the panes' widths: "<menu> <brief>". */
export const panesKey = "mission.panes";

/** One pane to a width, kept between its least and its most; the tab keeps both. */
export const setPane = operation({
  label: "shell.setPane",
  input: z.object({ pane: z.enum(["menu", "brief"]), width: z.number() }),
  depends: { widths: panes.controller, store: store.optional },
  run: ({ widths, store }, { input }) => {
    const { min, max } = paneLimits[input.pane];
    const next = {
      ...widths.get(),
      [input.pane]: Math.round(Math.min(max, Math.max(min, input.width))),
    };
    widths.set(next);

    if (store.present) store.value.setItem(panesKey, `${next.menu} ${next.brief}`);
    return next;
  },
});

const keptWidths = z.object({ menu: z.number(), brief: z.number() });

/** The widths the tab kept, read at the start, each kept between its least and its most; none or unreadable: the base. */
export const keptPanes = operation({
  label: "shell.keptPanes",
  depends: { widths: panes.controller, store: store.optional },
  run: ({ widths, store }) => {
    const raw = store.present ? store.value.getItem(panesKey) : null;
    const [menu, brief] = (raw ?? "").split(" ").map(Number);
    const kept = keptWidths.safeParse({ menu, brief });

    const { menu: one, brief: two } = paneLimits;
    const value = kept.success
      ? {
          menu: Math.min(one.max, Math.max(one.min, kept.data.menu)),
          brief: Math.min(two.max, Math.max(two.min, kept.data.brief)),
        }
      : { menu: one.base, brief: two.base };
    widths.set(value);
    return value;
  },
});

/**
 * The missions menu's groups folded by hand, by project (the human, 12-16: "the category group of mission on side panel
 * should be collapsable"): as a sidebar section in Linear or Slack, each stays as the person left it; the tab keeps
 * them.
 */
export const folded = data<string[]>({ label: "shell.folded", initial: [] });

/** Where the tab keeps the folded groups: a JSON list of projects. */
export const foldedKey = "mission.folded";

/**
 * Folds a project's group of the missions menu, or opens it; the tab keeps it. `projects` are the menu's projects now:
 * a fold kept for one that has gone is dropped, so the list does not grow for good.
 */
export const foldGroup = operation({
  label: "shell.foldGroup",
  input: z.object({ project: z.string(), folded: z.boolean(), projects: z.array(z.string()) }),
  depends: { folded: folded.controller, store: store.optional },
  run: ({ folded, store }, { input }) => {
    const others = folded
      .get()
      .filter((one) => one !== input.project && input.projects.includes(one));
    const next = input.folded ? [...others, input.project] : others;
    folded.set(next);
    if (store.present) store.value.setItem(foldedKey, JSON.stringify(next));
    return next;
  },
});

const keptProjects = z.array(z.string());

/** The folded groups the tab kept, read at the start; none kept or unreadable: none. */
export const keptFolded = operation({
  label: "shell.keptFolded",
  depends: { folded: folded.controller, store: store.optional },
  run: ({ folded, store }) => {
    const raw = store.present ? store.value.getItem(foldedKey) : null;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw ?? "null");
    } catch {
      parsed = null;
    }

    const kept = keptProjects.safeParse(parsed);
    const value = kept.success ? kept.data : [];
    folded.set(value);
    return value;
  },
});

/** The sheet of every key (?): open or shut. */
export const keySheet = data({ label: "shell.keySheet", initial: false });

/** Opens or shuts the sheet of every key. */
export const setKeySheet = operation({
  label: "shell.setKeySheet",
  input: z.boolean(),
  depends: { sheet: keySheet.controller },
  run: ({ sheet }, { input }) => {
    sheet.set(input);
    return input;
  },
});

/** A tip's sides, beside its control. */
export const tipSides = ["top", "bottom", "left", "right"] as const;

const shownTip = z.object({
  label: z.nullable(z.string()),
  keys: z.nullable(z.string()),
  side: z.nullable(z.string()),
  instant: z.boolean(),
  box: z.object({
    left: z.number(),
    top: z.number(),
    right: z.number(),
    bottom: z.number(),
    width: z.number(),
    height: z.number(),
  }),
});

/** The tip on screen: what its control says (data-tip, its key's name, its side) and the control's box; none: null. */
export type ShownTip = z.infer<typeof shownTip>;

/** The one tip on screen (src/shell/keys.tsx, TipLayer). */
export const tip = data<ShownTip | null>({ label: "shell.tip", initial: null });

/** Shows a tip by its control, or takes it away (null). */
export const setTip = operation({
  label: "shell.setTip",
  input: z.nullable(shownTip),
  depends: { shown: tip.controller },
  run: ({ shown }, { input }) => {
    shown.set(input);
    return input;
  },
});

/** The ⌘K palette: open or shut. */
export const palette = data({ label: "shell.palette", initial: false });

/** Opens or shuts the palette, as the dialog asks. */
export const setPalette = operation({
  label: "shell.setPalette",
  input: z.boolean(),
  depends: { palette: palette.controller },
  run: ({ palette }, { input }) => {
    palette.set(input);
    return input;
  },
});

/** Where the tab keeps the last chat it showed: the app opens on it (Duke, 2026-12-12). */
export const lastChatKey = "mission.chat.last";

/** A chat's path: a mission's (`/m/<project>/<slug>`) or an agent's (`/agents/<id>`). */
const chatPath = /^\/(m\/[^/]+\/[^/]+|agents\/[^/]+)$/;

/** Keeps a chat's path as the last one shown; any other path is not a chat, and is not kept. */
export const keepChat = operation({
  label: "shell.keepChat",
  input: z.string(),
  depends: { store: store.optional },
  run: ({ store }, { input }) => {
    if (!chatPath.test(input)) {
      return { kind: "other" } as const;
    }
    if (store.present) {
      store.value.setItem(lastChatKey, input);
    }
    return { kind: "kept", path: input } as const;
  },
});

/** A mission by its key. */
const missionKey = z.object({
  project: z.string().check(z.minLength(1)),
  slug: z.string().check(z.minLength(1)),
});

/** A mission by its key: its project and its slug. */
export type MissionKey = z.infer<typeof missionKey>;

/**
 * The missions opened last, the latest first: a switch reads the last one (showMission) and the brief holds their page
 * reads (chats/brief-more.tsx). The Rail no longer draws them (the human, 12-21). Agents' chats do not count.
 */
export const recents = data<MissionKey[]>({ label: "shell.recents", initial: [] });

/** Where the tab keeps the recent missions: a JSON list of keys. */
export const recentKey = "mission.recent";

/** How many recent missions the tab keeps. */
const recentCap = 6;

/** A mission opened goes to the front of the recents, not twice; the seventh drops off. The tab keeps them. */
export const keepRecent = operation({
  label: "shell.keepRecent",
  input: missionKey,
  depends: { recents: recents.controller, store: store.optional },
  run: ({ recents, store }, { input }) => {
    const others = recents
      .get()
      .filter((one) => one.project !== input.project || one.slug !== input.slug);
    const next = [{ project: input.project, slug: input.slug }, ...others].slice(0, recentCap);
    recents.set(next);
    if (store.present) store.value.setItem(recentKey, JSON.stringify(next));
    return next;
  },
});

const keptList = z.array(missionKey);

/** The recent missions the tab kept, read at the start; none kept or unreadable: none. */
export const keptRecents = operation({
  label: "shell.keptRecents",
  depends: { recents: recents.controller, store: store.optional },
  run: ({ recents, store }) => {
    const raw = store.present ? store.value.getItem(recentKey) : null;
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw ?? "null");
    } catch {
      parsed = null;
    }

    const kept = keptList.safeParse(parsed);
    const value = kept.success ? kept.data.slice(0, recentCap) : [];
    recents.set(value);
    return value;
  },
});

/** A mission's path: `/m/<project>/<slug>`. */
const missionPath = /^\/m\/[^/]+\/[^/]+$/;

/**
 * The type of the router's view transition from one mission to another (the human, 12-14: "switching between missions
 * actually should be done in a well refined animation as others"): src/style.css crossfades the mission pane alone in
 * it.
 */
export const switchType = "mission-switch";

/**
 * The item of each page, the first that matches: each item owns its own path and the paths under it. Pages with no item
 * of their own show the item they belong to: a mission (with any panel open) is Missions; an agent's chat,
 * here or on a host, is Chats; a workspace's terminals are Terminals, its files Missions (a file opens full from a
 * mission's chat); a host and a plugin's screen are Settings.
 */
const owners = [
  [/^\/$/, "/"],
  [/^\/m(\/|$)/, "/"],
  [/^\/(chats|agents)(\/|$)/, "/chats"],
  [/^\/hosts\/[^/]+\/a(\/|$)/, "/chats"],
  [/^\/workspaces\/[^/]+\/terminals(\/|$)/, "/terminals"],
  [/^\/workspaces(\/|$)/, "/"],
  [/^\/terminals(\/|$)/, "/terminals"],
  [/^\/(accounts|engines)(\/|$)/, "/accounts"],
  [/^\/harnesses(\/|$)/, "/harnesses"],
  [/^\/(settings|hosts|plugins)(\/|$)/, "/settings"],
] as const;

export const placeOf = resource({
  label: "shell.placeOf",
  factory: () => (path: string) => owners.find(([at]) => at.test(path))?.[1],
});

// Only drill into a list. In particular the chat and terminal panes already have their own gestures.
const lists = ["/accounts", "/settings", "/accounts/manage"];

const pageMotion = resource({
  label: "shell.pageMotion",
  depends: { owner: placeOf },
  factory: ({ owner }) => ({
    skip: () => {
      const doc = globalThis.document;
      const slid = doc?.querySelector("[data-frame][data-slid]");
      slid?.removeAttribute("data-slid");
      return (
        slid || doc?.hidden || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      );
    },
    between: (from: string, to: string) => {
      const after = owner(to);
      if (owner(from) !== after) {
        return to === after || missionPath.test(to) ? ["place-switch"] : false;
      }

      if (to === "/accounts") return ["page-back"];
      if (lists.includes(from)) return ["page-forward"];
      if (lists.includes(to)) return ["page-back"];
      return false;
    },
  }),
});

/** One type per move. A slide the finger has finished needs no second transition. */
export const switchTypes = operation({
  label: "shell.switchTypes",
  input: z.object({ from: z.string(), to: z.string() }),
  depends: { pageMotion },
  run: ({ pageMotion }, { input: { from, to } }) => {
    if (pageMotion.skip() || !from || from === to) return false;
    if (missionPath.test(from) && missionPath.test(to)) {
      // A phone drawer already slides the new mission in.
      const drawer = globalThis.document?.querySelector("[data-panes] > [data-swipe][data-menu]");
      return drawer ? false : [switchType];
    }
    return pageMotion.between(from, to);
  },
});

/** A mission's chat shows (true) or its brief (false), on a phone; a mission with a lead opens on its chat. */
export const chat = data({ label: "shell.chat", initial: true });

/** Opens or shuts a mission's chat. */
export const setChat = operation({
  label: "shell.setChat",
  input: z.boolean(),
  depends: { chat: chat.controller },
  run: ({ chat }, { input }) => {
    chat.set(input);
    return input;
  },
});

/**
 * A mission's screen shown (src/routes.tsx, as its route is entered or stays): the chat the tab opens on next; a
 * mission other than the one shown last also goes to the front of the recents and opens on its chat before its brief
 * (with no lead, the brief alone), and the menu shown over the chat shuts (over to open). The one shown again (a click
 * on it, a hash) keeps its brief, if that is open, and the menu over it.
 * Answers the recents.
 */
export const showMission = operation({
  label: "shell.showMission",
  input: z.object({
    project: z.string().check(z.minLength(1)),
    slug: z.string().check(z.minLength(1)),
    path: z.string(),
  }),
  depends: { keepChat, keepRecent, setChat, recents, menu: menu.controller },
  run: async ({ keepChat, keepRecent, setChat, recents, menu }, { input }) => {
    await keepChat.run({ input: input.path });
    const [last] = recents;
    if (last?.project === input.project && last.slug === input.slug) return recents;

    // another mission: the menu over the chat (below lg) shuts, as a drawer does; it stays open (the tab keeps it)
    if (menu.get() === "over") menu.set("open");
    await setChat.run({ input: true });
    return keepRecent.run({ input: { project: input.project, slug: input.slug } });
  },
});

/** ⌘K or Ctrl+K: the palette opens, or shuts when it is open. */
export const flipPalette = operation({
  label: "shell.flipPalette",
  depends: { palette: palette.controller },
  run: ({ palette }) => {
    const next = !palette.get();
    palette.set(next);
    return next;
  },
});

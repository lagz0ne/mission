import {
  createRootRouteWithContext,
  createRoute,
  lazyRouteComponent,
  redirect,
  Outlet,
} from "@tanstack/react-router";
import { isError, type Scope } from "@tinkered/core";
import { useRef } from "react";
import { z } from "zod/mini";

import { baseVersion } from "~/components/health";

import { paseo } from "@/paseo";
import { chatOnHost } from "@/paseo/far-homes";
import { readPush } from "@/push/device";
import { shell } from "@/shell";
import { Frame } from "@/shell/frame";
import { LoadingMissions, LoadingPlace, PageMissing } from "@/shell/loading";
import { onePlace } from "@/shell/one-place";

/**
 * What a route's component reads from its match. On Preact the router's store can reach that component once more
 * after the next route took its place, before it is taken down (React draws top-down and never does). It then keeps
 * what it had, instead of throwing "Could not find an active match" into the error screen for a frame.
 */
function useHeld<T>(now: T): NonNullable<T> {
  const last = useRef(now);
  if (now !== undefined && now !== null) last.current = now;
  const held = last.current;
  if (held === undefined || held === null) throw new Error("This route has no match");
  return held;
}

// Settings, plugin, agent and not-yet-built screens are not start code: each loads with its route.
// Accounts, a mission in it, one account, More and Harnesses: one file.
const Overview = lazyRouteComponent(
  () => import("@/paseo/profiles-screen").catch(() => Promise.reject(new PageMissing())),
  "OneLive",
);

const Assignments = lazyRouteComponent(
  () => import("@/paseo/profiles-screen").catch(() => Promise.reject(new PageMissing())),
  "OneMission",
);

const AccountsScreen = lazyRouteComponent(
  () => import("@/paseo/profiles-screen").catch(() => Promise.reject(new PageMissing())),
  "AccountsScreen",
);

const HarnessesScreen = lazyRouteComponent(
  () => import("@/paseo/profiles-screen").catch(() => Promise.reject(new PageMissing())),
  "HarnessesScreen",
);

const SettingsScreen = lazyRouteComponent(
  () => import("@/paseo/screens").catch(() => Promise.reject(new PageMissing())),
  "SettingsScreen",
);

const RolePromptsScreen = lazyRouteComponent(
  () => import("@/paseo/role-prompts").catch(() => Promise.reject(new PageMissing())),
  "RolePromptsScreen",
);

const PluginSettingsScreen = lazyRouteComponent(
  () => import("@/paseo/screens").catch(() => Promise.reject(new PageMissing())),
  "PluginSettingsScreen",
);

// "/" goes to a mission (src/chats/start.tsx): the missions menu is the app's one list.
const Start = lazyRouteComponent(
  () => import("@/chats/start").catch(() => Promise.reject(new PageMissing())),
  "Start",
);

// A chat's code loads before its route shows (its loader waits on it), so it draws at once: React.lazy would show
// it blank for 300 ms on the first open (React shows a part that waited on a file only then).
const MissionChat = lazyRouteComponent(
  () => import("@/chats/mission-chat").catch(() => Promise.reject(new PageMissing())),
  "MissionChat",
);

const AgentsScreen = lazyRouteComponent(
  () => import("@/paseo/chat-screen").catch(() => Promise.reject(new PageMissing())),
  "AgentsScreen",
);

const ChatScreen = lazyRouteComponent(
  () => import("@/paseo/chat-screen").catch(() => Promise.reject(new PageMissing())),
  "ChatScreen",
);

// The chats on no mission, by project, beside the chat on screen (src/chats/chats-screen.tsx).
const ChatsScreen = lazyRouteComponent(
  () => import("@/chats/chats-screen").catch(() => Promise.reject(new PageMissing())),
  "ChatsScreen",
);

const WorkspacesScreen = lazyRouteComponent(
  () => import("@/paseo/spaces-screen").catch(() => Promise.reject(new PageMissing())),
  "WorkspacesScreen",
);

const HostScreen = lazyRouteComponent(
  () => import("@/paseo/host-screen").catch(() => Promise.reject(new PageMissing())),
  "HostScreen",
);

const FilesScreen = lazyRouteComponent(
  () => import("@/paseo/files-screen").catch(() => Promise.reject(new PageMissing())),
  "FilesScreen",
);

const FileScreen = lazyRouteComponent(
  () => import("@/paseo/files-screen").catch(() => Promise.reject(new PageMissing())),
  "FileScreen",
);

const HostChat = lazyRouteComponent(
  () => import("@/paseo/host-chat").catch(() => Promise.reject(new PageMissing())),
  "HostChat",
);

const TerminalsScreen = lazyRouteComponent(
  () => import("@/paseo/terminal-screen").catch(() => Promise.reject(new PageMissing())),
  "TerminalsScreen",
);

const TerminalScreen = lazyRouteComponent(
  () => import("@/paseo/terminal-screen").catch(() => Promise.reject(new PageMissing())),
  "TerminalScreen",
);

// Every live terminal in one flat list, with its owner (src/terms/terms-screen.tsx): the Rail's Terminals.
const TermsScreen = lazyRouteComponent(
  () => import("@/terms/terms-screen").catch(() => Promise.reject(new PageMissing())),
  "TermsScreen",
);

const ArchivedScreen = lazyRouteComponent(
  () => import("@/paseo/resume-screen").catch(() => Promise.reject(new PageMissing())),
  "ArchivedScreen",
);

const PluginScreen = lazyRouteComponent(
  () => import("@/paseo/screens").catch(() => Promise.reject(new PageMissing())),
  "PluginScreen",
);

// Every place sits in the frame: the Rail (the bottom bar on a phone), the ⌘K palette and the toasts.
const root = createRootRouteWithContext<{ scope: Scope.Starting }>()({
  component: () => (
    <Frame>
      <Outlet />
    </Frame>
  ),
});

// No home (the human, 12-13): "/" goes to the last mission shown, or the first of the menu. A fresh tab goes to its
// last chat before it draws (cmds/browser.tsx).
const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  // Resolve the menu's destination before replacing the old page with an empty Navigate.
  beforeLoad: async ({ context, location, preload }) => {
    if (preload) return;
    const [{ homeMission }, { pagesOf }] = await Promise.all([
      import("@/chats/start"),
      import("@/chats/pages"),
    ]);
    const scope = await context.scope.ready;
    const params = scope.resolve(homeMission)(scope.resolve(pagesOf({})).get()[0]);
    if (params) {
      throw redirect({ to: "/m/$project/$slug", params, hash: location.hash, replace: true });
    }
  },
  pendingMs: 150,
  pendingMinMs: 0,
  pendingComponent: LoadingMissions,
  component: Start,
});

// A mission's chat: its lead's chat under a line of progress. Shown, it is the chat the tab opens on next.
export const missionChat = createRoute({
  getParentRoute: () => root,
  path: "/m/$project/$slug",
  // Keep the old mission and its composer mounted until the crossfade. From another place
  // the dock already says Missions, so give it a matching frame even on a slow connection.
  get pendingMs() {
    return globalThis.document?.querySelector("[data-mission-pane]") ? Infinity : 150;
  },
  pendingMinMs: 0,
  pendingComponent: LoadingMissions,
  // Shown (entered, or another mission on the same route), not when its loader runs: a link pointed at preloads it,
  // and the click shows that match without running the loader again (shell.showMission). A scope that closed before
  // the router's commit landed (a test's end) refuses the call (Disposed): no fault; any other failure stays loud.
  onEnter: ({ context, params, pathname }) =>
    void Promise.resolve({ ...params, path: pathname })
      .then((input) => context.scope.run(shell.showMission, { input }))
      .catch((error: unknown) => {
        if (!isError(error, "Disposed")) throw error;
      }),
  onStay: ({ context, params, pathname }) =>
    void Promise.resolve({ ...params, path: pathname })
      .then((input) => context.scope.run(shell.showMission, { input }))
      .catch((error: unknown) => {
        if (!isError(error, "Disposed")) throw error;
      }),
  // The lead's chat drawn first, 600 ms at most (feed.ts firstPage, held 5 s by switchChat): a switch's crossfade
  // goes to its lines, not to an empty chat. Before the load, as each move to it runs it: a link pointed at (a preload)
  // reads no chat, and the click after it reuses that preloaded loader, but waits here all the same. The chat's code
  // and its box's reads start first, unawaited, so a move with no hover (a key, a link from elsewhere) does not start
  // them after the wait.
  beforeLoad: ({ context, params, preload }) => {
    const code = MissionChat.preload?.();
    // A reporter is resolved only by the verified Project chat picker.
    if (params.slug === "reporter") return code;
    void import("@/paseo/warm")
      .then((m) => context.scope.run(m.warmChat, { input: { agent: "", ...params } }))
      .catch(() => undefined);
    if (preload) return code;

    return import("@/paseo/feed")
      .then(async (m) => {
        const agent = await context.scope.run(m.leadOf, { input: params });
        if (!agent) return;

        const page = context.scope.resolve(m.firstPage({ agent }));
        await context.scope.run(m.switchChat, { input: { page } });
      })
      .catch(() => undefined)
      .then(() => code);
  },
  loader: ({ context }) => {
    // this Paseo's name, for the brief's Host (a far lead's host comes with its live row)
    void import("@/paseo/hosts")
      .then((m) => context.scope.run(m.loadHosts, { input: {} }))
      .catch(() => undefined);
  },
  component: () => <MissionChat {...useHeld(missionChat.useParams({ shouldThrow: false }))} />,
});

// The queue and Asks are gone (the human, 12-25: "remove the screen, keep the numbers on the projects"): an old bookmark,
// or a link in a chat or a notification, opens the missions, whose rows show what waits. Its request IDs and HQ
// fragments go.
const queue = createRoute({
  getParentRoute: () => root,
  path: "/queue",
  beforeLoad: () => {
    throw redirect({ to: "/", hash: "missions", replace: true });
  },
});

const asks = createRoute({
  getParentRoute: () => root,
  path: "/asks",
  beforeLoad: () => {
    throw redirect({ to: "/", hash: "missions", replace: true });
  },
});

// A wrapped page needs its own preload. The router can reuse a hover's loader result
// even when a lazy file failed. beforeLoad runs again on the click, and a page
// that loaded successfully has already dropped its preload.
const pending = { pendingMs: 150, pendingMinMs: 0 };

// Agents: the daemon's list, live from Mission's server.
const agents = createRoute({
  getParentRoute: () => root,
  path: "/agents",
  ...pending,
  pendingComponent: () => <LoadingPlace name="Agents" />,
  // entered, its rows keep the list's order until it opens again: a working agent does not jump (agents-order.ts)
  onEnter: ({ context }) =>
    void import("@/paseo/agents-order")
      .then((m) => context.scope.run(m.holdAgents))
      .catch(() => undefined),
  component: AgentsScreen,
});

// Workspaces: Paseo's, by project, with their labels; the screen holds their stream while it shows.
const spaces = createRoute({
  getParentRoute: () => root,
  path: "/workspaces",
  ...pending,
  pendingComponent: () => <LoadingPlace name="Workspaces" />,
  component: WorkspacesScreen,
});

// A workspace's terminals, and one terminal whole (src/paseo/terminal-screen.tsx): its workspace in the search, for the
// way back and its end.
const spaceTerminals = createRoute({
  getParentRoute: () => root,
  path: "/workspaces/$space/terminals",
  ...pending,
  pendingComponent: () => <LoadingPlace name="Terminals" />,
  beforeLoad: () => TerminalsScreen.preload?.(),
  component: () => (
    <TerminalsScreen {...useHeld(spaceTerminals.useParams({ shouldThrow: false }))} />
  ),
});

// A workspace's files (src/paseo/files-screen.tsx): a folder, and one file whole; the path in the search. The router
// reads "123" in a search as a number (JSON): a path, a host or a space id of digits is its text again.
const spaceFiles = createRoute({
  getParentRoute: () => root,
  path: "/workspaces/$space/files",
  ...pending,
  pendingComponent: () => <LoadingPlace name="Files" />,
  validateSearch: (search: Record<string, unknown>) => ({
    path:
      typeof search.path === "number"
        ? String(search.path)
        : typeof search.path === "string"
          ? search.path
          : "",
    host:
      typeof search.host === "number"
        ? String(search.host)
        : typeof search.host === "string"
          ? search.host
          : "",
  }),
  // a workspace on another host: its host is read, for the workspace's folder
  loaderDeps: ({ search }) => ({ host: search.host }),
  beforeLoad: () => FilesScreen.preload?.(),
  loader: ({ context, deps }) => {
    if (deps.host) {
      void import("@/paseo/hosts")
        .then((m) =>
          Promise.all([
            context.scope.run(m.loadHosts, { input: {} }),
            context.scope.run(m.readHost, { input: { server: deps.host } }),
          ]),
        )
        .catch(() => undefined);
    }
  },
  component: () => (
    <FilesScreen
      {...useHeld(spaceFiles.useParams({ shouldThrow: false }))}
      {...useHeld(spaceFiles.useSearch({ shouldThrow: false }))}
    />
  ),
});

/** Open full's way back (b-file-view): the chat's own place, a path in this app and never another site, and its agent. */
const wayBack = z.object({
  back: z.catch(z.optional(z.string().check(z.regex(/^\/(?![/\\])[^\x00-\x1f]*$/))), undefined),
  agent: z.catch(z.optional(z.string().check(z.minLength(1))), undefined),
});

const spaceFile = createRoute({
  getParentRoute: () => root,
  path: "/workspaces/$space/file",
  ...pending,
  pendingComponent: () => <LoadingPlace name="File" />,
  // the line to mark, when there is one (a file link's, Open full's): a whole number above 0; "12" too, as the router
  // reads a quoted number
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    path: string;
    host: string;
    line?: number | undefined;
    back?: string | undefined;
    agent?: string | undefined;
  } => ({
    // always set: the router keeps a search value its route leaves out, so a bad one would stay
    line:
      (typeof search.line === "number" || typeof search.line === "string") &&
      /^[1-9]\d*$/.test(String(search.line))
        ? Number(search.line)
        : undefined,
    path:
      typeof search.path === "number"
        ? String(search.path)
        : typeof search.path === "string"
          ? search.path
          : "",
    host:
      typeof search.host === "number"
        ? String(search.host)
        : typeof search.host === "string"
          ? search.host
          : "",
    ...wayBack.parse(search),
  }),
  loaderDeps: ({ search }) => ({ host: search.host }),
  beforeLoad: () => FileScreen.preload?.(),
  loader: ({ context, deps }) => {
    if (deps.host) {
      void import("@/paseo/hosts")
        .then((m) =>
          Promise.all([
            context.scope.run(m.loadHosts, { input: {} }),
            context.scope.run(m.readHost, { input: { server: deps.host } }),
          ]),
        )
        .catch(() => undefined);
    }
  },
  component: () => {
    const { line = 0, ...search } = useHeld(spaceFile.useSearch({ shouldThrow: false }));
    return (
      <FileScreen
        {...useHeld(spaceFile.useParams({ shouldThrow: false }))}
        {...search}
        line={line}
      />
    );
  },
});

const terminals = createRoute({
  getParentRoute: () => root,
  path: "/terminals",
  component: TermsScreen,
  pendingMs: 150,
  pendingMinMs: 0,
  pendingComponent: () => <LoadingPlace name="Terminals" />,
});

const terminal = createRoute({
  getParentRoute: () => root,
  path: "/terminals/$terminal",
  ...pending,
  pendingComponent: () => <LoadingPlace name="Terminal" />,
  // `host`: the linked host a far lead's terminal is on (mission/bugee S7), so a reload follows it there
  validateSearch: (search: Record<string, unknown>) => ({
    space:
      typeof search.space === "number"
        ? String(search.space)
        : typeof search.space === "string"
          ? search.space
          : "",
    // a host id of digits is read as a number: its text again
    ...(typeof search.host === "number"
      ? { host: String(search.host) }
      : typeof search.host === "string" && search.host !== ""
        ? { host: search.host }
        : {}),
  }),
  beforeLoad: async () => {
    await Promise.all([TermsScreen.preload?.(), TerminalScreen.preload?.()]);
  },
  component: () => (
    <TermsScreen>
      <TerminalScreen
        {...useHeld(terminal.useParams({ shouldThrow: false }))}
        {...useHeld(terminal.useSearch({ shouldThrow: false }))}
      />
    </TermsScreen>
  ),
});

// The archived agents: each visit reads them again; the page shows at once and the list fills in.
const archived = createRoute({
  getParentRoute: () => root,
  path: "/agents/archived",
  ...pending,
  pendingComponent: () => <LoadingPlace name="Archived agents" />,
  loader: ({ context }) => {
    void import("@/paseo/resume")
      .then((m) => context.scope.run(m.loadArchived, { input: { search: "" } }))
      .catch(() => undefined);
  },
  component: ArchivedScreen,
});

// One agent's chat: it follows the agent while it shows. The list gives its name.
const chat = createRoute({
  getParentRoute: () => root,
  path: "/agents/$agent",
  ...pending,
  pendingComponent: () => <LoadingPlace name="Chat" />,
  // Shown, it is the chat the tab opens on next: kept as it shows, not by its loader (a preloaded match skips it).
  onEnter: ({ context, pathname }) => void context.scope.run(shell.keepChat, { input: pathname }),
  onStay: ({ context, pathname }) => void context.scope.run(shell.keepChat, { input: pathname }),
  // Pointed at or touched, the chat reads ahead what its box shows (src/paseo/warm.ts).
  beforeLoad: () => ChatScreen.preload?.(),
  loader: ({ context, params }) => {
    void import("@/paseo/warm")
      .then((m) =>
        context.scope.run(m.warmChat, { input: { agent: params.agent, project: "", slug: "" } }),
      )
      .catch(() => undefined);
  },
  component: () => <ChatScreen {...useHeld(chat.useParams({ shouldThrow: false }))} />,
});

// The chats on no mission: their menu by project; with an agent, its chat beside it.
// Both loaders wait for the same lazy screen. Let the frame mount during that wait, with no minimum delay.
function LoadingChats() {
  return <LoadingPlace name="Chats" />;
}

const loadingChats = {
  pendingMs: 150,
  pendingMinMs: 0,
  pendingComponent: LoadingChats,
};

const chats = createRoute({
  ...loadingChats,
  getParentRoute: () => root,
  path: "/chats",
  component: ChatsScreen,
});

const chatsChat = createRoute({
  ...loadingChats,
  getParentRoute: () => root,
  path: "/chats/$agent",
  beforeLoad: () => ChatsScreen.preload?.(),
  loader: ({ context, params }) => {
    void import("@/paseo/warm")
      .then((m) =>
        context.scope.run(m.warmChat, { input: { agent: params.agent, project: "", slug: "" } }),
      )
      .catch(() => undefined);
  },
  component: () => <ChatsScreen {...useHeld(chatsChat.useParams({ shouldThrow: false }))} />,
});

// Settings: each visit reads the daemon's plugins again. The page shows at once; the list fills in.
// A host added to the daemon, whole (src/paseo/host-screen.tsx): pointed at, it reads its workspaces and agents.
const hostPage = createRoute({
  getParentRoute: () => root,
  path: "/hosts/$server",
  validateSearch: (search: Record<string, unknown>): { registration?: string } =>
    typeof search.registration === "string" || typeof search.registration === "number"
      ? { registration: String(search.registration) }
      : {},
  beforeLoad: () => HostScreen.preload?.(),
  loader: ({ context }) => {
    void import("@/paseo/hosts")
      .then((m) => context.scope.run(m.loadHosts, { input: {} }))
      .catch(() => undefined);
  },
  pendingMs: 150,
  pendingMinMs: 0,
  pendingComponent: () => <LoadingPlace name="Server" />,
  component: () => (
    <HostScreen
      {...useHeld(hostPage.useParams({ shouldThrow: false }))}
      {...useHeld(hostPage.useSearch({ shouldThrow: false }))}
    />
  ),
});

// A chat with an agent on a host: the host is set for the agent before its chat reads (src/paseo/homes.ts); the
// host's list gives the agent's name.
const hostChat = createRoute({
  getParentRoute: () => root,
  path: "/hosts/$server/a/$agent",
  ...pending,
  pendingComponent: () => <LoadingPlace name="Chat" />,
  beforeLoad: () => HostChat.preload?.(),
  loader: ({ context, params }) =>
    import("@/paseo/hosts")
      .then((m) => {
        void Promise.all([
          context.scope.run(m.loadHosts, { input: {} }),
          context.scope.run(m.readHost, { input: { server: params.server } }),
        ]).catch(() => undefined);
        return context.scope.run(chatOnHost, { input: params });
      })
      .catch(() => undefined),
  component: () => <HostChat {...useHeld(hostChat.useParams({ shouldThrow: false }))} />,
});

function LoadingAccounts() {
  return <LoadingPlace name="Accounts" />;
}

// As soon as the parent is ready TanStack looks for a pending boundary on the
// child itself. Keep the same frame there if its code is still on the way.
const waitingForAccounts = {
  pendingMs: 150,
  pendingMinMs: 0,
  pendingComponent: LoadingAccounts,
};

// Only the management routes start these reads. The overview and mission detail use their own loaders.
const accountPlaces = createRoute({
  getParentRoute: () => root,
  id: "accountPlaces",
  // A mission's beforeLoad can still be waiting before the child has its own boundary.
  ...waitingForAccounts,
  beforeLoad: ({ context }) => ({
    loadSetup: () => {
      void import("@/paseo/profiles")
        .then(({ readProfiles }) => context.scope.run(readProfiles, { input: { automatic: true } }))
        .catch(() => undefined);
      void Promise.all([import("@/paseo/engines"), import("@/paseo/harness")])
        .then(([{ readEngines }, { readHarnesses }]) =>
          Promise.all([
            context.scope.run(readEngines, { input: { automatic: true } }),
            context.scope.run(readHarnesses, { input: {} }),
          ]),
        )
        .catch(() => undefined);
    },
  }),
});

const harnesses = createRoute({
  getParentRoute: () => accountPlaces,
  path: "/harnesses",
  loader: ({ context }) => {
    context.loadSetup();
    void import("@/paseo/account-logins")
      .then(({ readLogins }) =>
        context.scope.run(readLogins, { input: { overview: true, automatic: true } }),
      )
      .catch(() => undefined);
  },
  component: HarnessesScreen,
  pendingMs: 150,
  pendingMinMs: 0,
  pendingComponent: () => <LoadingPlace name="Harnesses" />,
});

const accounts = createRoute({
  getParentRoute: () => accountPlaces,
  path: "/accounts",
  loader: ({ context }) => {
    if (!onePlace) context.loadSetup();
  },
  component: onePlace ? Outlet : AccountsScreen,
  ...waitingForAccounts,
});

const accountIndex = createRoute({
  getParentRoute: () => accounts,
  path: "/",
  loader: async ({ context }) => {
    if (!onePlace) return;
    const [{ readLogins }, { readGithub }, { readProjects }, { cloudAction }] = await Promise.all([
      import("@/paseo/account-logins"),
      import("@/paseo/github"),
      import("@/board/project-list"),
      import("@/paseo/cloudflare"),
    ]);

    void context.scope.run(cloudAction, { input: { action: "list" } }).catch(() => undefined);
    // not awaited: the page shows the list it has, and each server's rows as they come
    void context.scope.run(readProjects, { input: {} }).catch(() => undefined);
    void context.scope.run(readGithub, { input: {} }).catch(() => undefined);
    void context.scope
      .run(readLogins, { input: { overview: true, automatic: true } })
      .catch(() => undefined);
  },
  component: onePlace ? Overview : () => null,
  ...waitingForAccounts,
});

const accountsLogin = createRoute({
  getParentRoute: () => accounts,
  path: "$login",
  ...waitingForAccounts,
  loader: async ({ context, params }) => {
    if (!onePlace) return;
    if (params.login.startsWith("cloudflare:")) {
      const { cloudAction } = await import("@/paseo/cloudflare");
      void context.scope.run(cloudAction, { input: { action: "list" } }).catch(() => undefined);
      return;
    }
    if (!params.login.startsWith("@")) return context.loadSetup();

    // a GitHub login: nothing of the AI accounts; not awaited, as the list
    const [{ readGithub }, { readUses }] = await Promise.all([
      import("@/paseo/github"),
      import("@/paseo/github-acts"),
    ]);
    void context.scope.run(readGithub, { input: {} }).catch(() => undefined);
    void context.scope.run(readUses, {}).catch(() => undefined);
  },
  component: onePlace ? AccountsScreen : () => null,
});

const manageAccounts = createRoute({
  getParentRoute: () => accounts,
  path: "manage",
  ...waitingForAccounts,
  beforeLoad: () => {
    if (!onePlace) throw redirect({ to: "/accounts", replace: true });
  },
  loader: ({ context }) => context.loadSetup(),
  component: AccountsScreen,
});

const accountMission = createRoute({
  getParentRoute: () => accounts,
  path: "$project/$slug",
  ...waitingForAccounts,
  beforeLoad: () => {
    if (!onePlace) throw redirect({ to: "/accounts", replace: true });
    return Assignments.preload?.();
  },
  // not awaited: the page draws its title at once and its rows when the read comes (one-live.tsx OneMission)
  loader: ({ context, params }) => {
    const usage = import("@/paseo/mission-uses").then(({ readUses }) =>
      context.scope.run(readUses, { input: { project: params.project, mission: params.slug } }),
    );
    return { usage };
  },
  component: () => (
    <Assignments
      {...useHeld(accountMission.useParams({ shouldThrow: false }))}
      {...useHeld(accountMission.useMatch({ shouldThrow: false })).loaderData}
    />
  ),
});

// the one in the address: HarnessesScreen reads $id and draws it beside the menu
const harnessesOne = createRoute({
  getParentRoute: () => harnesses,
  path: "$id",
  component: () => null,
});

// The old address, kept for bookmarks and the home-screen app: it opens Accounts.
const engines = createRoute({
  getParentRoute: () => root,
  path: "/engines",
  beforeLoad: () => {
    throw redirect({ to: "/accounts", replace: true });
  },
});

const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  loader: ({ context }) => {
    // Warm only the code. A touch on a server reads the list, never its agents or chats.
    void HostScreen.preload?.();
    void context.scope.run(paseo.sync, {}).catch(() => undefined);
    void context.scope.run(readPush, {}).catch(() => undefined);
    // the hosts, as the daemon has them now (src/paseo/hosts.ts); its code loads with Settings, not at start
    void import("@/paseo/hosts")
      .then((m) => context.scope.run(m.loadHosts, { input: {} }))
      .catch(() => undefined);
  },
  component: SettingsScreen,
  pendingMs: 150,
  pendingMinMs: 0,
  pendingComponent: () => <LoadingPlace name="Settings" />,
});

const rolePrompts = createRoute({
  getParentRoute: () => root,
  path: "/settings/role-prompts",
  beforeLoad: () => RolePromptsScreen.preload?.(),
  pendingMs: 150,
  pendingMinMs: 0,
  pendingComponent: () => <LoadingPlace name="Settings" />,
  component: RolePromptsScreen,
});

const pluginSettings = createRoute({
  getParentRoute: () => root,
  path: "/settings/plugins/$plugin/$screen",
  beforeLoad: () => PluginSettingsScreen.preload?.(),
  pendingMs: 150,
  pendingMinMs: 0,
  pendingComponent: () => <LoadingPlace name="Settings" />,
  component: () => (
    <PluginSettingsScreen {...useHeld(pluginSettings.useParams({ shouldThrow: false }))} />
  ),
});

// A plugin's screen; its params are the search, as strings.
const pluginScreen = createRoute({
  getParentRoute: () => root,
  path: "/plugins/$plugin/$screen",
  ...pending,
  pendingComponent: () => <LoadingPlace name="Plugin" />,
  validateSearch: (search: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(search).map(([key, value]) => [key, String(value)])),
  beforeLoad: () => PluginScreen.preload?.(),
  component: () => (
    <PluginScreen
      {...useHeld(pluginScreen.useParams({ shouldThrow: false }))}
      params={useHeld(pluginScreen.useSearch({ shouldThrow: false }))}
    />
  ),
});

const tinker = createRoute({
  getParentRoute: () => root,
  path: "/tinker",
  component: () => (
    <div className="p-6">
      <h1>Tinker base</h1>
      <p>tinker-app {baseVersion}</p>
    </div>
  ),
});

export const routeTree = root.addChildren([
  index,
  missionChat,
  queue,
  asks,
  agents,
  spaces,
  spaceTerminals,
  spaceFiles,
  spaceFile,
  terminals,
  terminal,
  hostPage,
  hostChat,
  archived,
  chat,
  chats,
  chatsChat,
  engines,
  accountPlaces.addChildren([
    accounts.addChildren([accountIndex, accountsLogin, manageAccounts, accountMission]),
    harnesses.addChildren([harnessesOne]),
  ]),
  settings,
  rolePrompts,
  pluginSettings,
  pluginScreen,
  tinker,
]);

import { data, operation, resource, tag } from "@tinkered/core";
import { useData, useRun } from "@tinkered/react";
import { z } from "zod/mini";

import { board } from "@/board";
import { Button } from "@/components/ui/button";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { ChatActions, ChatBody } from "@/paseo/chat-screen";
import type { Agent } from "@/paseo/contract";
import { homes } from "@/paseo/homes";
import { TopBar } from "@/shell/top-bar";

import { PinDock } from "./pin-bar";

type Picked = Agent | "pending" | "missing" | "ambiguous" | "unverified" | "offline";

const unavailable = {
  pending: "Waiting for Project chat metadata.",
  missing: "Open a Project chat to get started.",
  offline: "Waiting for Paseo to confirm this project’s agents.",
  ambiguous: "More than one Project chat was found. Check the project’s leads.",
  unverified: "The Project chat identity could not be verified.",
};

/** Reporter identity comes from one local, unarchived, tagged lead. A closed lead still owns its chat. */
const reporters = resource({
  label: "chats.reporters",
  depends: {
    agents: agents.controller,
    reach: bridge.live.reach,
    homes: homes.controller,
    spaces: bridge.live.workspaces.where({}),
  },
  factory: ({ agents, reach, homes, spaces }) => ({
    pick: (project: string): Picked => {
      if (reach.get() !== "on") return "offline";
      const rows = agents
        .get()
        .filter(
          (one) =>
            one.labels.project === project &&
            one.labels.mission === "reporter" &&
            one.labels.role === "lead" &&
            one.reporter !== "archived",
        );

      const [one] = rows;
      if (!one) return "missing";
      if (rows.length > 1) return "ambiguous";
      if (spaces.get().some((space) => space.id === one.workspaceId && space.archiving)) {
        return "unverified";
      }
      if (Object.hasOwn(homes.get(), one.id)) return "unverified";
      if (one.reporter === "pending") return "pending";
      return one.reporter === "verified" ? one : "unverified";
    },
  }),
});

const projectName = tag<string>({ label: "chats.projectName" });

const current = resource({
  label: "chats.projectChat",
  config: { project: projectName.required },
  depends: {
    agents,
    reach: bridge.live.reach,
    homes,
    reporters,
    spaces: bridge.live.workspaces.where({}),
  },
  factory: ({ reporters }, { config }) => reporters.pick(config.project),
});

/** What the menu says of a Project chat: runs (at work or starting), idle, or not known. */
export type ChatState = "runs" | "idle" | "unknown";

/**
 * A project's Project chat, as its row in the menu shows it (menu-groups.tsx): from the same pick as its page, so the
 * two agree. Out of reach, not read yet, or not one verified chat: not known. None at all: idle (nothing runs). It only
 * reads the agents the tab holds; it never opens a chat.
 */
export const chatStates = resource({
  label: "chats.chatStates",
  depends: { reporters },
  factory: ({ reporters }) => ({
    of: (project: string): ChatState => {
      const picked = reporters.pick(project);
      if (picked === "missing") return "idle";
      if (typeof picked === "string") return "unknown";
      return picked.status === "running" || picked.status === "initializing" ? "runs" : "idle";
    },
  }),
});

/** One project's (chatStates), live: it draws again as the agents, the reach or the workspaces change. */
export const projectChatState = resource({
  label: "chats.projectChatState",
  config: { project: projectName.required },
  depends: {
    agents,
    reach: bridge.live.reach,
    homes,
    faults: bridge.live.faults,
    chatStates,
    spaces: bridge.live.workspaces.where({}),
  },
  factory: ({ chatStates, faults }, { config }): ChatState =>
    faults.get().reach?.fault === "link" ? "unknown" : chatStates.of(config.project),
});

const launches = data<Readonly<Record<string, string>>>({
  label: "chats.projectLaunches",
  initial: {},
});

/** Only an explicit click runs this. Keep the request keyed to the project even if the user moves away. */
export const openReporter = operation({
  label: "chats.openReporter",
  input: z.string(),
  depends: {
    reporters,
    run: board.api["mission.run"],
    launches: launches.controller,
    agents: agents.controller,
  },
  run: async ({ reporters, run, launches, agents }, { input: project, clock }) => {
    const key = project + "/reporter";
    const state = reporters.pick(project);
    if (launches.get()[key] === "opening") return;
    if (state !== "missing" && state !== "pending") return;

    const say = (message: string) => launches.update((old) => ({ ...old, [key]: message }));
    say("opening");

    // With labels but no verified metadata, only observe. Never start a second lead.
    if (state === "missing") {
      const result = await run
        .run({ input: { command: "reporter", project, slug: "reporter", goal: "" } })
        .catch((error: unknown) => ({
          kind: "failed" as const,
          why: error instanceof Error ? error.message : String(error),
        }));
      if (result.kind === "failed") return say(result.why);
      if (result.code !== 0) return say(result.err.trim() || "Project chat could not start.");
    }

    // The CLI prints a short id on reuse. Wait for the complete, verified identity instead.
    const late = new AbortController();
    const ready = Promise.withResolvers<string>();
    const look = () => {
      const now = reporters.pick(project);
      if (now !== "missing" && now !== "pending") ready.resolve("");
    };
    const stop = agents.watch(look);
    look();
    try {
      const timeout = clock
        .sleep(30_000, late.signal)
        .then(() => "Paseo has not confirmed the Project chat yet.")
        .catch(() => "");
      say(await Promise.race([ready.promise, timeout]));
    } finally {
      late.abort();
      stop();
    }
  },
});

export function ProjectChat({ project, menu }: { project: string; menu: React.ReactNode }) {
  const picked = useData(current({ project }));
  const launch = useRun(openReporter);
  const status = useData(launches, (all) => all[project + "/reporter"]);
  const opening = status === "opening";

  const message = (state: keyof typeof unavailable) => {
    if (opening && state !== "ambiguous") return "Opening Project chat…";
    return state === "missing" ? status || unavailable.missing : unavailable[state];
  };
  return (
    <>
      <TopBar
        back={false}
        actions={typeof picked !== "string" ? <ChatActions agent={picked.id} /> : null}
      >
        <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          {menu}
          <span className="truncate">{project} · Project chat</span>
        </h1>
      </TopBar>
      {typeof picked !== "string" ? (
        <ChatBody
          key={picked.id}
          agent={picked.id}
          dock={(work) => (
            <PinDock work={work} project={project} slug="reporter" lead={picked.id} />
          )}
        />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm">
          <p role="status">{message(picked)}</p>
          {!opening && picked === "missing" ? (
            <Button onClick={() => launch.run({ input: project })}>
              {status ? "Retry" : "Open Project chat"}
            </Button>
          ) : null}
        </div>
      )}
    </>
  );
}

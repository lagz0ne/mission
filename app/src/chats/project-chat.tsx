import { Link } from "@tanstack/react-router";
import { data, operation, resource, tag } from "@tinkered/core";
import { useData, useRun } from "@tinkered/react";
import { MessageCircle } from "lucide-react";
import { useCallback } from "react";
import { z } from "zod/mini";

import { board } from "@/board";
import { Age } from "@/board/mission-row";
import { Button } from "@/components/ui/button";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { ChatActions, ChatBody } from "@/paseo/chat-screen";
import type { Agent } from "@/paseo/contract";
import { homes } from "@/paseo/homes";
import { store } from "@/paseo/state";
import { selectedRow } from "@/shell/selected";
import { TopBar } from "@/shell/top-bar";

import { plainLine } from "./pair";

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

const launches = data<Readonly<Record<string, string>>>({
  label: "chats.projectLaunches",
  initial: {},
});

/** Only an explicit click runs this. Keep the request keyed to the project even if the user moves away. */
const openReporter = operation({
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

const preview = operation({
  label: "chats.reporterPreview",
  input: z.object({ project: z.string(), id: z.string() }),
  depends: { timeline: bridge.api["agent.timeline"], reporters, plain: plainLine },
  run: async ({ timeline, reporters, plain }, { input: { project, id } }) => {
    const picked = reporters.pick(project);
    if (typeof picked === "string" || picked.id !== id) return;
    const page = await timeline.run({ input: { agent: id, limit: 20 } }).catch(() => undefined);
    const last = page?.entries.findLast(
      ({ item }) => item.type === "assistant_message" || item.type === "user_message",
    );

    if (!last) return;
    const value: unknown = Reflect.get(last.item, "text");
    if (typeof value !== "string") return;
    return { id, at: last.timestamp, words: plain(value, last.item.type === "assistant_message") };
  },
});

/** Record a viewed version per reporter locally, without changing the daemon's attention state. */
const seen = data<Readonly<Record<string, string>>>({ label: "chats.projectSeen", initial: {} });

const mark = operation({
  label: "chats.projectRead",
  input: z.object({ id: z.string(), at: z.string() }),
  depends: { seen: seen.controller, store },
  run: ({ seen, store }, { input: { id, at } }) => {
    seen.update((old) => ({ ...old, [id]: at }));
    store.setItem("mission.reporter.read." + id, at);
  },
});

const readAt = resource({
  label: "chats.projectReadAt",
  config: { id: projectName.required },
  depends: { seen, store },
  factory: ({ seen, store }, { config }) =>
    seen[config.id] ?? store.getItem("mission.reporter.read." + config.id),
});

function Latest({ project, agent }: { project: string; agent: Agent }) {
  const read = useRun(preview);
  const viewed = useData(readAt({ id: agent.id }));
  const load = useCallback(
    (node: HTMLElement | null) => {
      if (node) read.run({ input: { project, id: agent.id } });
      // eslint-disable-next-line react-hooks/exhaustive-deps -- once per agent update
    },
    [project, agent.id, agent.updatedAt],
  );

  const last = read.data;
  const at = last?.at && Number.isFinite(Date.parse(last.at)) ? last.at : agent.updatedAt;
  return (
    <>
      {agent.attention && viewed !== agent.updatedAt ? (
        <span
          aria-label="Unread"
          role="img"
          className="size-1.5 shrink-0 rounded-full bg-primary"
        />
      ) : null}
      <span ref={load} className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        {last?.words}
      </span>
      <Age at={at} />
    </>
  );
}

export function ProjectChatRow({ project }: { project: string }) {
  const picked = useData(current({ project }));
  const launch = useRun(openReporter);
  return (
    <li data-project-chat={project} className={`border-b hover:bg-muted/60 ${selectedRow}`}>
      <Link
        to="/m/$project/$slug"
        params={{ project, slug: "reporter" }}
        preload={false}
        aria-label={`Project chat for ${project}`}
        className="flex min-h-10 items-center gap-2 px-4 py-2 text-sm"
        onClick={(event) => {
          if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
            return;
          }
          launch.run({ input: project });
        }}
      >
        <MessageCircle aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        Project chat
        {typeof picked === "string" ? null : (
          <Latest key={picked.id} project={project} agent={picked} />
        )}
      </Link>
    </li>
  );
}

function OpenChat({ agent }: { agent: Agent }) {
  const viewed = useRun(mark);
  const show = useCallback(
    (node: HTMLElement | null) => {
      if (node && !document.hidden) viewed.run({ input: { id: agent.id, at: agent.updatedAt } });
      // eslint-disable-next-line react-hooks/exhaustive-deps -- a newly viewed version
    },
    [agent.id, agent.updatedAt],
  );
  return (
    <>
      <span ref={show} hidden />
      <ChatBody agent={agent.id} />
    </>
  );
}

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
        <OpenChat key={picked.id} agent={picked} />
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

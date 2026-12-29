import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "@/board";
import type { Mission } from "@/board/contract";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import type { Agent } from "@/paseo/contract";
import { type DoerOfInput, doerOf } from "@/paseo/doer-of";
import type { FarLead } from "@/paseo/far";

// Q84 B: open doers are rows in the Chats page, among the ordinary chats of their project, newest first. A row keeps
// the mission key above its short work title, and its own state, age and linked host. Only a doer waiting for the human
// is red; a doer waiting for the lead is its own quiet state. Several idle doers of one mission fold to one "2 idle"
// row that opens to choose one.

/** One open doer, with the host it runs on and the state its row shows. */
export type ChatDoer = {
  agent: Agent;
  /** "" here; a linked host's server id there. */
  server: string;
  /** The linked host's readable name; "" here. */
  host: string;
  /** The mission key, "<project>/<slug>". */
  key: string;
  project: string;
  /** The short work title: its held now leg's line, else the mission's current line. */
  title: string;
  state: "waiting-you" | "waiting-lead" | "working" | "error" | "other";
  label: string;
  /** Its change time, for the newest-first mix with ordinary chats. */
  at: string;
};

/** One row in a project's Chats list: an ordinary chat, one open doer, or the folded idle doers of one mission. */
export type ChatEntry =
  | { kind: "chat"; id: string; project: string; at: string; chat: Agent }
  | { kind: "doer"; id: string; project: string; at: string; doer: ChatDoer }
  | {
      kind: "idle";
      id: string;
      project: string;
      at: string;
      key: string;
      title: string;
      host: string;
      doers: readonly ChatDoer[];
    };

/** A project's mixed Chats rows. */
export type MixedChatGroup = { project: string; entries: readonly ChatEntry[] };

const missions = board.live.missions.where({});

/** Text and state helpers for doer rows: the short title, host name and state words. */
const doerFormat = resource({
  label: "chats.threads.doerFormat",
  factory: () => {
    const titleOf = (mission: Mission, doer: Agent): string => {
      const by = `paseo-${doer.id.slice(0, 7)}`;
      const nowLegNames = new Set(
        mission.legs.filter((one) => one.state === "now").map((one) => one.leg),
      );
      const streams = mission.open ?? [];
      const heldStream = streams
        .filter((one) => one.by.split("@")[0] === by && nowLegNames.has(one.leg))
        .toSorted((a, b) => b.at.localeCompare(a.at))[0];
      const held = heldStream
        ? mission.legs.find((one) => one.leg === heldStream.leg)
        : undefined;
      const now = mission.legs.find((one) => one.state === "now");
      const last = mission.legs.findLast((one) => one.state !== "cut");
      const legTitles = [held, now, last].flatMap((leg) =>
        leg ? [leg.text, leg.leg] : [],
      );
      const candidates = [
        ...legTitles,
        mission.focus.text,
        mission.focus.leg,
        doer.title.replace(/^(?:d|r):\s*/, ""),
        mission.slug,
      ];

      for (const value of candidates) {
        if (!value) continue;

        for (const line of value.split(/\r?\n/)) {
          const one = line.replace(/\s+/g, " ").trim();
          if (one !== "") return one;
        }
      }

      return mission.slug;
    };
    const hostOf = (server: string, agent: Agent, far: readonly FarLead[]): string => {
      if (server === "") return "";

      const row = far.find((one) => one.server === server && one.agent.id === agent.id);
      return row?.host || server;
    };

    const statusStates: Record<string, Pick<ChatDoer, "state" | "label">> = {
      running: { state: "working", label: "Working" },
      initializing: { state: "working", label: "Starting" },
      idle: { state: "waiting-lead", label: "Waiting for the lead" },
      error: { state: "error", label: "Error" },
    };

    const stateOf = (agent: Agent): Pick<ChatDoer, "state" | "label"> => {
      const waits = (agent.asks?.length ?? 0) > 0 || agent.terminal != null;
      if (waits) return { state: "waiting-you", label: "Waiting for you" };

      return statusStates[agent.status] ?? { state: "other", label: agent.status || "Unknown" };
    };

    return { titleOf, hostOf, stateOf };
  },
});

/** The open doers of active missions, here and on linked hosts, one row per agent and host. */
export const chatDoers = resource({
  label: "chats.threads.doers",
  config: {},
  depends: {
    local: agents,
    far: bridge.live.farDoers.where({}),
    rows: missions,
    state: board.live.status(missions),
    reach: bridge.live.reach,
    pick: doerOf,
    format: doerFormat,
  },
  factory: ({ local, far, rows, state, reach, pick, format }): readonly ChatDoer[] => {
    const rowsOfMission = (
      mission: Mission,
      farRows: readonly FarLead[],
      reachNow: DoerOfInput["reach"],
    ): ChatDoer[] => {
      const cards = pick.list({
        project: mission.project,
        slug: mission.slug,
        agents: local,
        far: farRows,
        reach: reachNow,
      });
      const rows: ChatDoer[] = [];
      for (const { agent, server, stale } of cards) {
        if (stale || agent.status === "closed") continue;

        rows.push({
          agent,
          server,
          host: format.hostOf(server, agent, farRows),
          key: `${mission.project}/${mission.slug}`,
          project: mission.project,
          title: format.titleOf(mission, agent),
          ...format.stateOf(agent),
          at: agent.updatedAt,
        });
      }

      return rows;
    };

    // The board not read yet: no mission is known open, so no doer row yet.
    if (!["ready", "fault"].includes(state.get()?.status ?? "")) return [];

    const farRows = far.get();
    const reachNow = reach.get();
    const open = rows.get().filter((one) => !one.retired && one.slug !== "reporter");
    const found = open.flatMap((mission) => rowsOfMission(mission, farRows, reachNow));

    return found.toSorted(
      (a, b) =>
        b.at.localeCompare(a.at) ||
        a.key.localeCompare(b.key) ||
        a.agent.id.localeCompare(b.agent.id) ||
        a.server.localeCompare(b.server),
    );
  },
});

/** Which folded idle groups are open, by mission key; a reorder or removal keeps the same entry. */
export const idleDoersOpen = data<Readonly<Record<string, boolean>>>({
  label: "chats.threads.idleOpen",
  initial: {},
});

/** Fold or open one mission's idle doers, by its stable mission key. */
export const toggleIdleDoers = operation({
  label: "chats.threads.toggleIdle",
  input: z.object({ key: z.string() }),
  depends: { open: idleDoersOpen.controller },
  run: ({ open }, { input: { key } }) => {
    const all = open.get();
    const next = { ...all };
    if (next[key]) delete next[key];
    else next[key] = true;
    open.set(next);
    return next[key] === true;
  },
});

/** One mission's doer entries: active doers direct, several idle doers folded, one idle doer direct. */
const doerEntries = resource({
  label: "chats.threads.doerEntries",
  factory: () => (key: string, list: readonly ChatDoer[]): ChatEntry[] => {
    const project = list[0]?.project ?? "";
    const newestFirst = list.toSorted(
      (a, b) =>
        b.at.localeCompare(a.at) ||
        a.agent.id.localeCompare(b.agent.id) ||
        a.server.localeCompare(b.server),
    );
    const idle = newestFirst.filter((one) => one.state === "waiting-lead");
    const active = newestFirst.filter((one) => one.state !== "waiting-lead");
    const entries: ChatEntry[] = active.map((one) => ({
      kind: "doer",
      id: `doer:${one.server}:${one.agent.id}`,
      project,
      at: one.at,
      doer: one,
    }));

    const firstIdle = idle[0];
    if (!firstIdle) return entries;

    if (idle.length === 1) {
      entries.push({
        kind: "doer",
        id: `doer:${firstIdle.server}:${firstIdle.agent.id}`,
        project,
        at: firstIdle.at,
        doer: firstIdle,
      });
      return entries;
    }

    const firstHost = firstIdle.host;
    const host = firstHost !== "" && idle.every((one) => one.host === firstHost) ? firstHost : "";
    entries.push({
      kind: "idle",
      id: `idle:${key}`,
      project,
      at: firstIdle.at,
      key,
      title: firstIdle.title,
      host,
      doers: idle,
    });

    return entries;
  },
});

/**
 * The Chats rows by project: ordinary chats stay newest made first and never jump when they talk; doers mix in by their
 * change time, newest first. Several idle doers of one mission become one folded entry; a single one stays direct.
 */
export const mixChats = resource({
  label: "chats.threads.mixed",
  depends: { entriesOf: doerEntries },
  factory: ({ entriesOf }) => {
    return (
      sources: readonly { project: string; chats: readonly Agent[] }[],
      doers: readonly ChatDoer[],
    ): MixedChatGroup[] => {
      const projects = new Map<string, ChatEntry[]>();
      const add = (entry: ChatEntry) => {
        const list = projects.get(entry.project) ?? [];
        list.push(entry);
        projects.set(entry.project, list);
      };
      for (const group of sources) {
        for (const chat of group.chats) {
          add({
            kind: "chat",
            id: `chat:${chat.id}`,
            project: group.project,
            at: chat.createdAt,
            chat,
          });
        }
      }

      const byMission = new Map<string, ChatDoer[]>();
      for (const one of doers) {
        const list = byMission.get(one.key) ?? [];
        list.push(one);
        byMission.set(one.key, list);
      }
      for (const [key, list] of byMission) {
        for (const entry of entriesOf(key, list)) add(entry);
      }

      return [...projects.keys()]
        .sort((a, b) => Number(a === "") - Number(b === "") || a.localeCompare(b))
        .map((project) => ({
          project,
          entries: (projects.get(project) ?? []).toSorted(
            (a, b) =>
              (Number.isNaN(Date.parse(b.at)) ? 0 : Date.parse(b.at)) -
                (Number.isNaN(Date.parse(a.at)) ? 0 : Date.parse(a.at)) ||
              a.id.localeCompare(b.id),
          ),
        }));
    };
  },
});

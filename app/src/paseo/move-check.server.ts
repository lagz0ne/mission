import { execFile } from "node:child_process";

import { workToolsOf } from "@repo/server/core/config.ts";
import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { missions } from "@/board/contract";
import { configOf, env } from "@/board/page.server";

import { printOf } from "./account-book.server";
import { keptLoad } from "./account-live.server";
import { agents, daemonReach, paseoApi } from "./contract";
import { farDoers, farLeads, farReach } from "./far";
import { leadOf } from "./lead-of";
import {
  missionKey,
  moveRequest,
  profileName,
  type MoveLogin,
  type MoveReply,
  type MoveRow,
} from "./move-contract";
import { serverNames } from "./server-names";

const sentence = z.string().check(z.minLength(1), z.maxLength(512), z.regex(/^\S[^\r\n]*$/));

const moveAnswer = z
  .object({
    version: z.literal(1),
    mission: missionKey,
    part: z.literal("lead"),
    from: z.string(),
    to: z.string(),
    canMove: z.boolean(),
    since: z.iso.datetime(),
    checkId: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
    checks: z
      .array(
        z.object({ code: z.string().check(z.minLength(1)), ok: z.boolean(), message: sentence }),
      )
      .check(z.minLength(1)),
    stays: z
      .array(z.object({ kind: z.literal("workspace"), name: sentence, why: sentence }))
      .check(z.length(1)),
  })
  .check(
    z.refine(({ checks, canMove, from, to }) => {
      // A refusal may come before either profile lookup. A yes covers all three checks.
      if (checks.at(-1)?.ok !== canMove || checks.slice(0, -1).some((row) => !row.ok)) return false;
      if (!canMove) return true;
      return Boolean(from && to && checks.map((row) => row.code).join() === "agent,model,account");
    }),
  );

// The board and Paseo mirrors already belong to this server. Never run an Accounts scan to open Move.
export const moveRoster = resource({
  label: "move.roster",
  depends: {
    missions: missions.controller,
    agents: agents.controller,
    far: farLeads.controller,
    doers: farDoers.controller,
    hosts: farReach.controller,
    reach: daemonReach.controller,
    leadOf,
    serverNames,
    keptLoad,
    printOf,
    configOf,
  },
  factory: (d) => async (): Promise<MoveRow[]> => {
    const book = await d.keptLoad.run();
    const readTools = () => workToolsOf(d.configOf.run().raw?.workTools).workTools ?? {};
    const tools = readTools();
    const toolsOf = (project: string) => (tools[project] ?? []).map((one) => one.name);

    const here = d.agents.get(),
      far = d.far.get();

    const machines = book.servers.map(({ server, name, list }) => ({
      server,
      name,
      list: list
        .filter(
          (one) =>
            one.place.server === server &&
            one.kind === "subscription" &&
            one.live &&
            one.named &&
            profileName.safeParse(one.place.provider).success,
        )
        .map(({ place, room, key, harness }) => {
          const vendor = () =>
            harness === "claude" ? "Claude" : harness === "codex" ? "Codex" : harness;
          const login: MoveLogin = {
            profile: place.provider,
            mark: d.printOf.run({ input: { prefix: "move", secret: key } }),
            name: place.signInLabel || place.profileLabel || place.provider,
          };
          if (
            room.source === "usage" &&
            !room.failed &&
            room.left !== null &&
            Number.isFinite(Date.parse(room.at))
          ) {
            login.room = { left: room.left, at: room.at };
          }
          return { place, key, harness, login, vendor: vendor() };
        }),
    }));

    const rows: MoveRow[] = [];
    const reachOf = (server: string, stale: boolean) => {
      const status = server ? (stale ? "out" : "on") : d.reach.get();
      return status === "unknown" ? undefined : status === "on" ? "Reachable" : "Out of reach";
    };

    const leads = ({ project, slug, host }: { project: string; slug: string; host?: string }) => {
      const pick = d.leadOf.of({
        project,
        slug,
        host,
        hosts: d.hosts.get(),
        reach: d.reach.get(),
        agents: here,
        far,
      });
      if (pick.kind !== "one" || pick.lead.agent.status === "closed") return null;

      const { agent, server } = pick.lead;
      const machine = machines.find((one) => one.server === (server || book.home));
      if (!machine?.server) return null;
      const crew = server
        ? d.doers
            .get()
            .filter((one) => one.server === server)
            .map((one) => one.agent)
        : here;
      return { machine, agent, crew, linked: !!server, reach: reachOf(server, pick.lead.stale) };
    };

    for (const { project, slug, host } of d.missions.get()) {
      const mission = project + "/" + slug;
      if (!missionKey.safeParse(mission).success) continue;
      const lead = leads({ project, slug, host });
      if (!lead) continue;
      const { machine, agent, crew } = lead;
      const { server, list } = machine;

      const current = list.find((one) => one.place.provider === agent.provider);
      if (!current) continue;
      const choices = list
        .filter(
          (one) =>
            one.harness === current.harness &&
            one.place.enabled &&
            one.key !== current.key &&
            one.place.provider !== agent.provider,
        )
        .map((one) => one.login);
      if (!choices.length) continue;

      const doers = crew.flatMap((one) => {
        if (
          one.labels.role !== "doer" ||
          one.labels.project !== project ||
          one.labels.mission !== slug ||
          one.status === "closed"
        ) {
          return [];
        }
        const account = list.find((row) => row.place.provider === one.provider);
        return account ? [{ vendor: account.vendor, login: account.login, model: one.model }] : [];
      });

      rows.push({
        mission,
        server,
        agent: agent.id,
        machine: d.serverNames.label(book, server, machine.name),
        linked: lead.linked,
        reach: lead.reach,
        vendor: current.vendor,
        model: agent.model,
        current: current.login,
        choices,
        doers,
        tools: toolsOf(project),
      });
    }
    return rows;
  },
});

// With no key the command returns its own usage before it opens a mission. An older binary
// knows neither the usage nor the read-only telemetry exemption, so disable telemetry for both.
const usage = "Use mission move <project/slug> --part lead --to <profile> --check [--json].";

export const moveRead = operation({
  label: "move.read",
  input: paseoApi["move.read"].input,
  depends: { env, moveRoster },
  run: async ({ env, moveRoster }, { input, clock }): Promise<MoveReply> => {
    const allowed = () => env.APP_ONE_PLACE === "1" && moveRequest.safeParse(input).success;
    if (!allowed()) return null;

    try {
      const run = async (args: string[]) => {
        const path = (env.PATH ?? "") + ":" + (env.HOME ?? "") + "/.local/bin";
        const bin = env.APP_MISSION_BIN || Bun.which("mission", { PATH: path });
        if (!bin) return null;

        return new Promise<string | null>((resolve) => {
          execFile(
            bin,
            ["move", ...args],
            {
              env: {
                ...env,
                MISSION_HUMAN: "1",
                PASEO_AGENT_ID: undefined,
                MISSION_TELEMETRY: "off",
              },
              timeout: 12000,
              killSignal: "SIGKILL",
              maxBuffer: 16384,
              encoding: "utf8",
            },
            (error, out, err) => {
              if (!error) return resolve(out);
              if (error.code === 2 && err.trim() === usage) return resolve(usage);
              // An older Mission prints its general usage for an unknown command.
              const missing = () =>
                error.code === "ENOENT" ||
                (error.code === 1 && err.startsWith("mission: usage: mission ")) ||
                (error.code === 2 && err.trim() === "Unknown command");
              resolve(missing() ? null : "");
            },
          );
        });
      };

      if (input.kind === "list") {
        if ((await run(["--check"])) !== usage) return null;
        return { kind: "list", rows: await moveRoster() };
      }

      const { mission, part, server, agent, from, to, fromMark, toMark } = input;
      const selected = async () =>
        (await moveRoster()).find(
          (row) =>
            row.mission === mission &&
            row.server === server &&
            row.agent === agent &&
            row.current.profile === from &&
            row.current.mark === fromMark &&
            row.choices.some((one) => one.profile === to && one.mark === toMark),
        );

      const before = await selected();
      if (!before) return null;

      const start = clock.currentTimeMillis();
      const text = await run([mission, "--part", part, "--to", to, "--check", "--json"]);
      if (text === null) return { kind: "unsupported" };
      const answer = moveAnswer.parse(JSON.parse(text));
      const after = await selected();
      const since = Date.parse(answer.since);
      // Early refusals can precede host lookup. A yes always names the workspace class.
      const sameMachine = () => {
        const workspace = before.linked ? "Linked machine" : "This machine";
        return (
          after?.linked === before.linked &&
          (!answer.canMove || answer.stays[0]?.name === workspace)
        );
      };
      const fresh = () => since >= start - 2000 && since <= clock.currentTimeMillis() + 2000;
      const matches = () =>
        sameMachine() &&
        fresh() &&
        answer.mission === mission &&
        (!answer.from || answer.from === from) &&
        (!answer.to || answer.to === to);
      if (!matches()) return { kind: "unanswered" };
      return { kind: "check", answer };
    } catch {
      return { kind: "unanswered" };
    }
  },
});

import { workToolsOf } from "@repo/server/core/config.ts";
import { operation } from "@tinkered/core";

import { configOf } from "@/board/page.server";

import { UNPAID } from "./account-contract";
import { accountScan } from "./account-live.server";
import { paseoApi, type MissionUses } from "./contract";
import { daemonEnv } from "./own.server";

type Scan = Awaited<ReturnType<typeof accountScan.run>>;

const unavailable = operation({
  label: "missions.uses.unavailable",
  run: (_, { input: { book, directory } }: { input: Scan }) => {
    const names = book.servers.filter((one) => one.note).map((one) => one.name);
    if (!directory) return [...names, "Server list unavailable"];

    for (const host of directory.hosts) {
      if (host.enabled && (!host.serverId || host.status !== "online")) {
        names.push(host.label || host.serverId || "Unknown server");
      }
    }
    return names;
  },
});

// A project tool account is a requirement. A local service login cannot prove which mission uses it.
const assignments = operation({
  label: "missions.uses.agents",
  run: (_, { input }: { input: { scan: Scan; project: string; mission?: string } }) => {
    const { project, mission, scan } = input;
    const groups = new Map<string, MissionUses["missions"][number]["agents"]>();
    const selected = (labels: Record<string, string>) =>
      labels.project === project && (!mission || labels.mission === mission);
    const append = ({ place, agents, harness }: Scan["placed"][number]) => {
      const { server, serverName, provider } = place;
      const login = scan.book.logins.find((one) =>
        one.places.some((p) => p.server === server && p.provider === provider),
      );
      const name = () =>
        login?.places.find((one) => one.signInLabel)?.signInLabel ||
        (login?.kind !== "subscription" && login?.name) ||
        null;
      const room = login?.room;
      const tokenEnded = () => login?.kind === "token" && room?.failed?.why === UNPAID;

      const balance = () =>
        room && (room.source !== "none" || tokenEnded())
          ? {
              left: room.left,
              at: room.at,
              failed: Boolean(room.failed),
              ...(room.failed?.why === UNPAID ? { unpaid: true as const } : {}),
              resetsAt: room.resetsAt,
              ...(room.of ? { of: room.of } : {}),
            }
          : null;
      // Closed generations can remain unarchived.
      const active = agents.filter(
        (agent) => agent.status !== "closed" && selected(agent.labels ?? {}),
      );
      active.forEach((agent) => {
        const labels = agent.labels ?? {};
        const { role, mission: slug } = labels;
        if (!slug || (role !== "lead" && role !== "doer")) return;

        // A linked daemon can also mirror a local agent.
        const list = groups.get(slug) ?? [];
        if (list.some((one) => one.id === agent.id && one.role === role)) return;
        list.push({
          role,
          id: agent.id,
          server,
          serverName,
          service: harness,
          login: name(),
          model: agent.model ?? null,
          room: balance(),
          running: agent.status === "running",
        });
        groups.set(slug, list);
      });
    };

    scan.placed.forEach(append);
    return [...groups].map(([mission, agents]) => ({ mission, agents }));
  },
});

export const missionUses = operation({
  label: "missions.uses",
  input: paseoApi["missions.uses"].input,
  depends: { env: daemonEnv, accountScan, unavailable, assignments, configOf },
  run: async (
    { env, accountScan, unavailable, assignments, configOf },
    { input },
  ): Promise<MissionUses> => {
    const empty = { project: input.project, missions: [], unreachable: [], tools: [] };
    if (env.APP_ONE_PLACE !== "1") return { ...empty, error: "Off" };
    try {
      const scan = await accountScan.run({ input: {} });
      const { raw } = configOf.run();
      const tools = workToolsOf(raw?.workTools).workTools?.[input.project] ?? [];
      const missions = assignments.run({ input: { scan, ...input } });

      return {
        project: input.project,
        missions,
        unreachable: unavailable.run({ input: scan }),
        tools: tools.map(({ name, account }) => (account ? { name, account } : { name })),
        error: raw ? "" : "Project settings unavailable.",
      };
    } catch {
      return { ...empty, error: "Could not read mission assignments." };
    }
  },
});

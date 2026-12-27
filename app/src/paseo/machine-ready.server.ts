import { execFile } from "node:child_process";

import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { env, whereOf } from "@/board/page.server";

import { link } from "./bridge.server";
import { paseoApi, type ReadyReply } from "./contract";

const directory = z.object({
  hosts: z.array(
    z.object({
      serverId: z.nullish(z.string()),
      status: z.string(),
      enabled: z.optional(z.boolean()),
    }),
  ),
});

const row = z.object({
  project: z.string(),
  machine: z.string(),
  at: z.iso.datetime(),
  kind: z.enum(["git", "paseo", "room", "tool", "env", "secret", "signin"]),
  name: z.string(),
  state: z.enum(["ready", "missing", "unknown"]),
  says: z.string().check(z.minLength(1)),
});

// Do not forward command output. In particular Git, Paseo and provider errors can
// include arbitrary diagnostics, and a project can put a value in place of a name.
const sentence = resource({
  label: "ready.sentence",
  factory: () => (item: z.infer<typeof row>) => {
    const { kind, name, says } = item;
    const identifier = /^(?!gh[a-z]_|github_pat_|sk-|eyJ|[a-f0-9]{32})[\w.+-]{1,64}$/i;
    const named = name.split(" or ").every((word) => identifier.test(word));
    const fallback = () => {
      if (item.state === "unknown") return "Not known: " + (named ? kind + " " + name : kind) + ".";
      if (!named) return (kind === "env" ? "An " : "A ") + kind + " is missing.";
      return "The " + kind + " " + name + " is not there.";
    };
    if (!named) return fallback();

    const safe = () => {
      if (kind === "secret") return says === "The secret " + name + " is not there.";
      if (kind === "env") return says === "The env value " + name + " is not there.";
      if (kind === "tool") {
        return (
          says.startsWith(name) &&
          /^(?: [\d.]+)? is needed, (?:it is not there|[\d.]+ is there|and the one there does not say its version)\.$/.test(
            says.slice(name.length),
          )
        );
      }
      if (
        kind === "signin" &&
        /^Not signed in: (?:gh|claude|codex) (?:has no sign-in|is not there)(?:; (?:gh|claude|codex) (?:has no sign-in|is not there))*\.$/.test(
          says,
        )
      ) {
        return true;
      }
      if (says === "Its clone has no remote: git remote add origin <url> in it.") return true;

      // A diagnostic after a colon can quote a command, a path or a value.
      return !/[^a-zA-Z0-9 .,?'()-]|\b(?:works?|bearer|token|password|value|secret|key)\b|[\w-]{24}/i.test(
        says,
      );
    };
    if (
      says === "The look at it gave no answer." ||
      says === "The look ended before it came to this."
    ) {
      return says;
    }
    if (kind === "paseo") {
      // A connection failure can be an arbitrary message from the transport.
      return says === "Mission's Paseo there gives no answer." ? says : fallback();
    }
    return safe() ? says : fallback();
  },
});

export const readyRead = operation({
  label: "ready.read",
  input: paseoApi["ready.read"].input,
  depends: { env, link, whereOf, sentence },
  run: async (
    { env, link, whereOf, sentence },
    { input: { project, host } },
  ): Promise<ReadyReply> => {
    const machine = host || "here";
    const listed = async () => {
      if (
        !/^[a-z0-9][a-z0-9._-]*$/i.test(project) ||
        !Object.hasOwn(whereOf.run().projects, project)
      ) {
        return false;
      }
      if (!host) return true;
      if (env.APP_FAR_DOER !== "1" || /^(?:-|here$|all$)/.test(host)) return false;
      const { hosts } = directory.parse(await link.hosts());
      return hosts.some(
        (one) => one.serverId === host && one.status === "online" && one.enabled !== false,
      );
    };
    const ask = async (): Promise<ReadyReply> => {
      const command = () => {
        const path = (env.PATH ?? "") + ":" + (env.HOME ?? "") + "/.local/bin";
        return env.APP_MISSION_BIN || Bun.which("mission", { PATH: path });
      };
      const bin = command();
      if (!bin) return "unsupported";

      const result = await new Promise<
        { code: number; out: string } | "unsupported" | "unanswered"
      >((resolve) => {
        execFile(
          bin,
          ["ready", project, "--host", machine, "--json"],
          {
            env: {
              ...env,
              MISSION_HUMAN: "1",
              PASEO_AGENT_ID: undefined,
              MISSION_TELEMETRY: "off",
            },
            encoding: "utf8",
            timeout: 90000,
            killSignal: "SIGKILL",
            maxBuffer: 128 * 1024,
          },
          (error, out, err) => {
            if (!error) return resolve({ code: 0, out });
            if (
              error.code === "ENOENT" ||
              err.startsWith("mission: usage: mission ") ||
              err.trim() === "Unknown command"
            ) {
              return resolve("unsupported");
            }
            if (error.code === 1 || error.code === 2) return resolve({ code: error.code, out });
            resolve("unanswered");
          },
        );
      });

      if (typeof result === "string") return result;
      const rows = result.out
        .trim()
        .split("\n")
        .map((line) => row.parse(JSON.parse(line)));
      if (rows.some((one) => one.project !== project || one.machine !== machine)) {
        return "unanswered";
      }
      const missing = rows.filter((one) => one.state === "missing");
      const unknown = rows.filter((one) => one.state === "unknown");
      const code = missing.length ? 1 : unknown.length ? 2 : 0;
      return code === result.code ? [...missing, ...unknown].map(sentence) : "unanswered";
    };
    try {
      if (!(await listed())) return "unanswered";
      return await ask();
    } catch {
      return "unanswered";
    }
  },
});

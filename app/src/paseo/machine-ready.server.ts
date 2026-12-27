import { execFile } from "node:child_process";

import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import type { Ran } from "@/board/contract";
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

const kinds = z.enum(["git", "paseo", "room", "tool", "env", "secret", "key", "fill", "signin"]);

const row = z.object({
  project: z.string(),
  machine: z.string(),
  at: z.iso.datetime(),
  kind: kinds,
  name: z.string(),
  state: z.enum(["ready", "missing", "unknown"]),
  says: z.string().check(z.minLength(1)),
});

// Do not forward command output. In particular Git, Paseo and provider errors can
// include arbitrary diagnostics, and a project can put a value in place of a name.
const sentence = resource({
  label: "ready.sentence",
  factory: () => (item: Pick<z.infer<typeof row>, "kind" | "name" | "state" | "says">) => {
    const { kind, name, says } = item;
    const identifier =
      /^(?!gh[a-z]_|github_pat_|sk[-_]|pk_|rk_|xox|AKIA|ASIA|eyJ|glpat-|npm_|pypi-|hf_|AIza|SG\.|sq0|whsec_)(?!.*[a-z0-9]{24})[\w.+-]{1,64}$/i;
    const named = name.split(" or ").every((word) => identifier.test(word));
    const fallback = () => {
      if (kind === "fill") {
        return "Mission couldn’t confirm this server is assigned to the project.";
      }
      if (item.state === "unknown") return "Not known: " + (named ? kind + " " + name : kind) + ".";
      if (!named) return (kind === "env" ? "An " : "A ") + kind + " is missing.";
      return "The " + kind + " " + name + " is not there.";
    };
    // The sender's explanation can include private details and a command line.
    if (!named || ["fill", "key"].includes(kind)) return fallback();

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

// readyGate is a preflight refusal only with its entire envelope and every
// readyLine intact. An automatic pick can pass over a host and still succeed.
export const gateReply = resource({
  label: "ready.gateReply",
  depends: { sentence },
  factory: ({ sentence }) => {
    const problem = (line: string) => {
      const match = /^  (missing|unknown) (\w+) (\S+(?: or \S+)*) +(.+)$/.exec(line);
      if (!match) return;
      const [, state, kind, name, says] = match;
      const read = kinds.safeParse(kind);
      if (!read.success || !state || !name || !says) return;

      if (line !== "  " + state.padEnd(8) + (kind + " " + name).padEnd(16) + " " + says) return;
      return {
        kind: read.data,
        name,
        says,
        state: state === "missing" ? "missing" : "unknown",
      } as const;
    };

    // A machine assigned to one project has a different refusal, even with --anyway.
    const refusal = (lines: string[], project: string, host: string) => {
      const end = lines.pop();
      const rows = lines.map(problem);
      const items = rows.filter((one) => one !== undefined);
      if (!items.length || items.length !== rows.length) return;

      const firm = items.filter((one) => one.kind === "fill");
      const prefix = "Nothing says that this machine is for " + project + ": ";
      if (firm.some((one) => one.name !== "sender" || !one.says.startsWith(prefix))) {
        return;
      }
      const tail = firm.length
        ? "--anyway does not go past this: a machine with a fill is for the one project that the human's table names"
        : "To go on all the same (the human only): --anyway";
      if (end !== "Every line: mission ready " + project + " --host " + host + ". " + tail) return;

      const missing = items.filter((one) => one.state === "missing");
      const unknown = items.filter((one) => one.state === "unknown");
      return [...missing, ...unknown].map(sentence);
    };

    const details = (err: string, project: string, host: string) => {
      const lines = err.replace(/\r?\n$/, "").split(/\r?\n/);
      // server/ready.ts emits at most one workspace warning. Its reason is
      // one line (tidy, up to 200 characters) and must never reach the page.
      const workspace = () => {
        const line = lines[0] ?? "";
        const prefix = "host " + host + ": ";
        if (!line.startsWith(prefix)) return false;
        const text = line.slice(prefix.length);
        return (
          /^A hidden workspace, "mission ready", was asked for and did not come \(.{0,200}\): when it is there, archive it in that Paseo\.$/.test(
            text,
          ) ||
          /^The hidden workspace \S+ of this look could not be taken away \(.{0,200}\): archive it in that Paseo\.$/.test(
            text,
          )
        );
      };
      if (workspace()) lines.shift();
      if (
        lines.shift() !==
        "mission: host " + host + " is not ready for " + project + ", so nothing was changed:"
      ) {
        return;
      }
      return refusal(lines, project, host);
    };

    const diagnostic =
      /is not ready for |Every line: mission ready |^  (?:missing|unknown) |hidden workspace.*archive it in that Paseo/m;
    const start = (err: string, project: string) => {
      // Start uses the ledger pin. No draft is unlocked here.
      const text = err.replace(/^host: [^\r\n]+ \(pinned\)\r?\n/, "");
      const pin = /^mission: host (.+) is not ready for /m.exec(text)?.[1];
      return pin ? details(text, project, pin) : undefined;
    };
    return (
      input: { project: string; command: string; host?: string; least?: boolean },
      result: Ran,
      limit: number,
    ): Ran => {
      const { command, project, host } = input;
      if (!["new", "start"].includes(command)) return result;
      const uncertain = () => ({
        kind: "failed" as const,
        why:
          command === "new"
            ? "The server did not confirm creation."
            : "Mission did not confirm the start.",
      });
      if (result.kind === "failed") {
        return diagnostic.test(result.why) ? uncertain() : result;
      }
      if (!diagnostic.test(result.err)) return { ...result, err: result.err.slice(-limit) };
      if (result.code === 0) return { ...result, err: "" };

      const refusal = () => {
        if (result.code !== 1 || result.out) return;
        if (command === "start") return start(result.err, project);
        if (!host || host === "here" || input.least) return;
        return details(result.err, project, host);
      };
      const lines = refusal();
      if (!lines) return uncertain();

      // Shorten only safe, complete rows after the entire refusal matched.
      const notice = () => {
        const text = lines.join("\n");
        if (text.length <= limit) return text;
        const end = text.lastIndexOf("\n", limit - 2);
        return text.slice(0, end + 1) + "…";
      };
      const why = notice();
      return {
        kind: "failed",
        why,
        ...(command === "new" ? { notReady: why.split("\n") } : {}),
      };
    };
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

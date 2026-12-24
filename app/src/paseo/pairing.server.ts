import { operation, resource } from "@tinkered/core";

import type { Pairing } from "./account-contract";
import { noteChange } from "./account-reload.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { daemonEnv } from "./own.server";
import { cli, childModule, settingsSaid, signedIn } from "./profile-cli.server";
import { placeOf } from "./profiles.server";

type Job = {
  id: string;
  folder: string;
  base: "claude" | "codex";
  stop?: () => void;
  result: Pairing;
  exit?: number;
};

/** Only the provider's authorization page or short device pairing challenge may cross the wire.
 * The browser callback, code exchange and credential store belong to the CLI. */
export const loginPrompt = operation({
  label: "accounts.prompt",
  run: (_, { input }: { input: { base: string; text: string } }) => {
    // ANSI color sequences split the pairing challenge on some CLI versions.
    // oxlint-disable-next-line no-control-regex
    const plain = input.text.replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, "");
    if (input.base === "codex") {
      const challenge = () => plain.match(/\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b/)?.[0];
      const code = challenge();
      if (code && plain.includes("https://auth.openai.com/codex/device")) {
        return { url: "https://auth.openai.com/codex/device", code };
      }
      return undefined;
    }

    const found = plain.match(
      /https:\/\/(?:claude\.ai|platform\.claude\.com|console\.anthropic\.com)\/oauth\/authorize\?[^\s<>"']+/,
    )?.[0];
    if (!found) return undefined;
    const url = new URL(found);
    const params = url.searchParams;
    const valid = () =>
      params.get("response_type") === "code" && params.has("state") && params.has("code_challenge");
    if (!valid()) return undefined;
    if ([...params.keys()].some((key) => /token|secret|^code$|verifier/i.test(key))) {
      return undefined;
    }
    return { url: url.href };
  },
});

export const loginProcess = resource({
  label: "accounts.process",
  depends: { env: daemonEnv, cli, loginPrompt, child: childModule },
  factory: async ({ env, cli, loginPrompt, child: { spawn } }) => {
    return async (base: "claude" | "codex", folder: string, own: string, job: Job) => {
      const file = await cli.where(base);
      const args = base === "claude" ? ["auth", "login"] : ["login", "--device-auth"];
      const child = spawn(file, args, {
        cwd: env.HOME,
        env: {
          HOME: env.HOME,
          PATH: env.PATH,
          LANG: "C.UTF-8",
          NO_COLOR: "1",
          ...(folder ? { [own]: folder } : {}),
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let prefix = "";
      const receive = (data: Uint8Array) => {
        if (job.result.url) return;
        prefix = (prefix + new TextDecoder().decode(data)).slice(-8192);
        const prompt = loginPrompt.run({ input: { base, text: prefix } });
        if (prompt) {
          prefix = "";
          job.result = { ...job.result, ...prompt };
        }
      };

      child.stdout.on("data", receive);
      child.stderr.on("data", receive);
      child.once("error", () => {
        job.exit = 1;
      });
      child.once("close", (code) => {
        prefix = "";
        job.exit = code ?? 1;
        job.result = { phase: "waiting", attempt: job.result.attempt, message: "Checking login…" };
      });
      job.stop = () => {
        if (job.exit === undefined) child.kill();
      };
    };
  },
});

const sessions = resource({
  label: "accounts.sessions",
  factory: (_, { defer }) => {
    const jobs = new Map<string, Job>();
    const remove = (key: string) => {
      jobs.get(key)?.stop?.();
      jobs.delete(key);
    };
    defer(() => jobs.forEach((_, key) => remove(key)));
    return { jobs, remove };
  },
});

const failed: Pairing = {
  phase: "failed",
  message:
    "Login could not be verified. Use the provider terminal, then return to Accounts and check login.",
};

const beginLogin = operation({
  label: "accounts.begin",
  depends: { link, placeOf, loginProcess, sessions },
  run: async (
    { link, placeOf, loginProcess, sessions },
    { input: id }: { input: string },
  ): Promise<Pairing> => {
    const sets = settingsSaid.parse(await link.call("getDaemonConfig", [])).config.providers ?? {};
    const set = sets[id];
    const place = placeOf.run({ input: { id, set } });
    if (place.kind === "refused") return failed;
    const { folder, base, own } = place;
    const isolated = () =>
      (id === base || folder) && Object.keys(set?.env ?? {}).every((key) => key === own);
    if (!isolated()) return failed;

    const conflict = [...sessions.jobs.values()].some(
      (job) => job.base === base && job.folder === folder,
    );
    if (conflict) {
      return {
        phase: "failed",
        message: "A login for this account is already open. Cancel it or wait for it to expire.",
      };
    }
    const attempt = crypto.randomUUID();
    const result: Pairing = {
      phase: "waiting",
      attempt,
      message: "Waiting for provider approval…",
    };
    const job: Job = { base, id, folder, result };
    sessions.jobs.set(attempt, job);

    try {
      await loginProcess(base, folder, own, job);
      const timer = setTimeout(() => sessions.remove(attempt), 300_000);
      const stop = job.stop;
      job.stop = () => {
        clearTimeout(timer);
        stop?.();
      };
      return job.result;
    } catch {
      sessions.remove(attempt);
      return failed;
    }
  },
});

const verifyLogin = operation({
  label: "accounts.verify",
  depends: { link, signedIn, placeOf },
  run: async (
    { link, signedIn, placeOf },
    { input: { id, job } }: { input: { id: string; job: Job } },
  ): Promise<Pairing> => {
    const set = settingsSaid.parse(await link.call("getDaemonConfig", [])).config.providers?.[id];
    const place = placeOf.run({ input: { id, set } });
    const unchanged = () =>
      place.kind !== "refused" && place.folder === job.folder && place.base === job.base;
    if (!unchanged()) return failed;

    const check = await signedIn.run({
      input: { base: job.base, env: set?.env ?? {}, custom: job.base !== id },
    });
    const success = () => job.exit === 0 && check.signedIn === "yes";
    return success()
      ? { phase: "finished", message: "Signed in and verified for this profile." }
      : failed;
  },
});

export const pairAccount = operation({
  label: "accounts.pair",
  input: paseoApi["profiles.pair"].input,
  depends: { sessions, beginLogin, verifyLogin, noteChange },
  run: async (
    { sessions, beginLogin, verifyLogin, noteChange },
    { input: { id, attempt, action } },
  ): Promise<Pairing> => {
    try {
      if (action === "start") return await beginLogin.run({ input: id });
      const job = sessions.jobs.get(attempt);
      if (!job || job.id !== id) return failed;
      if (action === "cancel") {
        sessions.remove(attempt);
        return { phase: "finished", message: "Login cancelled." };
      }

      if (job.exit === undefined) return job.result;
      sessions.remove(attempt);
      const said = await verifyLogin.run({ input: { id, job } });
      if (said.phase === "finished") {
        await noteChange.run({ input: { server: undefined, provider: id } });
      }
      return said;
    } catch {
      return failed;
    }
  },
});

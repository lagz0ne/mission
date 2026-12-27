import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { PRIVATE_LOGIN, type Pairing, type pairing } from "./account-contract";
import { noteChange } from "./account-reload.server";
import {
  accountLogin,
  isolatedLogin,
  pendingProfile,
  subscriptionConflict,
} from "./accounts.server";
import { link } from "./bridge.server";
import { configTurn } from "./config-turn.server";
import { paseoApi } from "./contract";
import { loginTerminal } from "./login-terminal.server";
import { loginChecks, settingsSaid, signedIn } from "./profile-cli.server";
import { placeOf, signInLine } from "./profiles.server";
import { sameRules } from "./same-rules.server";

type Job = {
  sharing?: string;
  label?: string;
  id: string;
  folder: string;
  base: "claude" | "codex";
  server?: string;
  submitted?: boolean;
  verifying?: boolean;
  before?: string;
  verdict?: "missing" | "refused";
  removed?: boolean;
  checking?: Promise<Pairing>;
  release?: () => void;
  checkTimer?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>;
  promptTimer?: ReturnType<typeof setTimeout>;
  outcome?: Promise<Pairing>;
  revision?: number;
  draft?: string;
  send?: (code: string, lost: () => void) => void;
  stop?: () => void;
  result: Pairing;
  end: (code: number) => void;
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

    // Check the raw authority before URL normalization (even an explicit :443 is forbidden).
    const trusted =
      /^https:\/\/(?:claude\.ai|claude\.com|platform\.claude\.com|console\.anthropic\.com)\/(?:[\w.-]+\/)*oauth\/authorize\?[^\s<>"'#]+$/;
    const address = () => {
      // A PTY can split an OSC hyperlink anywhere. Wait for its terminator and ignore the printed label.
      // oxlint-disable-next-line no-control-regex
      const target = plain.match(/\x1b\]8;[^;\x1b]*;([^\x07\x1b]+)(?:\x07|\x1b\\)/)?.[1];
      if (!target && plain.includes("\x1b]8;")) return undefined;
      if (target) return trusted.test(target) ? target : undefined;
      // Plain output also needs a terminator. Never take a prefix from a split write.
      return plain.match(/(?<!\S)https:\/\/[^\s<>"']+(?=\s)/g)?.find((word) => trusted.test(word));
    };
    const found = address();
    if (!found) return undefined;
    const url = new URL(found);
    // Claude also issues one opaque request word in place of the OAuth parameters.
    if (/^\?[A-Za-z0-9_-]+$/.test(url.search)) return { url: found };
    const params = url.searchParams;
    const valid = () =>
      params.get("response_type") === "code" && params.has("state") && params.has("code_challenge");
    if (!valid()) return undefined;
    const sensitive = (names: string[]) =>
      names.some(
        (key) =>
          /token|secret|verifier/i.test(key) ||
          (key.toLowerCase() === "code" && params.getAll(key).some((value) => value !== "true")),
      );
    return sensitive([...params.keys()]) ? undefined : { url: url.href };
  },
});

// A missing verdict needs a definite change. Keep only a fingerprint of
// the old address on this attempt, never the address itself.
const loginMark = operation({
  label: "accounts.pair.mark",
  run: async (_, { input }: { input: { signedIn: string; email?: string | null | undefined } }) => {
    if (input.signedIn === "no") return "out";
    if (input.signedIn !== "yes" || !input.email) return "";
    const bytes = new TextEncoder().encode(input.email.toLowerCase());
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return btoa(String.fromCharCode(...new Uint8Array(digest)));
  },
});

export const loginProcess = resource({
  label: "accounts.process",
  depends: { link, loginTerminal, loginPrompt, signedIn, accountLogin, loginMark },
  factory: async ({ link, loginTerminal, loginPrompt, signedIn, accountLogin, loginMark }) => {
    return async (
      base: "claude" | "codex",
      folder: string,
      own: string,
      job: Job,
      args: string[],
    ) => {
      const { server } = job;
      const before = async () => {
        const env = folder ? { [own]: folder } : {};
        if (!server) {
          const input = await signedIn.run({ input: { base, env, custom: base !== job.id } });
          return loginMark.run({ input });
        }

        let email: string | undefined;
        const onEmail = (name: string) => {
          email = name;
        };
        const word = await accountLogin.run({
          input: { server, entry: { id: job.id, base }, set: { env }, onEmail },
        });
        return loginMark.run({ input: { signedIn: word, email } });
      };
      job.before ??= await before().catch(() => "");
      if (job.removed || job.outcome) return;

      // No shell prompt, echoed input or secrets in argv. The timeout also bounds an orphan on a lost link.
      // Hold the final marker for the observer. It closes the terminal immediately
      // on either marker, but the shell also ends if that observer went away.
      const command =
        'stty -echo cols 512 rows 40 && timeout --foreground 900 env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 NO_COLOR=1 "$@" && printf "\\nMISSION_LOGIN_OK\\n" || printf "\\nMISSION_LOGIN_FAILED\\n"; sleep 15';
      const { id } = await loginTerminal(server, PRIVATE_LOGIN, ["-c", command, "login", ...args]);
      const kill = () => void link.call("killTerminal", [id], server).catch(() => undefined);
      job.stop = kill;
      let text = "";
      const pending = () => !job.result.url && !job.outcome && !job.submitted;
      // Some CLIs print a refusal and wait for input again instead of exiting.
      const refused = () =>
        job.submitted &&
        /\b(?:invalid|expired|incorrect) (?:authorization |verification )?code\b|\bcode (?:is |has )?(?:invalid|expired)\b/i.test(
          text,
        );
      const ended = () => {
        if (job.outcome) return;
        if (!job.submitted && !job.result.url) return job.end(1);
        job.verdict = "missing";
        job.end(0);
      };
      const stop = link.term(
        id,
        (seen) => {
          if (seen.kind === "end") return ended();
          if (seen.kind !== "data") return;
          text = (text + atob(seen.data)).slice(-16384);
          if (text.includes("\nMISSION_LOGIN_OK")) {
            job.verdict = undefined;
            job.end(0);
          } else if (text.includes("\nMISSION_LOGIN_FAILED") || refused()) {
            job.verdict = "refused";
            job.end(1);
          }
          if (!pending()) return;

          const prompt = loginPrompt.run({ input: { base, text } });
          if (prompt) job.result = { ...job.result, ...prompt };
        },
        server,
        () => ({ cols: 512, rows: 40 }),
      );

      job.send = (code, lost) => {
        text = "";
        link.input(id, { type: "input", data: code + "\r" }, server, (why) => {
          if (why) lost();
        });
      };
      job.stop = () => {
        text = "";
        stop();
        kill();
      };
    };
  },
});

const sessions = resource({
  label: "accounts.sessions",
  factory: (_, { defer }) => {
    const jobs = new Map<string, Job>();
    const remove = (key: string) => {
      const job = jobs.get(key);
      if (!job) return;

      jobs.delete(key);
      job.removed = true;
      job.release?.();

      clearTimeout(job.timer);
      clearTimeout(job.promptTimer);
      clearTimeout(job.checkTimer);
      job.stop?.();
    };
    defer(() => jobs.forEach((_, key) => remove(key)));

    const watch = (attempt: string, job: Job) => {
      // A later sign-in could otherwise supply the missing change to an old tab.
      for (const prior of jobs.values()) {
        if (prior.server === job.server && prior.base === job.base && prior.folder === job.folder) {
          prior.before = "";
          prior.outcome = prior.outcome?.then((answer): Pairing =>
            answer.phase === "finished" || answer.phase === "unconfirmed"
              ? { phase: "finished", message: "A newer sign-in took its place." }
              : answer,
          );
        }
      }

      jobs.set(attempt, job);
      job.timer = setTimeout(() => remove(attempt), 900_000);
      return new Promise<void>((resolve) => {
        job.promptTimer = setTimeout(() => {
          if (job.outcome || job.result.url || job.submitted) return;
          console.warn("sign-in: unrecognized");
          const tool = job.base === "claude" ? "Claude" : "Codex";
          job.result = { phase: "failed", message: tool + " gave no sign-in link." };
          job.outcome = Promise.resolve(job.result);

          job.stop?.();
          job.stop = undefined;
          job.send = undefined;
          resolve();
        }, 20_000);
      });
    };

    const submit = (job: Job, attempt: string, code: string) => {
      const lost = () => {
        if (!job.outcome) remove(attempt);
      };
      job.checking = new Promise<Pairing>((resolve) => {
        job.release = () => resolve(failed);
        job.checkTimer = setTimeout(lost, 60_000);
      });
      try {
        job.send?.(code, lost);
        return job.removed ? failed : job.result;
      } catch {
        lost();
        return failed;
      }
    };
    return { jobs, remove, watch, submit };
  },
});

const failed: Pairing = {
  phase: "failed",
  message: "Sign-in failed or the code expired.",
};

const profile = operation({
  label: "accounts.pair.profile",
  depends: { link },
  run: async ({ link }, { input: { id, server } }: { input: { id: string; server?: string } }) => {
    if (server) {
      const info = z
        .object({ serverId: z.string() })
        .parse(await link.call("getLastServerInfoMessage", [], server));
      if (info.serverId !== server) throw new Error("Server changed");
    }
    const sets = settingsSaid.parse(await link.call("getDaemonConfig", [], server)).config
      .providers;
    return { set: sets?.[id], providers: sets };
  },
});

/** Only the pending profile whose folder the CLI verified may be activated.
 * A concurrent removal, new profile or manual pause wins. */
const activate = operation({
  label: "accounts.pair.activate",
  depends: {
    link,
    profile,
    pendingProfile,
    subscriptionConflict,
    isolatedLogin,
    sameRules,
    turn: configTurn,
  },
  run: async (
    { link, profile, pendingProfile, subscriptionConflict, isolatedLogin, sameRules, turn },
    { input: { job, label, retry } }: { input: { job: Job; label: string; retry?: boolean } },
  ) => {
    const { id, server, folder, base } = job;
    const own = base === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    const read = () => profile.run({ input: { server, id } });

    const matches = (set: Awaited<ReturnType<typeof read>>["set"]) =>
      set?.extends === base &&
      set.env?.[own] === folder &&
      isolatedLogin.run({ input: { base, env: set.env, strict: true } });

    const enabled = (kept: Awaited<ReturnType<typeof read>>["set"]) =>
      kept?.enabled === true && kept.label === label && matches(kept);
    const guard = async ({ set, providers }: Awaited<ReturnType<typeof read>>) => {
      if (job.removed || !matches(set)) return failed.message;
      if (retry ? !enabled(set) : pendingProfile.run({ input: set }) !== label) {
        return failed.message;
      }
      return server
        ? subscriptionConflict.run({ input: { server, base, provider: providers?.[base] } })
        : "";
    };
    return turn.run(server, async () => {
      const current = await read();
      const why = await guard(current);
      if (why) return why;

      const first = () => current.providers?.claude?.env?.CLAUDE_CONFIG_DIR;
      if (base === "claude" && folder.endsWith("-rules")) {
        job.label = label;
        job.sharing = await sameRules.run({
          input: { folder, server, first: first() },
        });
        if (retry) return "";
        const changed = await guard(await read());
        if (changed) return changed;
      }

      await link
        .call("patchDaemonConfig", [{ providers: { [id]: { enabled: true, label } } }], server)
        .catch(() => undefined);
      const { set: kept } = await read();
      return enabled(kept) ? "" : failed.message;
    });
  },
});

const unconfirmed: Pairing = {
  phase: "unconfirmed",
  message: "Couldn't confirm the sign-in.",
};

const verifyLogin = operation({
  label: "accounts.verify",
  depends: {
    profile,
    signedIn,
    placeOf,
    accountLogin,
    loginChecks,
    pendingProfile,
    activate,
    loginMark,
  },
  run: async (
    { profile, signedIn, placeOf, accountLogin, loginChecks, pendingProfile, activate, loginMark },
    { input: { job, preflight } }: { input: { job: Job; preflight?: boolean } },
  ): Promise<Pairing> => {
    const { id, server, base } = job;
    const { set } = await profile.run({ input: { id, server } });
    const place = placeOf.run({ input: { id, set } });
    const unchanged = () =>
      place.kind !== "refused" && place.folder === job.folder && place.base === base;
    if (!unchanged()) return failed;

    const linked = async (server: string) => {
      let email: string | undefined;
      const onEmail = (name: string) => {
        email = name;
      };
      const read = () => accountLogin.run({ input: { server, entry: { id, base }, set, onEmail } });

      const first = await (preflight ? read() : read().catch(() => ""));
      // A linked status terminal can miss the first read just after the CLI exits.
      const again = !preflight && !job.removed && first !== "yes";
      return { signedIn: again ? await read() : first, email };
    };
    const check = server
      ? await linked(server)
      : await signedIn.run({ input: { base, env: set?.env ?? {}, custom: base !== id } });
    const after = await loginMark.run({ input: check });
    const changed = () => {
      if (!job.before || check.signedIn !== "yes") return false;
      return job.before === "out" || (!!after && job.before !== after);
    };
    const incomplete = () => {
      if (job.removed || job.verdict === "refused") return failed;
      if (preflight) job.before = after;
      if (job.verdict === "missing" && !changed()) {
        return { ...unconfirmed, attempt: job.result.attempt };
      }
      if (check.signedIn !== "yes") return preflight ? job.result : failed;
      return undefined;
    };
    const reason = incomplete();
    if (reason) return reason;
    const enable = async () => {
      const label = pendingProfile.run({ input: set });
      return label ? activate.run({ input: { job, label } }) : "";
    };
    const why = await enable();
    if (why) return { phase: "failed", message: why };
    const finish = (): Pairing => {
      const email = ("email" in check && check.email) || undefined;
      loginChecks.put(job, true, true, email);
      return {
        phase: "finished",
        message: email ? "Signed in as " + email : "Signed in",
        ...(email ? { email } : {}),
        ...(job.sharing ? { sharing: job.sharing, attempt: job.result.attempt } : {}),
      };
    };
    return finish();
  },
});

/** The CLI owns the end of a sign-in. The tab may be asleep or gone.
 * A success marker and the terminal closing can both arrive. Verify only once. */
const finishLogin = resource({
  label: "accounts.pair.finish",
  depends: { verifyLogin, noteChange, sessions },
  factory:
    ({ verifyLogin, noteChange, sessions }) =>
    (job: Job, code: number) => {
      if (job.removed || job.outcome) return;
      clearTimeout(job.promptTimer);
      clearTimeout(job.checkTimer);
      const { id, server, result } = job;

      const stop = () => {
        job.stop?.();
        job.stop = undefined;
      };
      const complete = async () => {
        // A final output event can still arrive during verification.
        if (job.verdict !== "missing") stop();
        job.send = undefined;
        job.draft = undefined;
        job.result = { phase: "waiting", attempt: result.attempt, message: "Checking sign-in…" };

        if (code !== 0 || job.removed) return failed;
        const said = await verifyLogin.run({ input: { job } }).finally(stop);
        clearTimeout(job.checkTimer);
        if (said.phase === "finished") await noteChange.run({ input: { server, provider: id } });
        return said;
      };

      // Give an unanswered verification its own bound. A CLI that took 59 s
      // must not leave the verifier just one second.
      const verifying = Promise.resolve()
        .then(complete)
        .catch(() =>
          job.verdict === "missing" ? { ...unconfirmed, attempt: job.result.attempt } : failed,
        );
      const attempt = result.attempt;
      if (job.release && attempt) {
        job.checkTimer = setTimeout(() => sessions.remove(attempt), 60_000);
      }

      const checked = job.checking ? Promise.race([verifying, job.checking]) : verifying;
      job.verifying = true;
      job.outcome = checked.finally(() => {
        job.verifying = false;
        clearTimeout(job.checkTimer);
      });
    },
});

const beginLogin = operation({
  label: "accounts.begin",
  depends: {
    profile,
    placeOf,
    signInLine,
    loginProcess,
    sessions,
    finishLogin,
    pendingProfile,
    isolatedLogin,
    verifyLogin,
    noteChange,
  },
  run: async (
    {
      profile,
      placeOf,
      signInLine,
      loginProcess,
      sessions,
      finishLogin,
      pendingProfile,
      isolatedLogin,
      verifyLogin,
      noteChange,
    },
    { input }: { input: { id: string; server?: string; resume?: boolean } },
  ): Promise<Pairing> => {
    const { id, server } = input;
    const { set } = await profile.run({ input });
    const pending = () => !!pendingProfile.run({ input: set });
    const place = placeOf.run({ input: { id, set } });
    if (place.kind === "refused") return failed;
    const { base, folder, own } = place;
    const isolated = () => isolatedLogin.run({ input: { base, env: set?.env, strict: pending() } });
    if (!isolated()) return failed;

    const line = await signInLine.run({ input: { id, set, how: "login", remote: !!server } });
    if (line.kind === "refused") return failed;
    const existing = [...sessions.jobs.values()].find(
      (job) =>
        (!job.outcome || job.verifying) &&
        job.base === base &&
        job.folder === folder &&
        job.server === server,
    );
    if (existing) return existing.id === id ? existing.result : failed;

    const attempt = crypto.randomUUID();
    const result: Pairing = { phase: "waiting", attempt, message: "Getting the link…" };
    const job: Job = { base, id, server, folder, result, end: (code) => finishLogin(job, code) };
    const deadline = sessions.watch(attempt, job);
    // A previous CLI may have succeeded while its verification lost the link.
    const recover = async () => {
      if (!pending()) return input.resume ? failed : undefined;
      const checked = await verifyLogin.run({ input: { job, preflight: true } });
      if (checked.phase === "finished") {
        await noteChange.run({ input: { server, provider: id } });
      }
      if (checked.phase !== "waiting") return checked;
      return input.resume || job.removed || job.outcome ? failed : undefined;
    };
    try {
      const checked = await recover();
      if (checked) {
        // A second window can already be polling this handle during recovery.
        clearTimeout(job.promptTimer);
        job.outcome = Promise.resolve(checked);
        return checked;
      }
      // A linked terminal may open only after the deadline or cancellation.
      const opened = loginProcess(base, folder, own, job, line.args).then(() => {
        if (!sessions.jobs.has(attempt) || job.outcome) job.stop?.();
      });
      await Promise.race([opened, deadline]);
      return job.result;
    } catch {
      sessions.remove(attempt);
      return failed;
    }
  },
});

type Request = z.infer<typeof pairing>;

const enterCode = operation({
  label: "accounts.pair.code",
  depends: { sessions },
  run: (
    { sessions },
    { input: { job, request } }: { input: { job: Job; request: Request } },
  ): Pairing => {
    const accepts = () => job.base === "claude" && job.result.url;
    if (!accepts()) return job.result;
    const { action } = request;
    const save = () => {
      if (request.revision && request.revision > (job.revision ?? 0)) {
        job.draft = request.value;
        job.revision = request.revision;
      }
    };
    if (action === "resume") return { ...job.result, draft: job.draft, revision: job.revision };
    if (action === "draft") save();
    if (action !== "finish") return job.result;

    const code = (request.value ?? "").trim();
    if (!job.send || !/^[!-~]+$/.test(code)) return failed;

    job.submitted = true;
    job.draft = undefined;
    job.result = { attempt: job.result.attempt, phase: "waiting", message: "Checking sign-in…" };
    return sessions.submit(job, request.attempt, code);
  },
});

export const pairAccount = operation({
  label: "accounts.pair",
  input: paseoApi["profiles.pair"].input,
  depends: { sessions, beginLogin, enterCode, activate },
  run: async ({ sessions, beginLogin, enterCode, activate }, { input }): Promise<Pairing> => {
    const { action, id, server, attempt } = input;
    try {
      if (action === "start") return await beginLogin.run({ input: { id, server } });
      const find = () => {
        const job = sessions.jobs.get(attempt);
        return job && job.id === id && job.server === server ? job : undefined;
      };
      const job = find();
      const recover = async (result: Pairing) => {
        if (action === "resume" && server && result.phase === "failed") {
          return beginLogin.run({ input: { id, server, resume: true } });
        }
        return result;
      };
      if (!job) return await recover(failed);
      if (action === "cancel") {
        sessions.remove(attempt);
        return { phase: "finished", message: "Login cancelled." };
      }

      const checked = async (prior: Promise<Pairing>) => {
        const answer = await prior;
        const retryLabel = () => action === "share" && answer.sharing && job.label;
        const label = retryLabel();
        if (label) {
          const retry = async (label: string) => {
            const why = await activate
              .run({ input: { job, label, retry: true } })
              .catch(() => failed.message);
            return why ? answer : { ...answer, sharing: job.sharing };
          };
          if (job.outcome === prior) job.outcome = retry(label);
          return await (job.outcome ?? prior);
        }

        if (action !== "check" || answer.phase !== "unconfirmed") return await recover(answer);
        if (job.outcome === prior) {
          job.outcome = undefined;
          job.end(0);
        }
        return await (job.outcome ?? prior);
      };
      if (job.outcome) return await checked(job.outcome);
      const next = enterCode.run({ input: { job, request: input } });
      if (next.phase === "failed") sessions.remove(attempt);
      return next;
    } catch {
      return failed;
    }
  },
});

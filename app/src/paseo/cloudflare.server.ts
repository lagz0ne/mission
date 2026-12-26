import {
  accountId,
  cloudflareFile,
  cloudflarePath,
  cloudToken,
  projectKey,
  type CloudFile,
  type CloudKey,
} from "@repo/shared/cloudflare.ts";
import { operation, resource, transport } from "@tinkered/core";

import { password, verified } from "@/gate.server";

import { cloudChecks } from "./cloudflare-check.server";
import { cloudAsk, type CloudAsk, type CloudBook } from "./cloudflare-contract";
import { fsModule, stateFile } from "./own.server";

const failed = "Couldn’t read or save Cloudflare keys on this machine.";
const missing = "That key is gone. Open Accounts again.";
const interval = 10 * 60_000;
const spaces = /\s+/g;
type Save = Extract<CloudAsk, { action: "save" }>;
type PickAsk = Extract<CloudAsk, { action: "pick" }>;

const disk = resource({
  label: "cloudflare.disk",
  depends: { fs: fsModule, stateFile },
  factory: async ({ fs, stateFile }, { random }) => {
    const path = stateFile.run({ input: cloudflarePath });
    const dir = path.slice(0, path.lastIndexOf("/"));
    return {
      read: async (): Promise<CloudFile> => {
        if (!path) throw Error(failed);
        try {
          return cloudflareFile.parse(JSON.parse(await fs.readFile(path, "utf8")));
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") {
            return { version: 1, keys: [], projects: {} };
          }
          throw Error(failed);
        }
      },
      write: async (file: CloudFile) => {
        const text = JSON.stringify(cloudflareFile.parse(file)) + "\n";
        const temp = path + "." + random.uuid() + ".tmp";
        await fs.mkdir(dir, { recursive: true, mode: 0o700 });
        await fs.chmod(dir, 0o700);
        try {
          await fs.writeFile(temp, text, { flag: "wx", mode: 0o600 });
          await fs.rename(temp, path);
        } catch {
          await fs.rm(temp, { force: true }).catch(() => undefined);
          throw Error(failed);
        }
      },
    };
  },
});

/** Serialise tabs through verification and rename. Secrets never enter a controller or another operation. */
const store = resource({
  label: "cloudflare.store",
  depends: { disk, checks: cloudChecks },
  factory: async ({ disk, checks }, { clock, random }) => {
    let last = Promise.resolve();
    const transaction = async (ask: CloudAsk): Promise<CloudBook> => {
      const file = await disk.read();
      let lostProjects: string[] = [];
      const self = {
        public: (error: string): CloudBook => ({
          error,
          projects: file.projects,
          keys: file.keys.map(
            ({ id, name, owned, accountId, accounts, checked, expires, works, issue }) => ({
              id,
              name,
              owned,
              accountId,
              accounts,
              checked,
              expires,
              works,
              issue,
              ...(ask.action === "save" && ask.id === id && lostProjects.length
                ? { lostProjects }
                : {}),
            }),
          ),
        }),
        prune: (id: string, accounts: CloudKey["accounts"] = []) => {
          const lost: string[] = [];
          for (const [project, pick] of Object.entries(file.projects)) {
            if (pick.keyId !== id || accounts.some((a) => a.id === pick.accountId)) continue;
            delete file.projects[project];
            lost.push(project);
          }
          return lost;
        },
        replace: (prior: CloudKey, next: CloudKey, complete: boolean) => {
          file.keys[file.keys.indexOf(prior)] = next;
          return complete ? self.prune(prior.id, next.accounts) : [];
        },
        validate: (ask: Save) => {
          if (!cloudToken.safeParse(ask.token).success) return "Paste a scoped API token.";
          if ((ask.owned || ask.accountId) && !accountId.safeParse(ask.accountId).success) {
            return "Enter the Cloudflare account ID.";
          }

          const duplicate = file.keys.find((k) => k.token === ask.token);
          if (duplicate) return "Already saved as " + duplicate.name + ".";

          if (!/^.{1,80}$/.test(ask.name)) return "Enter a name for this key.";
          if (file.keys.some((k) => k.id !== ask.id && k.name.replace(spaces, " ") === ask.name)) {
            return "Choose another name.";
          }
          return "";
        },
        save: async (input: Save) => {
          const ask = {
            ...input,
            token: input.token.replace(/^ +| +$/g, ""),
            name: input.name.trim().replace(spaces, " "),
            accountId: input.accountId.trim(),
          };
          const problem = self.validate(ask);
          if (problem) return problem;
          const prior = file.keys.find((k) => k.id === ask.id);
          if (ask.id !== undefined && !prior) return missing;

          const { key: next, complete } = await checks.check({
            id: prior?.id ?? random.uuid(),
            name: ask.name,
            token: ask.token,
            owned: ask.owned,
            accountId: ask.accountId,
            accounts: [],
            works: false,
            checked: 0,
            attempt: 0,
            issue: "",
          });
          if (!next.works) return next.issue;
          if (prior) lostProjects = self.replace(prior, next, complete);
          else file.keys.push(next);
          return "";
        },
        pick: ({ project, pick }: PickAsk) => {
          if (!projectKey.safeParse(project).success) return "Choose a project.";
          if (!pick) {
            delete file.projects[project];
            return "";
          }

          const key = file.keys.find((k) => k.id === pick.keyId);
          if (!key?.works || !key.accounts.some((a) => a.id === pick.accountId)) {
            return "Choose an available account.";
          }
          file.projects[project] = pick;
          return "";
        },
        refresh: async (key: CloudKey) => {
          const { key: now, complete } = await checks.check(key);
          self.replace(key, now, complete);
        },
        apply: async (ask: CloudAsk) => {
          if (ask.action === "save") return self.save(ask);
          if (ask.action === "pick") return self.pick(ask);
          if (ask.action === "list") {
            const due = file.keys.filter(
              (key) => clock.currentTimeMillis() - key.attempt >= interval,
            );
            await Promise.all(due.map((key) => self.refresh(key)));
            return "";
          }

          const key = file.keys.find((k) => k.id === ask.id);
          if (!key) return missing;
          if (ask.action === "check") {
            await self.refresh(key);
            return "";
          }

          const used = Object.keys(file.projects).filter((p) => file.projects[p]?.keyId === key.id);
          if (used.some((p) => !ask.projects.includes(p))) {
            return "The projects using this key changed. Check again.";
          }
          self.prune(key.id);
          file.keys = file.keys.filter((k) => k !== key);
          return "";
        },
      };

      const before = JSON.stringify(file);
      const secrets = file.keys.map((k) => k.token);
      if (ask.action === "save") secrets.push(ask.token.trim());

      const error = await self.apply(ask);
      const answer = self.public(error);
      const shown = JSON.stringify(answer);
      if (secrets.some((token) => token.length >= 8 && shown.includes(token))) {
        throw Error(failed);
      }
      if (!error && before !== JSON.stringify(file)) await disk.write(file);
      return answer;
    };
    return {
      run: (ask: CloudAsk) => {
        const result = last.then(() => transaction(ask));
        last = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    };
  },
});

/** The socket applies the same gate as account saves. Behind a sign-in proxy the public Origin still needs HTTPS. */
export const cloudflare = operation({
  label: "accounts.cloudflare",
  input: cloudAsk,
  depends: { store, request: transport.request, password, verified },
  run: async ({ store, request, password, verified }, { input }): Promise<CloudBook> => {
    // The socket guard checks the session when a password is active. Dev has no password.
    const guarded = password !== null || verified?.has(request);
    if (!request.headers.get("origin")?.startsWith("https://") || !guarded) {
      return { error: "Sign in over HTTPS to manage Cloudflare keys.", keys: [], projects: {} };
    }
    try {
      return await store.run(input);
    } catch {
      return { error: failed, keys: [], projects: {} };
    }
  },
});

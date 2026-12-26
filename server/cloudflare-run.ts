// Only this host adapter sees the key. No operation, result or trace carries it.
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { constants } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

import { cloudflareFile, cloudflarePath } from "../shared/cloudflare.ts";
import type { Host } from "../src/mission/types.ts";

type Choice = { error: string } | { name: string; account: string; id: string; token: string };

function choice(dir: string, project: string): Choice {
  if (!isAbsolute(dir)) return { error: "Set appStateDir in Mission config." };
  const missing = { error: `Choose a Cloudflare key for ${project} in Accounts.` };
  const unreadable = { error: "Couldn’t read the private Cloudflare keys. Check Accounts on this machine." };
  try {
    const path = join(dir, cloudflarePath);
    const folder = lstatSync(dirname(path)), file = lstatSync(path);
    if (!folder.isDirectory() || !file.isFile() || folder.uid !== process.getuid?.() || file.uid !== folder.uid ||
      (folder.mode & 0o777) !== 0o700 || (file.mode & 0o777) !== 0o600) return unreadable;
    const book = cloudflareFile.parse(JSON.parse(readFileSync(path, "utf8")));
    if (!Object.hasOwn(book.projects, project)) return missing;
    const pick = book.projects[project];
    const keys = book.keys.filter((k) => k.id === pick.keyId);
    if (keys.length !== 1) return { error: `The Cloudflare key for ${project} is missing. Choose a key in Accounts.` };
    const key = keys[0], account = key.accounts.find((a) => a.id === pick.accountId);
    if (book.keys.some((k) => key.name.includes(k.token) || account?.name.includes(k.token))) return unreadable;
    if (!key.works) return { error: `${key.name} needs a new key. Replace it in Accounts.` };
    if (!account) return { error: `${key.name} can’t see the chosen account. Check again or choose an account in Accounts.` };
    return { name: key.name, account: account.name.replace(/\s+/g, " "), id: pick.accountId, token: key.token };
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT" ? missing : unreadable;
  }
}

export function cloudflareHost(dir: string, home: string, env: NodeJS.ProcessEnv, io: Pick<Host, "out" | "err">): NonNullable<Host["cloudflare"]> {
  const refuse = (why: string, code = 1) => { io.err(why + "\n"); return code; };
  return {
    hint(project) {
      const pick = choice(dir, project);
      if ("error" in pick) return "";
      return `Cloudflare for ${project} uses ${pick.name} · ${pick.account}. Run mission cloudflare run -- cf tunnels list. You can use everything this key allows.\n`;
    },
    run(project, args) {
      const pick = choice(dir, project);
      if ("error" in pick) return refuse(pick.error);
      const child = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(CLOUDFLARE|CF)_/.test(name)));
      child.CLOUDFLARE_API_TOKEN = pick.token;
      child.CLOUDFLARE_ACCOUNT_ID = pick.id;
      child.DO_NOT_TRACK = "1";
      // Inherit the actual working directory. Capture both pipes so a key split over writes is still masked.
      const failed = "Couldn’t run cf. Check the local installation.";
      let result;
      try {
        result = spawnSync(join(home, ".local/bin/cf"), args, {
          env: child, encoding: "utf8", stdio: ["inherit", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024,
        });
      } catch {
        // Bun can include the value of an invalid environment entry in the exception.
        return refuse(failed);
      }
      const code = result.error && "code" in result.error ? result.error.code : undefined;
      if (code === "ENOBUFS") return refuse("cf output exceeded 32 MiB. Ask for less output.");
      if (code === "ENOENT") return refuse("cf is missing here. Install cf in ~/.local/bin.", 127);
      if (result.error) return refuse(failed);
      if (result.signal) return refuse(`cf stopped by signal ${result.signal}.`, 128 + constants.signals[result.signal]);
      io.err(`${project} · ${pick.name} · ${pick.account}\n`);
      io.out(result.stdout.replaceAll(pick.token, "[redacted]"));
      io.err(result.stderr.replaceAll(pick.token, "[redacted]"));
      return result.status ?? 1;
    },
  };
}

import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { PRIVATE_LOGIN } from "./account-contract";
import { blankClaude } from "./accounts.server";
import { link } from "./bridge.server";
import { loginTerminal } from "./login-terminal.server";
import { cli } from "./profile-cli.server";

const names = [
  "settings.json",
  "CLAUDE.md",
  "skills",
  "plugins",
  "agents",
  "commands",
  "rules",
  "output-styles",
];

const failed = "Couldn’t share the rules, skills and hooks.";

// Run the same allowlist on the machine holding both folders. Arguments
// never enter shell code. Only fixed status words come back from the terminal.
const program = String.raw`
import os, sys, datetime, json, fcntl
from pathlib import Path
target, first, action, *names = sys.argv[1:]
root = Path(target)
base = Path(first or "~/.claude").expanduser()
if not root.is_absolute() or not base.is_absolute() or root.is_symlink():
    sys.exit(1)
fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
fcntl.flock(fd, fcntl.LOCK_EX)
os.fchdir(fd)
base = base.resolve()
here = Path.cwd()
private = {".credentials.json", ".claude.json", "projects", "sessions", "history", "stats",
           "backups", "policy-limits", "remote-settings"}
if base == here or here in base.parents:
    sys.exit(1)

def share(i, name):
    src = base / name
    dst = Path(name)
    ours = dst.is_symlink() and os.readlink(dst) == str(src)
    if action == "remove":
        if ours:
            dst.unlink()
        return
    if i >= 4 and not src.exists():
        return
    resolved = src.resolve(strict=True)
    parts = resolved.relative_to(base).parts if base in resolved.parents else resolved.parts
    if resolved in (here, base) or here in resolved.parents or private.intersection(parts):
        raise ValueError()
    if not (src.is_file() if i < 2 else src.is_dir()):
        raise ValueError()
    if name == "settings.json":
        with src.open(encoding="utf-8") as f:
            env = json.load(f).get("env", {})
        if not isinstance(env, dict):
            raise ValueError()
        if any(k in env for k in ${JSON.stringify(Object.keys(blankClaude))}):
            if ours:
                dst.unlink()
            print("RULES_PRIVATE")
            return
    if ours:
        return
    backup = None
    if os.path.lexists(dst):
        stem = name + ".own-" + datetime.date.today().isoformat()
        backup = stem
        n = 1
        while os.path.lexists(backup):
            n += 1
            backup = stem + "-" + str(n)
        dst.rename(backup)
    try:
        dst.symlink_to(src)
    except OSError:
        if backup and not os.path.lexists(dst):
            os.rename(backup, dst)
        raise

for i, name in enumerate(names):
    try:
        share(i, name)
    except Exception:
        print("RULES_MISS_" + str(i))
print("RULES_DONE")
`;

const answer = operation({
  label: "accounts.rules.answer",
  run: (_, { input: lines }: { input: string[] }) => {
    if (!lines.includes("RULES_DONE")) return failed;
    const missing = names.filter((_, i) => lines.includes("RULES_MISS_" + i));
    const words = lines.includes("RULES_PRIVATE")
      ? "Settings weren’t shared because they contain a login."
      : "";
    return [words, missing.length ? "Couldn’t share " + missing.join(", ") + "." : ""]
      .filter(Boolean)
      .join(" ");
  },
});

export const sameRules = operation({
  label: "accounts.rules",
  depends: { cli, link, loginTerminal, answer },
  run: async (
    { cli, link, loginTerminal, answer },
    {
      input,
      clock,
    }: {
      input: { server?: string; folder: string; first?: string; remove?: boolean };
      clock: { sleep: (ms: number) => Promise<void> };
    },
  ) => {
    const { server, folder, first, remove } = input;
    if (!/[\\/]\.mission-profile-[a-f0-9-]{36}(?:-[a-f0-9-]{36})?-rules$/.test(folder)) return "";
    const command =
      'env -i HOME="$HOME" PATH="$PATH" python3 -I -S -c "$@" 2>/dev/null || echo RULES_FAILED';
    const args = [
      "-c",
      command + (server ? "; sleep 15" : ""),
      "rules",
      program,
      folder,
      first || "",
      remove ? "remove" : "share",
      ...names,
    ];

    const remote = async (server: string) => {
      const { id } = await loginTerminal(server, PRIVATE_LOGIN, args);
      try {
        for (let i = 0; i < 20; i++) {
          await clock.sleep(400);
          const result = await link.call("captureTerminal", [id, { stripAnsi: true }], server);
          const screen = z.object({ lines: z.array(z.string()) }).parse(result);
          const lines = screen.lines.map((line) => line.trim());
          if (lines.includes("RULES_DONE") || lines.includes("RULES_FAILED")) return lines;
        }
        return [];
      } finally {
        await link.call("killTerminal", [id], server).catch(() => undefined);
      }
    };
    try {
      const lines = server
        ? await remote(server)
        : (await cli.exec("/bin/sh", args, {})).out.trim().split("\n");
      return answer.run({ input: lines });
    } catch {
      return failed;
    }
  },
});

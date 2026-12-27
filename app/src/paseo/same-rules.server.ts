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
const commonTools = ["mkdir", "rmdir", "readlink", "rm", "stat", "mv", "date"];
const shareTools = ["ln", "grep"];

const program = `
exec 2>/dev/null
(
  action=$3
  tools="${commonTools.join(" ")}"
  [ "$action" = remove ] || tools="$tools ${shareTools.join(" ")}"
  for tool in $tools; do
    command -v "$tool" >/dev/null || { echo "RULES_NEED_$tool"; exit 1; }
  done
  readlink -f / >/dev/null || { echo RULES_NEED_readlink; exit 1; }

  first=$2
  case "$first" in
    "") first="$HOME/.claude" ;;
    "~/"*) first="$HOME/\${first#??}" ;;
  esac
  case "$first" in /*) ;; *) exit 1 ;; esac
  case "$1" in /*) ;; *) exit 1 ;; esac
  [ ! -L "$1" ] && cd -P "$1" && [ ! -L "$1" ] || exit 1
  here=$(pwd -P) || exit 1
  base=$(readlink -f "$first") || exit 1
  case "$base" in "$here"|"$here"/*) exit 1 ;; esac

  exists() { [ -e "$1" ] || [ -L "$1" ]; }
  # Hold the profile directory itself across recovery, sharing and cleanup.
  # A process paused before rename can outlive the stale interval.
  locked=no
  if command -v flock >/dev/null; then
    exec 9<.
    flock -n 9 || exit 1
    locked=yes
  fi
  lock=.mission-rules-lock
  stale="$lock.old-$$"
  recover() (
    [ ! -L "$lock" ] && cd -P "./$lock" || exit 1
    stamp=$(stat -c %Y . || stat -f %m .) || exit 1
    now=$(date +%s) || exit 1
    [ "$((now-stamp))" -gt 120 ] || exit 1
    [ "$locked" = yes ] || { echo RULES_NEED_flock; exit 1; }

    # Claim inside the directory we timed. A rival that saw the same
    # timestamp cannot claim it, or rename a new lock in its place.
    mkdir "claim-$stamp" || exit 1
    [ . -ef "$here/$lock" ] || { rmdir "claim-$stamp"; exit 1; }
    exists "../$stale" && exit 1
    mv "../$lock" "../$stale"
  )
  if ! mkdir "$lock"; then
    recover || exit 1
    rmdir "$stale"/claim-* "$stale"/owner-*
    rmdir "$stale"
    mkdir "$lock" || exit 1
  fi
  mkdir "$lock/owner-$$" || exit 1
  trap 'rmdir "$lock/owner-$$" && rmdir "$lock"' 0
  trap 'exit 1' HUP INT TERM

  settings() {
    grep -Fq '\\u' "$src"
    case $? in 0) echo RULES_ESCAPE; return ;; 1) ;; *) return 1 ;; esac
    grep -Fq apiKeyHelper "$src"
    case $? in 0) echo RULES_HELPER; return ;; 1) ;; *) return 1 ;; esac
    grep -Eq '${Object.keys(blankClaude).join("|")}' "$src"
    case $? in 0) echo RULES_PRIVATE ;; 1) ;; *) return 1 ;; esac
  }
  share() {
    src="$base/$name"
    ours=no
    if [ -L "$name" ] && [ "$(readlink "$name")" = "$src" ]; then ours=yes; fi
    if [ "$action" = remove ]; then
      [ "$ours" = no ] || rm "$name"
      return
    fi
    [ -e "$src" ] || return 0
    resolved=$(readlink -f "$src") || return 1
    case "$resolved" in
      "$here"|"$here"/*|"$base"|*/.credentials.json|*/.claude.json) return 1 ;;
      "$base"/*)
        case "/\${resolved#"$base"/}/" in
          */.credentials.json/*|*/.claude.json/*|*/projects/*|*/sessions/*|*/history/*|*/stats/*|*/backups/*|*/policy-limits/*|*/remote-settings/*) return 1 ;;
        esac ;;
    esac
    case "$name" in
      CLAUDE.md) [ -f "$src" ] || return 1
        case "$resolved" in *.md) ;; *) return 1 ;; esac ;;
      settings.json) [ -f "$src" ] || return 1 ;;
      *) [ -d "$src" ] || return 1 ;;
    esac
    if [ "$name" = settings.json ]; then
      reason=$(settings) || return 1
      if [ -n "$reason" ]; then
        echo "$reason"
        [ "$ours" = no ] || rm "$name"
        return
      fi
    fi
    [ "$ours" = no ] || return 0
    backup=
    if exists "$name"; then
      day=$(date +%Y-%m-%d) || return 1
      stem="$name.own-$day"
      backup=$stem
      n=1
      while exists "$backup"; do n=$((n+1)); backup="$stem-$n"; done
      mv "$name" "$backup" || return 1
    fi
    if ! ln -s "$src" "$name"; then
      if [ -n "$backup" ] && ! exists "$name"; then mv "$backup" "$name"; fi
      return 1
    fi
    # Another app may have saved a login after our first check.
    if [ "$name" = settings.json ]; then
      reason=$(settings) || reason=RULES_MISS_0
      if [ -n "$reason" ]; then
        echo "$reason"
        [ "$(readlink "$name")" = "$src" ] && rm "$name"
      fi
    fi
  }

  shift 3
  i=0
  for name do
    share || echo "RULES_MISS_$i"
    i=$((i+1))
  done
) && echo RULES_DONE || echo RULES_FAILED
`;

const reasons = [
  ["RULES_PRIVATE", "Settings weren’t shared because they contain a login."],
  ["RULES_HELPER", "Settings weren’t shared because they use a key helper."],
  ["RULES_ESCAPE", "Settings weren’t shared because Mission can’t check escaped names."],
] as const;

const answer = operation({
  label: "accounts.rules.answer",
  run: (_, { input: lines }: { input: string[] }) => {
    const missingTool = [...commonTools, ...shareTools, "flock"].find((tool) =>
      lines.includes("RULES_NEED_" + tool),
    );
    if (missingTool) return "Couldn’t share rules. This server needs " + missingTool + ".";
    if (!lines.includes("RULES_DONE")) return failed;

    const missing = names.filter((_, i) => lines.includes("RULES_MISS_" + i));
    const words = reasons.find(([word]) => lines.includes(word))?.[1];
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
    const args = [
      "-c",
      program + (server ? "sleep 15 || read -r ignored" : ""),
      "rules",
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

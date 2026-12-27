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
const commonTools = ["mkdir", "rmdir", "readlink", "rm"];
const shareTools = ["ln", "mv", "grep", "date"];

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

  mkdir .mission-rules-lock || exit 1
  trap 'rmdir .mission-rules-lock' 0
  trap 'exit 1' HUP INT TERM
  exists() { [ -e "$1" ] || [ -L "$1" ]; }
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
      settings.json|CLAUDE.md) [ -f "$src" ] || return 1 ;;
      *) [ -d "$src" ] || return 1 ;;
    esac
    if [ "$name" = settings.json ]; then
      grep -Eq '${Object.keys(blankClaude).join("|")}' "$src"
      case $? in
        0) echo RULES_PRIVATE; [ "$ours" = no ] || rm "$name"; return ;;
        1) ;;
        *) return 1 ;;
      esac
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
  }

  shift 3
  i=0
  for name do
    share || echo "RULES_MISS_$i"
    i=$((i+1))
  done
) && echo RULES_DONE || echo RULES_FAILED
`;

const answer = operation({
  label: "accounts.rules.answer",
  run: (_, { input: lines }: { input: string[] }) => {
    const missingTool = [...commonTools, ...shareTools].find((tool) =>
      lines.includes("RULES_NEED_" + tool),
    );
    if (missingTool) return "Couldn’t share rules. This server needs " + missingTool + ".";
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

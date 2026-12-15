# Mission: non-mission-chat

Goal: every Paseo agent chat that is not a mission lead gets a place in the Mission app. A Paseo label on the agent
says what the chat is for, and the app groups the chats by it. Then a chat can serve a purpose (a scratch chat, the
reporter, research, a helper for the hub ...) without being a mission.

Asked by the human, 2026-12-15: "enabling the rest of chat threads for agents from paseo so they can have a place, we
can also make use of those for different purposes. Distinguise by meta setting via paseo."
Agreed by the human, 2026-12-15, with one change: "there should be a new item on the sidebar, that'll be for those
chats, still be able to group by projects. The rest, render and everything, I guess they are the same".

## What is there today (checked 2026-12-15)
- The missions menu (`app/src/chats/menu-groups.tsx`, `app/src/shell/rail.tsx`) lists only missions, one row per
  lead (labels `role=lead`, `project`, `mission`). Every other agent shows only on `/agents` (`AgentsScreen`,
  `app/src/paseo/chat-screen.tsx:69`), a flat list you reach from the ⌘K palette alone; its row opens
  `/agents/$agent`.
- `paseo ls -g` on this machine: 15 agents not archived; 3 of them are plain chats (no labels), the rest are leads or
  sub-agents (label `paseo.parent-agent-id`, already shown under their lead's chat).
- Paseo sets labels on an agent at its start (`paseo run --label k=v`) and later (`paseo agent update <id> --label
  k=v`). The app gets them live (`Agent.labels`, `app/src/paseo/contract.ts:44`). Paseo has no command line to
  write agent metadata; its own keys use the `paseo.` prefix.

## Prior art
- Slack sidebar sections, Discord categories: one list, named sections, a thing sits in one section.
- ChatGPT and Claude Projects: chats grouped by what they are for; a chat with none stays in a plain list.
- Kubernetes labels: a key=value on the object, set by any client; the reader groups and filters by it.

## Done when
1. One reader of the purpose: a chat is an agent that is not archived, not a lead (`role=lead`) and not a sub-agent
   (`paseo.parent-agent-id`). Its purpose is its label `purpose` (a short word); none: no purpose. Tests cover each case.
2. A new item on the Rail, Chats, beside the missions toggle. It opens a chats menu built like the missions menu:
   one group per Paseo project (the agent's `project`), each row the chat's name, its purpose as a tag, a state dot
   and a mark when it waits on the human. A tap opens the chat. A phone (no Rail) switches between Missions and Chats
   at the head of the menu. Live as agents and labels change.
3. A chat draws as a mission's chat does (the same timeline, composer, sub-agents and asks), only with no progress
   line: the human, "render and everything ... the same".
4. From the app: a chat's menu sets or clears its purpose (writes the label through the daemon, as
   `paseo agent update --label` does). A new chat can be started in a purpose.
5. Checks pass (`tinker check: OK`, style, the browser tests through offload), a cross-review of each diff, shipped
   and live in the app.

## Out
- A change of the `mission` command line output or the ledger format.
- What a purpose does beyond grouping (its own rules, a schedule, a skill). Each one is its own leg, after the human
  names it.
- Sub-agents: they stay under their lead.

## Rules
- Files another live mission claims (`mission who`): agree with its lead first (`mission send`). Today mission/app
  claims `app/src/routes.tsx`, `app/src/paseo/contract.ts`, `app/src/paseo/bridge.server.ts`; mission/bugee claims
  `app/src/shell/rail.tsx`.
- One small commit per change; a cross-review before a leg is done.

## Must not
- Write a secret, a host name, a home path, a user name or an email in the repo. The repo is public.
- Change `~/.local/bin`, `~/.claude/settings.json` or the live Paseo daemon without the human's yes.

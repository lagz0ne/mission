# Handoff for mission/isolated

Written 2026-12-17 by the isolated lead. See `docs/missions/isolated.md`.

## Transferred on 2026-12-17
The human combined these missions. Continue from [the plugin handoff](plugin-paseo.md)
and the isolation branch of `mission road mission/plugin-paseo`. The six original commits
through 94d91a2 and the approved criteria are preserved. The notes below describe the
original scratch work. No live switch was approved.

## Goal
Keep personal context out of every Paseo lead on start, resume and switch.
Compare the same work on two hosts with different personal settings. Check each lead's
effective instructions, skills, tools and guard behavior against the project and Mission.
The human approved all harnesses, including custom ones. Live rollout needs separate approval.

## Done
The approved page is in 51af6fb. Live rollout remains off.

## In flight
The original clean-home.open checks passed at b228e86.
Next test a real provider on a scratch daemon, including the OpenCode bridge configuration.
Only a scratch plugin should set `MISSION_ISOLATED_ROOT` to a private absolute directory.
The hook tests use provider names and a child process. Real harnesses remain unverified.
Check daemon prompts, later plugins and provider switch history separately.
Paseo adds these outside the open hook. Test with scratch accounts and fresh history.
Use a dedicated scratch daemon with only trusted plugins. Paseo combines tools and
MCP servers from all plugins after the hook. Check the resulting session.
The human clarified on 2026-12-17 that cross-model review is optional.

## How
Run `bun install --frozen-lockfile`, then `bun test test/isolated.test.ts` and `bun test`.
Use the active plugin handoff for shipping and coordination.
Keep sign-ins and live agents untouched.

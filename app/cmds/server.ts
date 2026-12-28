import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { serve, ws } from "@tinkered/bun";
import { createScope, operation } from "@tinkered/core";

import { defineMain } from "~/base/main";
import { observeServerPanics } from "~/base/panics.server";
import { health } from "~/components/health";
import { routes } from "~/components/requests/index.server";
import { telemetry } from "~/components/telemetry/index.server";

import { board } from "@/board";
import { runCapSeconds } from "@/board/contract";
import { ledgers } from "@/board/ledgers.server";
import { missionLife } from "@/board/lifecycle.server";
import { menus } from "@/board/order";
import { orderServer } from "@/board/order.server";
import { missionPage } from "@/board/page.server";
import { scratchMake } from "@/chats/scratch.server";
import { firstData, screenPaths, screens } from "@/first.server";
import { gate, gateRoutes, guard } from "@/gate.server";
import { inspect } from "@/inspect";
import { inspectServer } from "@/inspect/inspect.server";
import { accountAdd } from "@/paseo/account-add.server";
import { accountArchive } from "@/paseo/account-archive.server";
import { accountBook, accountFollow } from "@/paseo/account-live.server";
import { accountMove, accountWork } from "@/paseo/account-move.server";
import { accountProbe, accountProbes } from "@/paseo/account-probe.server";
import { oldChats, reloadChats } from "@/paseo/account-reload.server";
import { accountRetire } from "@/paseo/account-retire.server";
import { tokenSave } from "@/paseo/account-token.server";
import { accountCall, accountChange } from "@/paseo/accounts.server";
import { attachment, attachmentPicture } from "@/paseo/attachment.server";
import { bridge } from "@/paseo/bridge";
import { paseoServer } from "@/paseo/bridge.server";
import { cloudflare } from "@/paseo/cloudflare.server";
import { enginesRead, enginesSet } from "@/paseo/engines.server";
import {
  githubJob,
  githubRemove,
  githubSign,
  githubStop,
  githubUses,
} from "@/paseo/github-acts.server";
import { githubFollow } from "@/paseo/github.server";
import { harnessRead, harnessSet } from "@/paseo/harness.server";
import { readyRead } from "@/paseo/machine-ready.server";
import { missionUses } from "@/paseo/mission-uses.server";
import { moveRead } from "@/paseo/move-check.server";
import { pairAccount } from "@/paseo/pairing.server";
import { profileSignIn, profilesRead, usageRead } from "@/paseo/profiles.server";
import { rolesRead, rolesSet } from "@/paseo/roles.server";
import { strategyRead, strategySet } from "@/paseo/strategy.server";
import { checkUpdates, updateWorker } from "@/paseo/updates.server";
import { push } from "@/push";
import { pushServer } from "@/push/push.server";
import { questionServer } from "@/questions/keeper.server";
import { buildServer, builds } from "@/shell/build";
import { link, pong } from "@/shell/wake";
import { terms } from "@/terms/contract";
import { termsServer } from "@/terms/owners.server";

import { files, pages, shellPage } from "./pages";
import { entrance, protectedPages } from "./proxy";

/**
 * The env's defaults: the dev port when `PORT` is unset, and the ledgers the board reads when
 * `APP_LEDGER_DIR` is unset: the repo's scrubbed fixtures, never a real ledger folder. (Not
 * `MISSION_LEDGER_DIR`: that one names the live ledgers of the command line.)
 */
const defaults = {
  PORT: "4318",
  APP_LEDGER_DIR: new URL("../../test/fixtures/ledgers", import.meta.url).pathname,
  /** Paseo's daemon at its own default port; the server holds the one link to it. */
  PASEO_URL: "ws://127.0.0.1:6767/ws",
  /** Every interface, as Bun's own default; a hosted server sets HOST. */
  HOST: "0.0.0.0",
};

/** A tab's telemetry batch while telemetry is off: taken and dropped, so the tab does not keep it to send again. */
export const telemetryOff = operation({
  label: "telemetry.off",
  run: () => ({ ok: true, telemetry: "off" }),
});

/** Each screen with its first data in the page (src/first.server.ts); dev has no built page (Vite serves it). */
const firstScreens = shellPage
  ? {
      table: screens,
      paths: [...screenPaths, "/login"],
      capsules: [firstData({ shell: shellPage })],
    }
  : { table: {}, paths: [], capsules: [] };

/** The page the server serves, for the build it names (src/shell/build.ts); none in dev. */
const servedPage = shellPage ?? "";

/** The host starts the server; importing this command opens nothing. */
export default defineMain(async ({ env, args, signal, stdout, stderr, exit }) => {
  if (args.length) {
    stderr.write("Usage: bun cmds/host.ts\n");
    exit(64);
    return { closed: Promise.resolve() };
  }

  // Behind a TLS proxy the request URL is http: calls and tab batches must come from the public
  // origin. Empty (`PUBLIC_ORIGIN=` from a compose file or an env form) counts as unset.
  const origin = env.PUBLIC_ORIGIN || undefined;
  /** Each service on the socket refuses a call or a read with no session. */
  const onStart = [guard];
  /** A built server sends telemetry from a worker thread; dev and tests keep it on this thread. */
  const sends = {
    service: env.OTEL_SERVICE_NAME,
    tracesUrl: env.VICTORIA_TRACES_URL === undefined ? undefined : new URL(env.VICTORIA_TRACES_URL),
    logsUrl: env.VICTORIA_LOGS_URL === undefined ? undefined : new URL(env.VICTORIA_LOGS_URL),
    console: stdout,
    level: env.LOG_LEVEL === undefined ? undefined : Number(env.LOG_LEVEL),
    history: env.SPAN_HISTORY === undefined ? undefined : Number(env.SPAN_HISTORY),
    origin,
  };
  // Telemetry is off when the env names no collector (the human, 12-16: "it should be off without the capsule to start
  // the service"): the server starts all the same, and a tab's batch is dropped (telemetryOff).
  const telemetryOf = () => {
    if (!env.OTEL_SERVICE_NAME || !env.VICTORIA_TRACES_URL || !env.VICTORIA_LOGS_URL) {
      return { capsules: [], route: telemetryOff };
    }

    const on =
      env.NODE_ENV === "production"
        ? telemetry.thread({ ...sends, worker: new URL("./telemetry-worker.js", import.meta.url) })
        : telemetry.server(sends);
    return { capsules: [on], route: on.route };
  };

  const sink = telemetryOf();

  const socket = ws.server({
    path: "/rpc",
    services: [
      board.api,
      board.live,
      board.pins,
      menus.api,
      menus.live,
      bridge.api,
      bridge.live,
      push.api,
      inspect.api,
      inspect.live,
      builds.live,
      link.api,
      terms.api,
      terms.live,
    ],
    origin,
    // a message with photos goes inline as base64: take what Paseo's daemon takes (100 MiB), not Tinker's 1 MiB
    maxPayload: 100 * 1024 * 1024,
    // a file for an agent (file-contract.ts) goes on to its host before the answer: a slow link takes its time
    uploadDeadline: 30 * 60_000,
  });
  // All paths use the guarded handler when the sign-in proxy supplies a private header.
  const accessFor = () => {
    const file = env.APP_PROXY_SECRET_FILE;
    if (env.NODE_ENV !== "production" || env.APP_GATE !== "off" || file === undefined) {
      return {
        entry: entrance({ socket, door: null }),
        verified: null,
        files: [],
        pages,
        paths: firstScreens.paths,
      };
    }

    const verified = new WeakSet<Request>();
    return {
      entry: entrance({ socket, door: { file, stderr, passed: verified } }),
      verified,
      files: [protectedPages({ assets: pages })],
      pages: {},
      paths: [...firstScreens.paths, "/*"],
    };
  };
  const access = accessFor();
  const table = routes({
    stop: signal,
    table: {
      "GET /api/health": health,
      "POST /api/telemetry": sink.route,
      // a picture in an agent's turn, from Paseo's attachments through the daemon
      "GET /api/attachment": attachment,
      ...gateRoutes,
      ...firstScreens.table,
    },
  });
  // The ledgers, read by the mission tools on this machine's disk (`server/disk.ts` of the repo).
  const store = ledgers({
    dir: { ...defaults, ...env }.APP_LEDGER_DIR,
    host: hostOf({ backend: disk }),
  });
  // A mission's page and worktree, for its panel: where the mission config file puts its project.
  const page = missionPage({
    env,
    ledgers: { ...defaults, ...env }.APP_LEDGER_DIR,
    host: hostOf({ backend: disk }),
  });

  // A mission's lifecycle (new, start, retire, worktree): the server runs the command line the human runs
  // (APP_MISSION_BIN, else `mission` where the user has it). Each line it says is an item done: it is stopped when it
  // goes quiet for 120 s (a worktree's setup can take long, and says its line when done), or after runCapSeconds.
  async function tell(args: unknown[], server?: string): Promise<boolean> {
    const scope = await app.ready;
    const result = await scope.run(daemonSide.call, {
      input: { method: "sendAgentMessage", args, server },
    });
    return result.kind === "done";
  }
  const life = missionLife({
    env,
    host: hostOf({ backend: disk }),
    cli: { tell, argv: [], itemSeconds: 120, capSeconds: runCapSeconds, env },
  });
  // Paseo: the server holds the one link to the daemon (`PASEO_URL`, or Mission's own when the config file says
  // "daemon": "own"); tabs get what they need.
  const daemonSide = paseoServer({ url: { ...defaults, ...env }.PASEO_URL, env });
  // Live server only: APP_TOKEN_PROBES=1 checks enabled token logins every 30 min (account-probe.server.ts); "Probe now" is
  // accounts.probe.
  const probes = accountProbes();

  const pushed = pushServer({ env });
  // The human's questions in the chats, with where their answers are (APP_STATE_DIR, else the user's data folder).
  const asked = questionServer({ env });
  // The missions menu's order: the same on every device, kept in a file of the user's config (APP_STATE_DIR).
  const ordered = orderServer({ env });
  const inspected = inspectServer({ env, files, picture: attachmentPicture });
  // Who owns each terminal: `terminals.jsonl` at the root of the ledgers, as the command line keeps it (src/terms).
  const owners = termsServer({
    dir: { ...defaults, ...env }.APP_LEDGER_DIR,
    host: hostOf({ backend: disk }),
  });

  const app = createScope({
    signal,
    capsules: [
      serve({
        port: Number({ ...defaults, ...env }.PORT),
        // The address it listens on: a hosted server listens where its proxy reaches it.
        hostname: { ...defaults, ...env }.HOST,
        pages: access.pages,
        paths: access.paths,
        websocket: access.entry,
        handlers: [table, ...access.files],
        development: env.NODE_ENV !== "production",
        stdout,
      }),
      ...sink.capsules,
      // The board: one call, read from the ledgers on each ask.
      store,
      life,
      page,
      board.api({
        implement: {
          "board.read": store.read,
          "mission.read": store.detail,
          "question.stands": store.stands,
          "ask.answer": store.answer,
          "mission.run": life.run,
          "doer.run": life.doer,
          "first.read": life.first,
          "first.move": life.move,
          "mission.page": page.read,
          "projects.read": page.projects,
          "project.add": page.add,
        },
        onStart,
      }),
      // The human takes a pin off: a line in the ledger of its chat. Their own questions are kept beside the ledgers.
      asked,
      board.pins({
        implement: {
          "pin.off": store.unpin,
          "question.move": asked.move,
          "question.seen": asked.seen,
        },
        onStart,
      }),
      // The live board: the missions and the pins, written as the ledgers change, read by each tab.
      board.live({ serve: true, onStart }),
      // The menu's order: live in each tab, set by a move in any of them.
      ordered,
      menus.api({ implement: { "order.set": ordered.set }, onStart }),
      menus.live({ serve: true, onStart }),
      // Paseo: the server's one link to the daemon; its agents live for each tab, and its calls.
      daemonSide,
      probes,
      updateWorker(),
      bridge.api({
        implement: {
          "agent.send": daemonSide.send,
          "agent.timeline": daemonSide.timeline,
          "agent.follow": daemonSide.follow,
          "agent.permit": daemonSide.permit,
          "daemon.call": accountCall,
          "daemon.observe": daemonSide.observe,
          "terminal.follow": daemonSide.termFollow,
          "terminal.input": daemonSide.termInput,
          "host.read": daemonSide.hostRead,
          "host.agents": daemonSide.hostAgents,
          "file.read": daemonSide.fileRead,
          "file.send": daemonSide.fileSend,
          "profiles.usage": usageRead,
          "profiles.pair": pairAccount,
          "profiles.change": accountChange,
          "profiles.read": profilesRead,
          "engines.read": enginesRead,
          "roles.read": rolesRead,
          "rolePrompts.read": life.prompts,
          "roles.set": rolesSet,
          "strategy.read": strategyRead,
          "ready.read": readyRead,
          "move.read": moveRead,
          "strategy.set": strategySet,
          "engines.set": enginesSet,
          "accounts.book": accountBook,
          "accounts.follow": accountFollow,
          "accounts.cloudflare": cloudflare,
          "accounts.github": githubFollow,
          "accounts.github.uses": githubUses,
          "accounts.github.signin": githubSign,
          "accounts.github.remove": githubRemove,
          "accounts.github.job": githubJob,
          "accounts.github.stop": githubStop,
          "accounts.probe": accountProbe,
          "accounts.add": accountAdd,
          "accounts.work": accountWork,
          "accounts.move": accountMove,
          "accounts.archive": accountArchive,
          "missions.uses": missionUses,
          "accounts.retire": accountRetire,
          "accounts.old": oldChats,
          "accounts.reload": reloadChats,
          "updates.check": checkUpdates,
          "harness.read": harnessRead,
          "harness.set": harnessSet,
          "profiles.signin": profileSignIn,
          "profiles.token": tokenSave,
          "scratch.make": scratchMake,
        },
        onStart,
      }),
      bridge.live({ serve: true, onStart }),
      // The terminals' owners: live for each tab, and the human's lines (own, end, hand).
      owners,
      terms.api({
        implement: { "terms.own": owners.own, "terms.end": owners.end, "terms.hand": owners.hand },
        onStart,
      }),
      terms.live({ serve: true, onStart }),
      // Push: a key pair the server makes at the first start, the devices that subscribed, and the notifications
      // when a mission asks or a lead's turn ends.
      pushed,
      push.api({
        implement: {
          "push.key": pushed.key,
          "push.subscribe": pushed.subscribe,
          "push.unsubscribe": pushed.unsubscribe,
          "push.test": pushed.test,
        },
        onStart,
      }),
      // Inspection of a live tab, asked on this machine (its socket): the asks the tabs read, their answers.
      inspected,
      inspect.api({
        implement: {
          "inspect.answer": inspected.answer,
          "inspect.piece": inspected.piece,
          "inspect.draw": inspected.draw,
        },
        onStart,
      }),
      inspect.live({ serve: true, onStart }),
      // The build it serves, live: a tab on another one offers the update (src/shell/build.ts). None in dev.
      buildServer({ page: servedPage }),
      builds.live({ serve: true, onStart }),
      // The socket's ping: a tab that woke asks it, and drops a socket with no answer (src/shell/wake.ts).
      link.api({ implement: { "link.ping": pong }, onStart }),
      // The gate: a password the server makes at the first start, kept in the machine's config.
      gate({ env, say: stdout, verified: access.verified }),
      ...firstScreens.capsules,
      access.entry,
      socket,
      table,
      ...access.files,
    ],
  });

  const live = await app.ready;
  live.onClose(observeServerPanics(exit.bind(null, 1), app.closed, stderr));
  return app;
});

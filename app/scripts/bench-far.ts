// The far bench: a chat of an agent here beside the same chat of an agent on a linked host, in the built app
// (dist/server) with two scratch Paseo daemons. The link between them goes through a proxy that holds each piece back,
// so a round trip takes the delay asked for. The agents are Paseo's own load-test ones: no provider runs, no account.
// Per run and way: from the tap (agent: its row in the agents' list; mission: its mission's row, whose lead it is) or the
// start of the page (cold: the mission's page opened by its address) to the first lines and to the newest one; then a
// new message on the agent's daemon, to its line on the page. "turns" counts how often the link changed direction while
// the chat opened: about two for each round trip that waits for the one before. With --away, the far host then goes
// silent, and later ends its link, for that many seconds while its chat is open: does the page keep its rows, say so,
// and catch up with each row once?
//   bun scripts/bench-far.ts [--runs 7] [--delays 0,50,150] [--ways agent,mission,cold] [--cpu 1] [--turns 4]
//     [--away 0] [--dist dist] [--out far-bench.json]
// Needs dist/ (bun run build) and the paseo command. Numbers on a shared box are rough (benchctl exec).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { chromium, type Browser, type Page } from "playwright";
import { z } from "zod";

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};

const options = {
  runs: Number(flag("runs", "7")),
  delays: flag("delays", "0,50,150").split(",").map(Number),
  ways: flag("ways", "agent,mission,cold").split(","),
  cpu: Number(flag("cpu", "1")),
  turns: Number(flag("turns", "4")),
  // how long the far host goes away in the check after the runs, in seconds; 0: no check
  away: Number(flag("away", "0")),
  dist: resolve(flag("dist", join(import.meta.dir, "../dist"))),
  out: resolve(flag("out", "far-bench.json")),
};

const top = mkdtempSync(join(tmpdir(), "bench-far-"));

const env = {
  PATH: process.env.PATH ?? "",
  HOME: join(top, "user"),
  PASEO_NODE_ENV: "development",
};

mkdirSync(env.HOME);

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const at = probe.address();
      probe.close(() => done(typeof at === "object" && at ? at.port : 0));
    });
  });

const ends: (() => unknown)[] = [];

/** A Paseo daemon of its own, with only the load-test provider. */
const daemon = async (name: string) => {
  const home = join(top, name);
  const port = await freePort();
  mkdirSync(home);
  const off = ["claude", "codex", "copilot", "opencode", "pi", "omp", "cursor", "gemini", "kiro"];
  const config = {
    daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false } },
    agents: { providers: Object.fromEntries(off.map((one) => [one, { enabled: false }])) },
  };
  writeFileSync(join(home, "config.json"), JSON.stringify(config));
  const paseo = (word: string) =>
    spawnSync("paseo", ["daemon", word, "--home", home], {
      encoding: "utf8",
      timeout: 120_000,
      env,
    });
  const started = paseo("start");
  if (started.status !== 0) throw new Error(`${name}: ${started.stdout}${started.stderr}`);
  ends.push(() => paseo("stop"));

  const client = new DaemonClient({
    url: `ws://127.0.0.1:${port}/ws`,
    clientId: `bench-far-${name}`,
    clientType: "browser",
    appVersion: "0.22.3",
  });
  await client.connect();
  ends.push(() => client.close());
  return { port, client };
};

/** The link: each piece goes on after half the delay, in order; it notes which way each one went. */
const link = { delay: 0, ways: [] as string[], bytes: 0 };

/** The far host away: "silent" holds each piece until it is back, "closed" ends the link and takes no new one. */
const away = { how: "", held: [] as (() => void)[], open: new Set<Socket>() };

const proxy = async (to: number) => {
  const port = await freePort();
  const carry = (from: Socket, on: Socket, way: string) => {
    from.on("data", (piece) => {
      link.ways.push(way);
      link.bytes += piece.length;
      if (away.how) away.held.push(() => on.writable && on.write(piece));
      else if (link.delay === 0) on.write(piece);
      else setTimeout(() => on.writable && on.write(piece), link.delay / 2);
    });

    from.on("error", () => on.destroy());
    from.on("close", () => setTimeout(() => on.destroy(), link.delay / 2));
  };

  const server = createServer((near) => {
    if (away.how === "closed") {
      near.destroy();
      return;
    }

    away.open.add(near);
    near.on("close", () => away.open.delete(near));

    const far = connect(to, "127.0.0.1");
    near.setNoDelay(true);
    far.setNoDelay(true);

    carry(near, far, "out");
    carry(far, near, "in");
  }).listen(port, "127.0.0.1");

  ends.push(() => server.close());
  return port;
};

/** A long made-up chat: the load-test agent's own stream (words, thinking, tool calls), some turns of it. */
const agentOn = async (client: DaemonClient, name: string) => {
  const cwd = join(top, "work-" + name);
  mkdirSync(cwd, { recursive: true });
  const labels = { role: "lead", project: "bench", mission: name + "-one" };
  const agent = await client.createAgent({
    ...{ provider: "mock", model: "ten-second-stream", cwd, title: "Bench " + name, labels },
  });

  const rest = async () => {
    for (let wait = 0; wait < 400; wait++) {
      const now = await client.fetchAgent({ agentId: agent.id });
      if (now?.agent.status === "idle") return;
      await Bun.sleep(100);
    }
    throw new Error(name + " did not come to rest");
  };

  for (let turn = 0; turn < options.turns; turn++) {
    await client.sendAgentMessage(agent.id, `Turn ${turn} of the long chat`);
    await Bun.sleep(500);
    await rest();
  }

  await client.setAgentModel(agent.id, "e2e-fast-stream");
  return { id: agent.id, rest };
};

const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

// In the page: the time of the tap, and when each thing first shows, looked at on each frame.
const watch = String.raw`(() => {
  const b = window.__far = { tap: 0, first: 0, newest: 0, tick: 0, want: "", agent: "" };
  addEventListener("click", () => { if (!b.tap) b.tap = Date.now(); }, true);
  const look = () => {
    const chat = b.agent && document.querySelector('[data-chat-agent="' + b.agent + '"]');
    if (chat) {
      if (!b.first && chat.querySelector("[data-item]")) b.first = Date.now();
      if (!b.newest && b.mark && chat.textContent.includes(b.mark)) b.newest = Date.now();
      if (!b.tick && b.want && chat.textContent.includes(b.want)) b.tick = Date.now();
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
})();`;

const Seen = z.object({ tap: z.number(), first: z.number(), newest: z.number(), tick: z.number() });

try {
  const home = await daemon("home");
  const far = await daemon("far");
  const through = await proxy(far.port);
  const [here, there] = await Promise.all([
    agentOn(home.client, "home"),
    agentOn(far.client, "far"),
  ]);

  await home.client.addHost({ connection: `tcp://127.0.0.1:${through}`, label: "far" });
  const Hosts = z.object({
    hosts: z.array(z.object({ serverId: z.nullish(z.string()), status: z.string() })),
  });
  const farHost = async () => Hosts.parse(await home.client.listHosts()).hosts[0];
  for (let wait = 0; (await farHost())?.status !== "online"; wait++) {
    if (wait > 300) throw new Error("the far host did not come online");
    await Bun.sleep(100);
  }
  const server = (await farHost())?.serverId ?? "";

  writeFileSync(
    join(top, "mission.json"),
    JSON.stringify({ projects: { bench: top }, ledgerDir: join(top, "ledgers") }),
  );
  mkdirSync(join(top, "ledgers", "bench"), { recursive: true });
  const leg = {
    ...{ t: new Date().toISOString(), by: "bench", kind: "leg", leg: "build", state: "now" },
    text: "Build it",
  };
  // "start-one" has no lead: its page is where each tap on a mission's row starts
  for (const slug of ["home-one", "far-one", "start-one"]) {
    writeFileSync(join(top, "ledgers", "bench", slug + ".jsonl"), JSON.stringify(leg) + "\n");
  }
  const app = Bun.spawn([join(options.dist, "server")], {
    env: {
      ...env,
      PORT: "0",
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      PASEO_URL: `ws://127.0.0.1:${home.port}/ws`,
      MISSION_CONFIG: join(top, "mission.json"),
      APP_LEDGER_DIR: join(top, "ledgers"),
      APP_STATE_DIR: join(top, "state"),
      APP_PASSWORD_FILE: join(top, "app-password"),
      OTEL_SERVICE_NAME: "mission-bench-far",
      VICTORIA_TRACES_URL: "http://127.0.0.1:9/traces",
      VICTORIA_LOGS_URL: "http://127.0.0.1:9/logs",
    },
    cwd: top,
    stdout: "pipe",
    stderr: "inherit",
  });
  ends.push(() => app.kill());
  const lines = app.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let said = "";
  while (!/listening on (\S+)/.test(said)) {
    const next = await lines.read();
    if (next.done) throw new Error("dist/server ended: " + said);
    said += next.value;
  }
  void (async () => {
    while (!(await lines.read()).done);
  })();
  const url = /listening on (\S+)/.exec(said)?.[1] ?? "";

  // the server made a password at its first start: sign in once, and give each tab the cookie
  const body = new FormData();
  body.set("password", (await Bun.file(join(top, "app-password")).text()).trim());
  const login = await fetch(new URL("/api/login", url), {
    method: "POST",
    body,
    redirect: "manual",
  });
  const cookie = /^([^=]+)=([^;]+)/.exec(login.headers.get("set-cookie") ?? "");
  if (!cookie) throw new Error("no sign-in: " + login.status);

  const browser: Browser = await chromium.launch();
  ends.push(() => browser.close());

  /** A phone-size browser of its own, signed in. */
  const signed = async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      serviceWorkers: "block",
    });
    const session = { name: cookie[1] ?? "", value: cookie[2] ?? "", url: new URL(url).origin };
    await context.addCookies([session]);
    return context;
  };

  let tick = 0;
  const once = async (side: "home" | "far", way: string) => {
    const [on, at, list] =
      side === "home" ? [home, here, "/agents"] : [far, there, "/hosts/" + server];
    const mission = `/m/bench/${side}-one`;

    // the newest line now: a message of this run, whose turn is over
    const mark = "mark-" + ++tick + "-end";
    await on.client.sendAgentMessage(at.id, mark);
    await Bun.sleep(300);
    await at.rest();

    const context = await signed();
    const page = await context.newPage();
    await page.addInitScript({ content: watch });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: options.cpu });
    try {
      const looks = `Object.assign(window.__far, { agent: "${at.id}", mark: "${mark}" })`;
      if (way === "cold") {
        await page.addInitScript({
          content: looks + "; window.__far.tap = performance.timeOrigin;",
        });
        Object.assign(link, { ways: [], bytes: 0 });
        await page.goto(new URL(mission, url).href);
      } else {
        await page.goto(new URL(way === "agent" ? list : "/m/bench/start-one#missions", url).href);

        const row = page.locator(`a[href$="${way === "agent" ? at.id : mission}"]:visible`).first();
        await row.waitFor({ timeout: 20_000 });
        await page.waitForTimeout(1500);

        await page.evaluate(looks);
        Object.assign(link, { ways: [], bytes: 0 });
        await row.tap();
      }
      await page.waitForFunction("window.__far.newest > 0", undefined, { timeout: 30_000 });

      const turns = link.ways.filter((way, i) => i > 0 && way !== link.ways[i - 1]).length;
      const kb = link.bytes / 1024;
      await page.waitForTimeout(1500);

      // a new line: its own daemon tells this client of it, and the page shows it
      const want = "tick-" + ++tick + "-end";
      await page.evaluate(`window.__far.want = "${want}"`);
      const born = new Promise<number>((done) => {
        const stop = on.client.subscribeAgentTimeline(at.id, (message) => {
          if (JSON.stringify(message).includes(want)) {
            done(Date.now());
            stop();
          }
        });
      });
      await Bun.sleep(300);
      await on.client.sendAgentMessage(at.id, want);
      const at0 = await born;
      await page.waitForFunction("window.__far.tick > 0", undefined, { timeout: 30_000 });
      const seen = Seen.parse(await page.evaluate("window.__far"));
      return {
        first: seen.first - seen.tap,
        newest: seen.newest - seen.tap,
        follow: seen.tick - at0,
        turns,
        kb,
      };
    } catch (failed) {
      await page.screenshot({ path: options.out + ".png" });
      throw failed;
    } finally {
      await context.close();
      await at.rest();
    }
  };

  // one of each not counted: the server's and the browser's first
  for (const way of options.ways) {
    await once("home", way);
    await once("far", way);
  }

  type Run = Awaited<ReturnType<typeof once>>;
  const results: Record<string, { median: Record<string, number>; runs: Run[] }> = {};
  const keep = (name: string, runs: Run[]) => {
    const of = (key: keyof Run) => Math.round(median(runs.map((run) => run[key])) * 10) / 10;
    results[name] = {
      median: {
        first: of("first"),
        newest: of("newest"),
        follow: of("follow"),
        turns: of("turns"),
        kb: of("kb"),
      },
      runs,
    };
    console.log(name, JSON.stringify(results[name]?.median));
  };

  for (const delay of options.delays) {
    link.delay = delay;
    for (const way of options.ways) {
      const runs: { home: Run[]; far: Run[] } = { home: [], far: [] };
      for (let run = 0; run < options.runs; run++) {
        runs.home.push(await once("home", way));
        runs.far.push(await once("far", way));
      }
      keep(`${way} home ${delay} ms`, runs.home);
      keep(`${way} far ${delay} ms`, runs.far);
    }
  }

  // The far host goes away while its chat is open, in the middle of an answer, and more is written there meanwhile. The
  // page keeps its rows, says so, and once the host is back has each row once, as a page opened afresh has them.
  const rowsOf = String.raw`(() => [...document.querySelectorAll('[data-chat-agent="${there.id}"] [data-item]')]
    .map((one) => one.textContent.replace(/\s+/g, " ").trim()))()`;
  const outSaid = `document.querySelector('[data-chat-agent="${there.id}"] [data-far-out]')`;
  const rows = async (page: Page) => z.array(z.string()).parse(await page.evaluate(rowsOf));
  const showsRow = (page: Page, text: string) =>
    page.waitForFunction(`${rowsOf}.some((row) => row.includes("${text}"))`, undefined, {
      timeout: 60_000,
    });

  /** What the far agent does while its host is away: the answer ends, then two short turns; the last one's mark. */
  const written = async (how: string) => {
    await there.rest();
    await far.client.setAgentModel(there.id, "e2e-fast-stream");

    const marks = [1, 2].map((each) => `away-${how}-${each}-end`);
    for (const mark of marks) {
      await far.client.sendAgentMessage(there.id, mark);
      await Bun.sleep(300);
      await there.rest();
    }
    return marks[1] ?? "";
  };

  /** The page's last rows beside those of a page opened afresh. */
  const compared = async (page: Page, fresh: Page) => {
    const [ours, theirs] = [await rows(page), await rows(fresh)];
    const most = Math.min(ours.length, theirs.length, 12);
    const same = JSON.stringify(ours.slice(-most)) === JSON.stringify(theirs.slice(-most));
    return { most, same, ours, theirs };
  };

  const goes = async (how: "silent" | "closed") => {
    const context = await signed();
    const page = await context.newPage();
    const mission = new URL("/m/bench/far-one", url).href;

    try {
      await page.goto(mission);
      await page.waitForFunction(rowsOf + ".length > 0");
      await page.waitForTimeout(1500);

      await far.client.setAgentModel(there.id, "ten-second-stream");
      await far.client.sendAgentMessage(there.id, "A long answer, cut off");
      await Bun.sleep(4000);

      const gone = Date.now();
      away.how = how;
      if (how === "closed") for (const one of away.open) one.destroy();
      const before = await rows(page);
      const noticing = page
        .waitForFunction(outSaid, undefined, { timeout: options.away * 1000 })
        .then(
          () => Date.now() - gone,
          () => null,
        );

      const last = await written(how);
      const noticed = await noticing;
      await page.screenshot({ path: `${options.out}.${how}.png` });
      const kept = (await rows(page)).length >= before.length;
      await Bun.sleep(Math.max(0, options.away * 1000 - (Date.now() - gone)));

      const back = Date.now();
      away.how = "";
      for (const go of away.held.splice(0)) go();
      await showsRow(page, last);
      const caught = Date.now() - back;
      await page.waitForTimeout(3000);

      const fresh = await context.newPage();
      await fresh.goto(mission);
      await showsRow(fresh, last);
      await fresh.waitForTimeout(3000);

      const told = await page.evaluate(`Boolean(${outSaid})`);
      return { noticed, caught, kept, told, ...(await compared(page, fresh)) };
    } finally {
      away.how = "";
      await context.close();
    }
  };

  const outages: Record<string, Awaited<ReturnType<typeof goes>>> = {};
  if (options.away) {
    link.delay = 50;
    for (const how of ["silent", "closed"] as const) {
      const { ours, theirs, ...short } = (outages[how] = await goes(how));
      console.log("away", how, JSON.stringify(short));
      if (!short.same) console.log(JSON.stringify({ ours, theirs }, null, 1));
    }
  }

  await Bun.write(options.out, JSON.stringify({ options, results, outages }, null, 2));
} finally {
  for (const end of ends.toReversed()) await Promise.resolve(end()).catch(() => undefined);
  rmSync(top, { recursive: true, force: true });
}

process.exit(0);

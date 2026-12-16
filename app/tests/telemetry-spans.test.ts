import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { afterAll, beforeEach, expect, test } from "vite-plus/test";

import { telemetry } from "~/components/telemetry/index.server";

const tick = operation({ label: "spans.tick", run: () => 1 });

/** Keeps what the root sends, by path, so nothing leaves this machine. */
const sent: { traces: string[]; logs: string[] } = { traces: [], logs: [] };

const collector = Bun.serve({
  port: 0,
  fetch: async (request) => {
    const path = new URL(request.url).pathname === "/traces" ? "traces" : "logs";
    sent[path].push(await request.text());
    return new Response(null, { status: 204 });
  },
});

beforeEach(() => {
  sent.traces.length = sent.logs.length = 0;
});

afterAll(async () => {
  await collector.stop();
});

/** The two server sinks: this thread's, and the worker's (the built server's). */
const sinks = {
  server: (config: object) => telemetry.server({ ...config }),
  thread: (config: object) =>
    telemetry.thread({
      ...config,
      worker: new URL("../cmds/telemetry-worker.ts", import.meta.url),
    }),
};

/** Runs `tick` 20 times in a server root; returns its console lines and what it sent. */
const serve = async (
  make: (config: object) => ReturnType<typeof telemetry.server>,
  spans?: boolean,
) => {
  const written: string[] = [];
  const console = { write: (text: string) => void written.push(text) };
  const app = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      make({
        service: "spans-test",
        tracesUrl: new URL(`${collector.url}traces`),
        logsUrl: new URL(`${collector.url}logs`),
        console,
        ...(spans === undefined ? {} : { spans }),
      }),
    ],
  }).ready;
  for (let i = 0; i < 20; i += 1) app.run(tick);
  await app.close();

  const parse = (text: string) =>
    text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const lines = written.flatMap(parse);
  const logs = sent.logs.flatMap(parse);
  const names: string[] = sent.traces.flatMap((body) =>
    JSON.parse(body).resourceSpans.flatMap(
      (group: { scopeSpans: { spans: { name: string }[] }[] }) =>
        group.scopeSpans.flatMap((scope) => scope.spans.map((span) => span.name)),
    ),
  );
  return {
    lines: lines.filter((line) => line.msg === "core.span").length,
    logs: logs.filter((line) => line.msg === "core.span").length,
    traces: names.filter((name) => name === "spans.tick").length,
  };
};

for (const [name, make] of Object.entries(sinks)) {
  test(`${name}: no core.span line on the server by default: the span goes out as a trace alone`, async () => {
    expect(await serve(make)).toEqual({ lines: 0, logs: 0, traces: 20 });
  });

  test(`${name}: \`spans: true\` writes each span's core.span line and log record, as before`, async () => {
    const got = await serve(make, true);

    expect(got.traces).toBe(20);
    expect(got.lines).toBeGreaterThanOrEqual(20);
    expect(got.logs).toBeGreaterThanOrEqual(20);
  });
}

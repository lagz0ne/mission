import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope, operation, rpc, transport } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { gate, guard, login, loginPage, signedIn } from "@/gate.server";

// A service the gate keeps, as Mission's services are kept on the socket (cmds/server.ts).
const ping = rpc({ "gate.test.ping": { input: z.string(), output: z.string() } });

const pong = operation({
  label: "gate.test.pong",
  input: z.string(),
  run: (_, { input }) => input,
});

/**
 * A built server's gate whose password file holds `password`; with null, a dev server's (no gate). `said` keeps what
 * the gate prints.
 */
async function server(password: string | null, said: string[] = [], verified: WeakSet<Request> | null = null) {
  const file = (await mkdtemp(tmpdir() + "/mission-gate-")) + "/app-password";
  if (password !== null) await Bun.write(file, password + "\n");

  const env =
    password === null
      ? {}
      : { NODE_ENV: "production", APP_PASSWORD_FILE: file, PUBLIC_ORIGIN: "https://mission.test" };
  return createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      gate({ env, verified, say: { write: (line: string) => said.push(line) } }),
      ping({ implement: { "gate.test.ping": pong }, onStart: [guard] }),
      memory.server({ services: [ping] }),
    ],
  }).ready;
}

/** A request to the server, as the browser sends it. */
const ask = (path: string, init: RequestInit = {}) =>
  transport.request(new Request(`https://mission.test${path}`, init));

const form = (password: string) => {
  const body = new FormData();
  body.set("password", password);
  return { method: "POST", body };
};

test("the right password gets a signed cookie that lets the socket in; a wrong one goes back to the form", async () => {
  const scope = await server("pw-right");

  const wrong = await scope.run(login, { input: {}, tags: [ask("/api/login", form("pw-wrong"))] });
  expect(wrong.status).toBe(303);
  expect(wrong.headers.get("location")).toBe("/login?wrong");
  expect(wrong.headers.get("set-cookie")).toBeNull();

  const right = await scope.run(login, { input: {}, tags: [ask("/api/login", form("pw-right"))] });
  const cookie = right.headers.get("set-cookie") ?? "";
  expect(right.headers.get("location")).toBe("/");
  expect(cookie).toMatch(
    /^mission=\d+\.[\w-]+; Path=\/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure$/,
  );

  const session = cookie.split(";")[0] ?? "";
  expect(await scope.run(signedIn, { input: session })).toBe(true);
  expect(await scope.run(signedIn, { input: "" })).toBe(false);
  expect(await scope.run(signedIn, { input: session.slice(0, -2) + "xx" })).toBe(false);
  // a session the same password signed, but long run out
  const old = new Bun.CryptoHasher("sha256", "pw-right").update("1").digest("base64url");
  expect(await scope.run(signedIn, { input: `mission=1.${old}` })).toBe(false);
  await scope.close();
});

test("the socket refuses a call with no session; with no password the gate is open", async () => {
  const closed = await server("pw-right");
  const tab = await createScope({
    capsules: [memory.client({ peer: closed }), ping({ remote: memory.client })],
  }).ready;
  const refused = await tab
    .run(ping["gate.test.ping"], { input: "hi" })
    .catch((error: unknown) => error);
  expect(ping.fault.is(refused) && refused.fault).toBe("refused");
  await tab.close();
  await closed.close();

  const open = await server(null);
  const inside = await createScope({
    capsules: [memory.client({ peer: open }), ping({ remote: memory.client })],
  }).ready;
  expect(await inside.run(ping["gate.test.ping"], { input: "hi" })).toBe("hi");
  await inside.close();
  await open.close();
});

test("the socket guard rejects a request that never passed the proxy check", async () => {
  const backend = await server(null, [], new WeakSet());
  const tab = await createScope({
    capsules: [memory.client({ peer: backend }), ping({ remote: memory.client })],
  }).ready;

  const refused = await tab
    .run(ping["gate.test.ping"], { input: "hi" })
    .catch((error: unknown) => error);
  expect(ping.fault.is(refused) && refused.fault).toBe("refused");
  await tab.close();
  await backend.close();
});

test("the sign-in page shows the form, says a wrong password, and sends a signed-in tab to the app", async () => {
  const scope = await server("pw-right");

  const page = await scope.run(loginPage, { input: {}, tags: [ask("/login")] });
  const text = await page.text();
  expect(text).toContain('<form method="post" action="/api/login">');
  expect(text).not.toContain("Not the password.");

  const again = await scope.run(loginPage, { input: { wrong: "" }, tags: [ask("/login?wrong")] });
  expect(await again.text()).toContain("Not the password.");

  const right = await scope.run(login, { input: {}, tags: [ask("/api/login", form("pw-right"))] });
  const session = (right.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const inside = await scope.run(loginPage, {
    input: {},
    tags: [ask("/login", { headers: { cookie: session } })],
  });
  expect(inside.headers.get("location")).toBe("/");
  await scope.close();
});

test("at its first start a built server makes the password, keeps it for this user only, and says where, not what", async () => {
  const folder = await mkdtemp(tmpdir() + "/mission-gate-");
  const file = folder + "/mission/app-password";
  const said: string[] = [];
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      gate({
        env: { NODE_ENV: "production", APP_PASSWORD_FILE: file },
        say: { write: (line: string) => said.push(line) },
      }),
    ],
  }).ready;

  const made = (await Bun.file(file).text()).trim();
  expect(made).toMatch(/^[\w-]{24}$/);
  expect(((await stat(file)).mode & 0o777).toString(8)).toBe("600");
  expect(said).toEqual([`mission: made the sign-in password at first start; it is in ${file}\n`]);
  expect(said.join("")).not.toContain(made);

  const body = new FormData();
  body.set("password", made);
  const right = await scope.run(login, {
    input: {},
    tags: [
      transport.request(new Request("http://mission.test/api/login", { method: "POST", body })),
    ],
  });
  expect(right.headers.get("set-cookie")).not.toContain("Secure");
  await scope.close();
});

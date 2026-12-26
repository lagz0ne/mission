import { timingSafeEqual } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { capsule, operation, resource, tag, transport } from "@tinkered/core";
import { z } from "zod/mini";

/**
 * The gate: one password, made by the server at its first start and kept in the machine's config, never in the repo.
 * A right password gets a cookie the server signs with it (HMAC, as a signed session cookie in Express or Rails):
 * the server keeps no session, a restart keeps everyone in, and a new password signs everyone out.
 * The cmd gives its env (it reads no process.env):
 * - a built server (NODE_ENV=production) has a gate, unless APP_GATE=off (the bench, a local check); dev and tests
 *   have none;
 * - APP_PASSWORD_FILE: the password's file; by default the user's config folder, mission/app-password;
 * - PUBLIC_ORIGIN: an https origin makes the cookie https-only.
 */
export const env = tag<Readonly<Record<string, string | undefined>>>({
  label: "gate.env",
  default: {},
});

/** Where the gate says it made the password (the server's stdout). */
const say = tag<{ write(chunk: string): unknown } | null>({ label: "gate.say", default: null });

/** Only the request itself proves it entered through the configured proxy. */
export const verified = tag<WeakSet<Request> | null>({ label: "gate.verified", default: null });

/** The password's file, or null with no gate. */
const fileOf = resource({
  label: "gate.file",
  depends: { env },
  factory: ({ env }) => {
    if (env.NODE_ENV !== "production" || env.APP_GATE === "off") return null;

    const home = env.XDG_CONFIG_HOME || `${env.HOME}/.config`;
    return env.APP_PASSWORD_FILE || `${home}/mission/app-password`;
  },
});

/** The password: read from its file, or made at the first start and written there for this user only. Never printed. */
export const password = resource({
  label: "gate.password",
  depends: { file: fileOf, say },
  factory: async ({ file, say }) => {
    if (file === null) return null;
    const kept = (
      await Bun.file(file)
        .text()
        .catch(() => "")
    ).trim();
    if (kept) return kept;

    const made = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64url");
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await Bun.write(file, made + "\n");
    await chmod(file, 0o600);
    say?.write(`mission: made the sign-in password at first start; it is in ${file}\n`);
    return made;
  },
});

/** A session lasts 30 days: a phone's app stays in. */
const month = 30 * 24 * 3600;

/** Whether a request's Cookie header holds a session this password signed that has not run out. */
export const signedIn = operation({
  label: "gate.signedIn",
  input: z.string(),
  depends: { password },
  run: async ({ password }, { input, clock }) => {
    if (password === null) return true;

    const [until = "", mac = ""] = (/(?:^|;\s*)mission=([^;]+)/.exec(input)?.[1] ?? "").split(".");
    const want = new Bun.CryptoHasher("sha256", password).update(until).digest("base64url");
    const fresh = Number(until) > clock.currentTimeMillis();
    return (
      fresh && mac.length === want.length && timingSafeEqual(Buffer.from(mac), Buffer.from(want))
    );
  },
});

/** The guard of each service on the socket: a call or a read with no session is refused. */
export const guard = operation({
  label: "gate.guard",
  input: transport.hook.start,
  depends: { request: transport.request, signedIn, verified },
  run: async ({ request, signedIn, verified }, { input }) => {
    if (verified && !verified.has(request)) return input.refuse({ signIn: true });
    const ok = await signedIn.run({ input: request.headers.get("cookie") ?? "" });
    return ok ? undefined : input.refuse({ signIn: true });
  },
});

/** POST /api/login: the right password gets the cookie and goes to the app; a wrong one goes back to the form. */
export const login = operation({
  label: "gate.login",
  input: z.object({}),
  depends: { password, env, request: transport.request },
  run: async ({ password, env, request }, { clock }) => {
    const form = await request.formData().catch(() => new FormData());
    const given = Buffer.from(String(form.get("password") ?? ""));
    const key = Buffer.from(password ?? "");
    const right = password !== null && given.length === key.length && timingSafeEqual(given, key);
    if (!right) return new Response(null, { status: 303, headers: { location: "/login?wrong" } });

    const until = String(clock.currentTimeMillis() + month * 1000);
    const mac = new Bun.CryptoHasher("sha256", password).update(until).digest("base64url");
    const secure = (env.PUBLIC_ORIGIN ?? "").startsWith("https:") ? "; Secure" : "";
    const flags = `Path=/; Max-Age=${month}; HttpOnly; SameSite=Lax${secure}`;
    return new Response(null, {
      status: 303,
      headers: { location: "/", "set-cookie": `mission=${until}.${mac}; ${flags}` },
    });
  },
});

/** The sign-in page: one password field, in the app's ink, with no script. */
const form = `<!doctype html>
<html lang="en" class="dark"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<meta name="theme-color" content="#1a1a1a" /><link rel="icon" href="/icon.svg" type="image/svg+xml" /><title>mission</title>
<style>
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#15171B;color:#FBF8EE;font:15px system-ui,sans-serif}
form{display:grid;gap:10px;width:min(320px,86vw)}
input,button{box-sizing:border-box;min-height:32px;font:inherit;font-size:14px;padding:4px 8px;border-radius:5px;border:1px solid #3a3d44;background:transparent;color:inherit}
@supports (-webkit-touch-callout:none){input{font-size:16px}}
button{background:#FBF8EE;color:#15171B;border:0;font-weight:600}
p{margin:0;color:#D63A2C;font-size:13px}
</style></head><body><form method="post" action="/api/login">
<svg viewBox="0 0 32 32" width="40" height="40" aria-hidden="true"><polyline points="6.5,25.5 6.5,7.5 16,18.5 25.5,7.5 25.5,17.6" fill="none" stroke="currentColor" stroke-width="4.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="25.5" cy="25" r="3.3" fill="#D63A2C"/></svg>
<input type="password" name="password" autocomplete="current-password" aria-label="Password" placeholder="Password" autofocus required />
<!--wrong--><button>Sign in</button></form></body></html>`;

/** GET /login: the form; signed in already, or with no gate, the app. */
export const loginPage = operation({
  label: "gate.page",
  input: z.object({ wrong: z.optional(z.string()) }),
  depends: { password, request: transport.request, signedIn },
  run: async ({ password, request, signedIn }, { input }) => {
    const inside = await signedIn.run({ input: request.headers.get("cookie") ?? "" });
    if (password === null || inside)
      {return new Response(null, { status: 303, headers: { location: "/" } });}

    const wrong = input.wrong === undefined ? "" : "<p>Not the password.</p>";
    return new Response(form.replace("<!--wrong-->", wrong), {
      headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store" },
    });
  },
});

/** The gate's routes. */
export const gateRoutes = { "GET /login": loginPage, "POST /api/login": login } as const;

/** The gate: its password is made, or read, as the server starts. */
export const gate = capsule({
  label: "gate",
  config: { env, say, verified },
  exports: { guard, signedIn },
  hooks: {
    async start({ next, load }) {
      await next();
      await load(password, { role: "state", explain: "The password, made at the first start" });
    },
  },
});

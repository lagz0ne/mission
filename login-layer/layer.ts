// Standalone loopback bridge. One process owns the queue and the per-login block markers.
import { createHash, X509Certificate } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LAYER, privateDir, PROXY, random, save, valid } from "./common.ts";

// React Native contributes a different signal type to Request and fetch in the
// full project. This file runs in Bun, where both factories produce request signals.
declare const AbortSignal: {
  timeout(ms: number): Request["signal"];
  any(signals: (Request["signal"] | AbortController["signal"])[]): Request["signal"];
};

type Login = { name: string; provider: string };
type Route = { project: string; mission: string; role: string; login: string; models: string[] };
const digest = (key: string) => createHash("sha256").update(key).digest("hex");
const append = (d: string, file: string, row: object) =>
  appendFileSync(join(d, file + ".jsonl"), JSON.stringify({ time: new Date().toISOString(), ...row }) + "\n", {
    mode: 0o600,
  });
const read = (path: string) => readFileSync(path, "utf8");
const block = (d: string, login: string) => join(d, "blocked", valid(login).toLowerCase());
const routePath = (d: string, agent: string) => join(d, "agents", valid(agent));
export const clearBlock = (d: string, login: string) => rmSync(block(d, login));
const keyPath = (d: string, key: string) => join(d, "keys", digest(key));
const ticketPath = (d: string, agent: string) => join(d, "tickets", valid(agent));
function checkLogins(logins: Login[]) {
  if (!Array.isArray(logins) || !logins.length || logins.some((l) => l.provider !== "codex"))
    throw Error("Codex only. Claude logins are refused.");
  const names = logins.map((l) => valid(l.name));
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw Error("Each login needs a distinct prefix.");
  return new Set(names);
}
export const loginsOf = (d: string) => checkLogins(JSON.parse(read(join(d, "logins.json"))));
export function setup(d: string, logins: Login[]) {
  checkLogins(logins);
  privateDir(d);
  for (const sub of ["agents", "keys", "tickets", "blocked", "auth", "stage"]) privateDir(join(d, sub));
  for (const key of ["internal", "management"]) {
    const file = join(d, key);
    if (!existsSync(file)) writeFileSync(file, random(), { mode: 0o600, flag: "wx" });
  }
  save(join(d, "logins.json"), JSON.stringify(logins));
}
function checked(d: string, r: Route) {
  if (!["manager", "lead", "reviewer", "doer"].includes(r.role)) throw Error("Unknown role.");
  if (r.login !== "" && !loginsOf(d).has(r.login)) throw Error("Unknown Codex login.");
  if (
    !Array.isArray(r.models) ||
    !r.models.length ||
    r.models.some((m) => typeof m !== "string" || !/^(gpt-|codex-)[a-zA-Z0-9._-]+$/.test(m))
  )
    throw Error("Expected an explicit list of Codex models.");
  return { project: valid(r.project), mission: valid(r.mission), role: r.role, login: r.login, models: r.models };
}
export function setRoute(d: string, agent: string, route: Route) {
  const path = routePath(d, agent);
  const prior = existsSync(path) ? JSON.parse(read(path)) : null;
  const current = checked(d, route);
  if (prior && (prior.role !== current.role || prior.project !== current.project || prior.mission !== current.mission))
    throw Error("End the old agent key before changing its assignment.");
  save(path, JSON.stringify({ ...current, id: prior?.id ?? random() }));
}
// Only the caller receives the plaintext. Each process of an agent has a key of its own: Paseo starts a second
// app-server to list the models, and that one must not end the key of the turn that runs.
export function issue(d: string, agent: string) {
  const { id } = JSON.parse(read(routePath(d, agent)));
  const key = agent + "." + random();
  save(keyPath(d, key), JSON.stringify({ agent, id }));
  return key;
}
export const expire = (d: string, key: string) => rmSync(keyPath(d, key), { force: true });
// What the builder's launcher holds for one assignment. The operator hands it over once. Only its hash stays here,
// in a file of its own: a builder that gives it up never writes a route.
export function grant(d: string, agent: string, port = LAYER) {
  const { id } = JSON.parse(read(routePath(d, agent)));
  const ticket = agent + "." + random();
  privateDir(join(d, "tickets"));
  save(ticketPath(d, agent), JSON.stringify({ id, ticket: digest(ticket) }));
  return { agent, owner: statSync(d).uid, port, ca: read(join(d, "layer-ca.pem")), ticket };
}
// Without its route no key or ticket works, also when the same name gets a route again: that one has a new id.
export function end(d: string, agent: string) {
  rmSync(routePath(d, agent));
  release(d, agent);
}
/** Ends the ticket and every session of an assignment. The route stays the operator's. */
function release(d: string, agent: string) {
  rmSync(ticketPath(d, agent), { force: true });
  for (const f of readdirSync(join(d, "keys"))) {
    const path = join(d, "keys", f);
    // A concurrent builder can expire its own key while we walk the directory.
    if (!/^[a-f0-9]{64}$/.test(f)) continue;
    try {
      if (JSON.parse(read(path)).agent === agent) rmSync(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
function bearer(headers: Headers) {
  if (
    [
      "x-api-key",
      "api-key",
      "x-goog-api-key",
      "proxy-authorization",
      "x-auth-token",
      "cookie",
      "x-management-key",
      "x-local-password",
    ].some((k) => headers.has(k))
  )
    return null;
  return /^Bearer ([a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\.[a-f0-9]{64})$/i.exec(headers.get("authorization") ?? "")?.[1] ?? null;
}
function lookup(d: string, key: string | null) {
  if (!key) return null;
  try {
    const { agent, id } = JSON.parse(read(keyPath(d, key)));
    const saved = JSON.parse(read(routePath(d, agent)));
    return id && saved.id === id ? checked(d, saved) : null;
  } catch {
    return null;
  }
}
/** The assignment that a ticket opens, or "". A session key opens none. */
function ticketed(d: string, ticket: string | null) {
  const agent = ticket?.split(".")[0] ?? "";
  if (!ticket || !agent) return "";
  try {
    const saved = JSON.parse(read(ticketPath(d, agent)));
    return saved.ticket === digest(ticket) && saved.id && saved.id === JSON.parse(read(routePath(d, agent))).id ? agent : "";
  } catch {
    return "";
  }
}
// All that a builder can ask of the services. Routes, blocks, logins and counts have no call here.
function builderCall(d: string, call: string, token: string | null) {
  const done = () => new Response(null, { status: 204 });
  if (call === "close") {
    if (!token || !lookup(d, token)) return local(401, "unauthorized");
    expire(d, token);
    return done();
  }
  const agent = ticketed(d, token);
  if (!agent) return local(401, "unauthorized");
  if (call === "launch") return Response.json({ key: issue(d, agent) }, { headers: { "cache-control": "no-store" } });
  release(d, agent);
  return done();
}
const local = (code: number, mark: string) =>
  Response.json({ error: { type: mark, message: "Mission " + mark } }, { status: code, headers: { "x-mission": mark } });
const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const limitField =
  /^(?:retry-after|x-codex-(?:primary|secondary)-(?:used-percent|reset-at|reset-after-seconds|window-minutes)|x-ratelimit-(?:limit|remaining|reset)-(?:requests|tokens))$/;
const trace = /(?:^|-)([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;

// The queue contains upstream secrets. Keep only correlated numeric limit fields.
function queueReader(d: string, base: string, tls: BunFetchRequestInitTLS) {
  const waiting = new Map<string, { login: string; until: number }>();
  // A single pop can cover streams that have yet to finish. Bound the sanitized
  // look-ahead by both time and count. Never keep a queue row or its source.
  type Reading = Record<string, number> | "unknown";
  const early = new Map<string, { limits: Reading; until: number }>();
  const auth = "Bearer " + read(join(d, "management"));
  let running = false;
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (waiting.size) {
        try {
          const res = await fetch(base + "/v0/management/usage-queue?count=128", {
            headers: { Authorization: auth },
            redirect: "error",
            tls,
            signal: AbortSignal.timeout(2500),
          });
          if (res.ok)
            for (const row of (await res.json()) as { trace_id: string; response_headers?: Record<string, string[]> }[]) {
              const id = row.trace_id,
                item = waiting.get(id);
              if (typeof id !== "string" || id.length !== 36 || !trace.test(id)) continue;
              const limits: Record<string, number> = {};
              for (const [key, values] of Object.entries(row.response_headers ?? {})) {
                const k = key.toLowerCase(),
                  v = values?.[0];
                if (limitField.test(k) && typeof v === "string" && /^\d{1,15}(?:\.\d+)?$/.test(v)) limits[k] = Number(v);
              }
              const reading = Object.keys(limits).length ? limits : "unknown";
              if (item) {
                append(d, "limits", { login: item.login, trace: id, limits: reading });
                waiting.delete(id);
              } else {
                for (const [key, entry] of early) {
                  if (early.size < 256 && entry.until > Date.now()) break;
                  early.delete(key);
                }
                early.set(id, { limits: reading, until: Date.now() + 60000 });
              }
            }
        } catch {
          /* A missing record never proves a limit. */
        }
        for (const [id, item] of waiting)
          if (Date.now() >= item.until) {
            append(d, "limits", { login: item.login, trace: id, limits: "unknown" });
            waiting.delete(id);
          }
        if (waiting.size) await Bun.sleep(300);
      }
    } finally {
      running = false;
    }
  }
  return (login: string, id: string | undefined) => {
    if (!id) return append(d, "limits", { login, limits: "unknown" });
    const found = early.get(id);
    early.delete(id);
    if (found && found.until > Date.now()) return append(d, "limits", { login, trace: id, limits: found.limits });
    waiting.set(id, { login, until: Date.now() + 6000 });
    void drain().catch(() => console.error("Cannot record limits."));
  };
}

export class CertificateError extends Error {}

function validity(service: "layer" | "proxy", { from, end }: { from: number; end: number }) {
  const now = Date.now();
  if (now < from) return service + "-certificate-not-yet-valid";
  if (now >= end) return service + "-certificate-expired";
  return "";
}

// Only fixed names and parsed dates reach the service journal.
export function certificates(d: string, service: "layer" | "proxy") {
  const load = (suffix: string) => {
    const name = service + suffix + ".pem";
    try {
      const pem = read(join(d, name));
      const cert = new X509Certificate(pem);
      const from = Date.parse(cert.validFrom);
      const end = Date.parse(cert.validTo);
      if (!Number.isFinite(from) || from >= end) throw new Error();
      console.error(name + " expires " + new Date(end).toISOString());
      return { pem, cert, from, end };
    } catch {
      throw new CertificateError("Missing or invalid certificate: " + name);
    }
  };
  const leaf = load(""),
    ca = load("-ca");
  const dates = { from: Math.max(leaf.from, ca.from), end: Math.min(leaf.end, ca.end) };
  const error = validity(service, dates);
  if (error) throw new CertificateError(error);
  return { leaf: leaf.pem, ca: ca.pem, pinned: leaf.cert.raw, ...dates };
}

// Allow the proxy to return an HTTP refusal until it starts streaming. After
// that its 15 s SSE comments count as progress even when the model is quiet.
export function start(d: string, port = LAYER, upstream = PROXY, deadlines = { firstMs: 600_000, idleMs: 60_000 }) {
  loginsOf(d);
  const base = "https://127.0.0.1:" + upstream,
    auth = "Bearer " + read(join(d, "internal"));
  const layer = certificates(d, "layer"),
    proxy = certificates(d, "proxy");
  const tls = {
    ca: proxy.ca,
    rejectUnauthorized: true,
    checkServerIdentity: (_host: string, peer: import("node:tls").PeerCertificate) =>
      proxy.pinned.equals(peer.raw) ? undefined : Error("Unexpected proxy certificate."),
  };
  const limits = queueReader(d, base, tls);
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    tls: { key: read(join(d, "layer.key")), cert: layer.leaf },
    idleTimeout: 30,
    maxRequestBodySize: 32 * 1024 * 1024,
    error: () => local(500, "layer-error"),
    async fetch(req, server) {
      const url = new URL(req.url);
      const call = /^\/builder\/(launch|close|end)$/.exec(url.pathname)?.[1];
      if (call && req.method === "POST" && !url.search) return builderCall(d, call, bearer(req.headers));
      if (req.method !== "POST" || url.pathname !== "/v1/responses" || req.headers.has("upgrade") || url.search)
        return local(404, "http-responses-only");
      const route = lookup(d, bearer(req.headers));
      if (!route) return local(401, "unauthorized");
      const { login, project, mission, role } = route;
      if (!login) return local(503, "no-route");
      const marker = block(d, login);
      let body;
      try {
        body = (await req.json()) as { model: string; stream: boolean; reasoning?: { effort?: string } };
      } catch {
        return local(400, "bad-request");
      }
      if (!body || body.stream !== true) return local(400, "stream-required");
      const model = body.model;
      if (!route.models.includes(model)) return local(403, "model-denied");
      const level = body.reasoning?.effort;
      const effort =
        typeof level === "string" && ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(level)
          ? level
          : null;
      const headers = new Headers({ authorization: auth, "content-type": "application/json", accept: "text/event-stream" });
      for (const k of [
        "user-agent",
        "originator",
        "session-id",
        "thread-id",
        "openai-beta",
        "x-client-request-id",
        "x-codex-turn-metadata",
        "x-codex-window-id",
      ]) {
        const value = req.headers.get(k);
        if (value) headers.set(k, value);
      }
      if (existsSync(marker)) return local(403, "blocked");
      server.timeout(req, 0);
      const timeout = new AbortController();
      const abort = () => timeout.abort();
      const failedStart = () => {
        const error = validity("proxy", proxy);
        if (error) {
          console.error(error);
          return local(503, error);
        }
        if (!timeout.signal.aborted) return local(503, "proxy-down");
        console.error("proxy-first-byte-timeout");
        return local(504, "proxy-first-byte-timeout");
      };
      const firstTimer = setTimeout(abort, deadlines.firstMs);
      let response;
      try {
        response = await fetch(base + "/v1/responses", {
          method: "POST",
          tls,
          headers,
          signal: AbortSignal.any([req.signal, timeout.signal]),
          timeout: false,
          redirect: "error",
          body: JSON.stringify({ ...body, model: login + "/" + model }),
        });
      } catch {
        clearTimeout(firstTimer);
        return failedStart();
      }
      const { status } = response;
      const id = trace.exec(response.headers.get("x-cpa-trace-id") ?? "")?.[1];
      const out = new Headers();
      for (const [k, v] of response.headers)
        if (limitField.test(k) || k === "content-type" || k === "x-cpa-trace-id") out.set(k, v);
      if (status === 401 || status === 403) {
        // The proxy names a trace once it has picked a login. Without one it refused the layer itself, and no login is to blame.
        if (!id) {
          clearTimeout(firstTimer);
          await response.body?.cancel();
          return local(502, "proxy-refused");
        }
        if (!existsSync(marker)) {
          writeFileSync(marker, String(status), { mode: 0o600, flag: "wx" });
          append(d, "alerts", { login, status, event: "blocked" });
        }
        out.set("x-mission", "blocked");
      }
      if (status === 429) out.set("x-mission", "full");
      if (!response.body) {
        clearTimeout(firstTimer);
        limits(login, id);
        return new Response(response.body, { status, headers: out });
      }

      // Forward bytes immediately. Only unfinished SSE lines are held for counting.
      const reader = response.body.getReader(),
        decoder = new TextDecoder();
      // Wait for one chunk before committing the HTTP status. Headers alone
      // do not prove that the proxy can deliver the start of the answer.
      let first;
      try {
        first = await reader.read();
        timeout.signal.throwIfAborted();
      } catch {
        limits(login, id);
        return failedStart();
      } finally {
        clearTimeout(firstTimer);
      }
      let tail = "",
        completed = false;
      const inspect = (line: string) => {
        if (!response.ok || completed || !line.startsWith("data:")) return;
        let event;
        try {
          event = JSON.parse(line.slice(5));
        } catch {
          return;
        }
        if (event?.type !== "response.completed" && event?.type !== "response.incomplete") return;
        completed = true;
        const u = event.response?.usage;
        append(d, "usage", {
          login,
          project,
          mission,
          role,
          model,
          effort,
          trace: id,
          input: count(u?.input_tokens),
          output: count(u?.output_tokens),
          cached: count(u?.input_tokens_details?.cached_tokens),
        });
      };
      let pending: typeof first | undefined = first;
      return new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            const timer = setTimeout(abort, deadlines.idleMs);
            try {
              const chunk = pending ?? (await reader.read());
              pending = undefined;
              timeout.signal.throwIfAborted();
              if (chunk.done) {
                inspect(tail + decoder.decode());
                limits(login, id);
                controller.close();
                return;
              }
              controller.enqueue(chunk.value);
              const lines = (tail + decoder.decode(chunk.value, { stream: true })).split("\n");
              tail = lines.pop() ?? "";
              for (const line of lines) inspect(line);
            } catch {
              limits(login, id);
              if (timeout.signal.aborted) {
                // The status is already on the wire. End the SSE stream with a
                // distinct error and keep the same fixed mark in the journal.
                console.error("proxy-idle-timeout");
                if (response.ok) {
                  const error = { code: "proxy-idle-timeout", message: "Mission proxy-idle-timeout" };
                  const event = { type: "response.failed", response: { status: "failed", error } };
                  controller.enqueue(
                    new TextEncoder().encode("\n\nevent: response.failed\ndata: " + JSON.stringify(event) + "\n\n"),
                  );
                  controller.close();
                  return;
                }
              }
              controller.error(new Error("Stream interrupted."));
            } finally {
              clearTimeout(timer);
            }
          },
          cancel() {
            return reader.cancel();
          },
        }),
        { status, headers: out },
      );
    },
  });
}

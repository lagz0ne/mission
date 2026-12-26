import { createHash, timingSafeEqual } from "node:crypto";
import { constants, open } from "node:fs/promises";

import type { Handler } from "@tinkered/bun";
import { type Capsule, capsule, tag } from "@tinkered/core";

const header = "x-mission-door";
const health = "/api/health";

const icons = new Set([
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
]);

type Door = {
  file: string;
  stderr: { write: (text: string) => unknown };
  passed: WeakSet<Request>;
};

const socket = tag<Capsule.Binding<Handler>>({ label: "proxy.socket" });
const door = tag<Door | null>({ label: "proxy.door" });

// The socket is serve's first handler for every request, including uploads. Nothing downstream
// receives the header. Each call or subscription checks the original upgrade request by identity.
export const entrance = capsule({
  label: "proxy.entrance",
  config: { socket: socket.required, door: door.required },
  hooks: {
    async start({ config, next, session }): Promise<Handler> {
      await next();
      const proxy = config.door;

      // Read the opened file once, outside operations and their traces. Keep only its fixed-size digest.
      const read = async () => {
        if (!proxy) return null;
        const handle = await open(
          proxy.file,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
            return null;
          }

          const word = (await handle.readFile("utf8")).trim();
          if (!/^[\x21-\x2b\x2d-\x7e]+$/.test(word)) return null;
          return createHash("sha256").update(word).digest();
        } finally {
          await handle.close();
        }
      };
      const expected = await read().catch(() => null);
      if (proxy && !expected) {
        proxy.stderr.write(
          "mission: APP_PROXY_SECRET_FILE needs a private, nonempty file. Protected requests refused.\n",
        );
      }

      const admit = (request: Request, value: string) => {
        if (!proxy) return true;
        const path = new URL(request.url).pathname;
        const get = request.method === "GET" || request.method === "HEAD";
        if (get && (path === health || icons.has(path))) return true;

        if (!expected) return false;
        const digest = createHash("sha256").update(value).digest();
        if (!timingSafeEqual(digest, expected)) return false;
        proxy.passed.add(request);
        return true;
      };

      const scope = session(
        {},
        { role: "handler", explain: "The socket inside the request guard" },
      );
      const inner = scope.resolve(config.socket);
      return {
        ...inner,
        takes: () => true,
        fetch(request, live, server) {
          const value = request.headers.get(header) ?? "";
          request.headers.delete(header);
          if (!admit(request, value)) return new Response(null, { status: 403 });

          if (proxy && request.method === "HEAD" && new URL(request.url).pathname === health) {
            return new Response(null);
          }
          return inner.fetch(request, live, server);
        },
      };
    },
  },
});

const assets = tag<Record<string, Response>>({ label: "proxy.assets" });

// Bun's prebuilt static responses skip handlers. When protected, serve them last, after the HTTP table.
export const protectedPages = capsule({
  label: "proxy.pages",
  config: { assets: assets.required },
  hooks: {
    async start({ config, next }): Promise<Handler> {
      await next();
      const pageAt = (path: string) => {
        const files = config.assets;
        if (icons.has(path)) return files[path];
        if (path.startsWith("/api/") || path.startsWith("/rpc/") || path === "/rpc") return;

        return files[path] ?? files[path.startsWith("/assets/") ? "/assets/*" : "/*"];
      };

      return {
        fetch(request) {
          if (request.method !== "GET" && request.method !== "HEAD") return;

          const file = pageAt(new URL(request.url).pathname);
          if (!file) return;

          const tag = file.headers.get("etag");
          const condition = request.headers.get("if-none-match");
          if (
            file.ok &&
            tag &&
            condition?.split(",").some((part) => {
              const value = part.trim();
              return value === "*" || value === tag || value === "W/" + tag;
            })
          ) {
            return new Response(null, { status: 304, headers: file.headers });
          }
          return file.clone();
        },
      };
    },
  },
});

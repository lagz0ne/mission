import { operation, transport } from "@tinkered/core";
import { z } from "zod/mini";

import { password, signedIn } from "@/gate.server";

import { link } from "./bridge.server";

/**
 * A picture in an agent's turn: Paseo keeps it in its attachments folder, named by its sha256, and the reply names it
 * as a file:// URL (Paseo's app reads it through its daemon). Only such a name is read, never another file: a folder
 * called paseo-attachments, no "." or ".." on the way, a sha256 and a picture's extension.
 */
const named =
  /^((?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)*\/paseo-attachments)\/([0-9a-f]{64}\.(?:png|jpe?g|gif|webp))$/;

/** What the daemon's readFile gives back, as far as a picture needs it. */
const read = z.object({ bytes: z.instanceof(Uint8Array), mime: z.string() });

/** How a picture's bytes begin (in hex), by its type: what a file is, whatever its name or its daemon says. */
const begins = new Map([
  ["image/png", /^89504e470d0a1a0a/],
  ["image/jpeg", /^ffd8ff/],
  ["image/gif", /^47494638(37|39)61/],
  ["image/webp", /^52494646.{8}57454250/],
]);

/** A picture's type by its first bytes, in hex; none: no picture. */
const typeOf = operation({
  label: "paseo.attachment.type",
  input: z.string(),
  run: (_, { input }) => [...begins].find(([, begin]) => begin.test(input))?.[0],
});

/**
 * The same picture for the server's own drawing of a tab (src/inspect/draw.server.ts): only such a name is read, only
 * a picture's bytes are given on, and none that is larger than `most`. Null: no picture. Who may ask was checked where
 * the tab's copy came in: the socket's guard refuses one with no session.
 */
export const attachmentPicture = operation({
  label: "paseo.attachment.picture",
  input: z.object({ path: z.string(), host: z.optional(z.string()), most: z.number() }),
  depends: { link, typeOf },
  run: async ({ link, typeOf }, { input, signal }) => {
    const [, dir, name] = named.exec(input.path) ?? [];
    if (!dir || !name) return null;

    // the drawing waits no longer (its signal): a daemon that never answers holds nothing open
    const over = new Promise<null>((done) =>
      signal.addEventListener("abort", () => done(null), { once: true }),
    );
    const file = await Promise.race([
      link.file(dir, name, input.most, input.host).catch(() => null),
      over,
    ]);
    if (!file || file.size > input.most || file.bytes.length < file.size) return null;

    const type = typeOf.run({ input: Buffer.from(file.bytes.subarray(0, 16)).toString("hex") });
    return type ? { type, body: file.bytes } : null;
  },
});

/** The chat's daemon owns the picture. Its hash and host identify the browser's cached copy. */
export const attachment = operation({
  label: "paseo.attachment",
  input: z.object({ path: z.string(), host: z.optional(z.string()) }),
  depends: { link, request: transport.request, password, signedIn },
  run: async ({ link, request, password, signedIn }, { input }) => {
    const inside =
      password === null || (await signedIn.run({ input: request.headers.get("cookie") ?? "" }));
    const [, dir, name] = named.exec(input.path) ?? [];
    if (!inside || !dir || !name) return new Response(null, { status: 404 });

    const file = read.safeParse(
      await link.call("readFile", [dir, name], input.host).catch(() => null),
    );
    if (!file.success) return new Response(null, { status: 404 });

    return new Response(file.data.bytes, {
      headers: {
        "content-type": file.data.mime,
        "cache-control": "private, max-age=31536000, immutable",
      },
    });
  },
});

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

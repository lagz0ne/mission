import { bytes, type RpcBody } from "@tinkered/core";
import { z } from "zod/mini";

// A file on the human's message (send-files.ts). Its bytes go from the tab to Mission's server on a POST of their own, and
// from there to the Paseo that holds the agent, which writes them on that machine; the message then carries only where
// they are, so the agent can read them. Mission's server keeps no bytes, only the names (sent-files.server.ts).

/** The largest file Mission's server takes: it holds one whole in memory. Paseo itself has no limit for a file. */
export const FILE_MAX_MB = 100;

export const FILE_MAX = FILE_MAX_MB * 1024 * 1024;

/** A picture kept with the message until send. Older outbox entries have only pixels and type. */
export const picture = z.object({
  mimeType: z.string(),
  data: z.string(),
  fileName: z.optional(z.string()),
});

/** A file as Paseo has it: `path` is on the machine of the Paseo that took it. A send takes it as an attachment. */
export const sentFile = z.object({
  type: z.literal("uploaded_file"),
  id: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  size: z.number(),
  path: z.string(),
});

export type SentFile = z.infer<typeof sentFile>;

export const fileSend = {
  input: z.object({
    agent: z.string().check(z.minLength(1)),
    server: z.optional(z.string()),
    /** as encodeURIComponent gives it: the value goes in a header, which takes no other letters */
    name: z.string(),
    mimeType: z.string(),
    file: bytes(z.custom<RpcBody>(), { max: FILE_MAX, types: ["application/octet-stream"] }),
  }),
  output: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("taken"), file: sentFile }),
    z.object({ kind: z.literal("failed"), error: z.string() }),
  ]),
};

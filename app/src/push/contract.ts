import { rpc } from "@tinkered/core";
import { z } from "zod/mini";

// Web Push (RFC 8030) with VAPID (RFC 8292): the server holds one key pair, a device subscribes with its public key,
// and the server sends to each device's push service. The calls a tab makes to subscribe and leave.

/** A device's subscription, as `PushSubscription.toJSON()` gives it in the browser. */
export const subscription = z.object({
  endpoint: z.url({ protocol: /^https?$/ }),
  keys: z.object({ p256dh: z.string(), auth: z.string() }),
});

export type Subscription = z.infer<typeof subscription>;

/** The push calls: the server's public key, a device kept, a device dropped. `off`: this server sends no push. */
export const pushApi = rpc({
  "push.key": {
    input: z.object({}),
    output: z.union([
      z.object({ kind: z.literal("on"), key: z.string() }),
      z.object({ kind: z.literal("off") }),
    ]),
  },
  "push.subscribe": {
    input: subscription,
    output: z.union([z.object({ kind: z.literal("kept") }), z.object({ kind: z.literal("off") })]),
  },
  /** A test note to each device: how many took it, how many were gone. */
  "push.test": {
    input: z.object({}),
    output: z.union([
      z.object({ kind: z.literal("sent"), sent: z.number(), dropped: z.number() }),
      z.object({ kind: z.literal("off") }),
    ]),
  },
  "push.unsubscribe": {
    input: z.object({ endpoint: z.string() }),
    output: z.union([
      z.object({ kind: z.literal("dropped") }),
      z.object({ kind: z.literal("off") }),
    ]),
  },
});

// The command's own port to a Paseo daemon. Plain JavaScript, with its types beside it: the root's file is checked with
// the root's types, not the app's. Loaded only on the server, at the first read (engines.server.ts).
export { portOn } from "@repo/server/daemon-port.ts";

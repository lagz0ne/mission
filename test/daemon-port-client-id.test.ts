// Each connection to a daemon has its own client id: Paseo resumes a session by its id, so a shared one lets a second
// mission command take over the first one's session and close its host routes (found in b-tunnel-client, 12-16).
import { expect, test } from "bun:test";

import { clientIdOf } from "../server/daemon-port.ts";

test("two connections never share a client id", () => {
  const a = clientIdOf(), b = clientIdOf();
  expect(a).not.toBe(b);
  expect(a.startsWith("mission-")).toBe(true);
});

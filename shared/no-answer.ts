// A read of a start that gets no answer. What the daemon would have said is not known, so no account is picked on it: the
// start says so and is run again later. An answer that says no, and a daemon with nothing to say, are answers.
export const SILENT = "not started: the daemon's config does not read: try again in a minute";
// the words too: an error that came through a socket has no code left
const NONE = /No response to \S+ after \d+ms|Timeout waiting for message|Timed out waiting for connection|Connection lost|Transport not connected/;
/** The client's time limit, or a connection that went. */
export const noAnswer = (e: unknown): boolean => {
  if (!(e instanceof Error)) return false;
  const code = "code" in e ? e.code : undefined;
  return code === "DAEMON_REQUEST_TIMEOUT" || code === "DAEMON_CONNECTION_LOST" || NONE.test(e.message) || noAnswer(e.cause);
};
/** The same for a read that ran out of a limit of our own. */
export const silence = (): Error => Object.assign(new Error(SILENT), { code: "DAEMON_REQUEST_TIMEOUT" });

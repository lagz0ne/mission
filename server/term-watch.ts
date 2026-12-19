import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

type Client = Pick<DaemonClient, "createTerminal" | "observeTerminal" | "sendTerminalInput" | "killTerminal" | "subscribeConnectionStatus">;
type Place = { cwd: string; workspaceId: string };
type Notify = (event: "ready" | "changed") => void;

// Subscribe to the terminal before starting KV. Never run work-q watch (it starts
// workers) or put request data, diagnostics or credentials on the terminal.
const WATCH = `
exec 2>/dev/null
stty -echo || exit 1
read -r -t 15 go && [[ "$go" == go ]] || exit 1
. ./lib/queue.sh >/dev/null || exit 1
kvq watch </dev/null | jq -r --unbuffered 'if .ready == true then "ready" else "changed" end'`;

function session(client: Client, place: Place, remove: () => void) {
  const listeners = new Set<{ notify: Notify; stop: () => void }>();
  let closed = false, ready = false, buffer = "";
  let id: string | undefined;
  let stopRoute: (() => void) | undefined;
  let stream: ReturnType<Client["observeTerminal"]> | undefined;
  const decoder = new TextDecoder();
  const kill = (terminal: string) => void Promise.resolve().then(() => client.killTerminal(terminal)).catch(() => {});
  function close() {
    if (closed) return;
    closed = true;
    remove();
    clearTimeout(timer);
    stopRoute?.();
    void Promise.resolve().then(() => stream?.release()).catch(() => {});
    if (id) kill(id);
    for (const listener of listeners) listener.stop();
  }
  let timer = setTimeout(close, 20_000);
  function output(bytes: Uint8Array | string) {
    if (closed) return;
    buffer += typeof bytes === "string" ? bytes : decoder.decode(bytes, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    if (buffer.length > 1024) return close();
    for (const line of lines) {
      const event = line.replace(/\r$/, "");
      if (event === "ready" && !ready) {
        ready = true;
        clearTimeout(timer);
        timer = setTimeout(close, 310_000);
      } else if (event !== "changed" || !ready) continue;
      for (const listener of listeners) listener.notify(event);
    }
  }
  async function start() {
    // A dropped route can discard the terminal observer without reporting an exit.
    // The initial status arrives synchronously, before we get its unsubscribe handle.
    const unsubscribe = client.subscribeConnectionStatus(state => {
      if (state.status === "disconnected") close();
    });
    if (closed) return unsubscribe();
    stopRoute = unsubscribe;
    // Limit the lifetime on the host too, even if the app dies without releasing.
    const made = await client.createTerminal(place.cwd, "Mission Hub queue watch", undefined, {
      workspaceId: place.workspaceId, command: "timeout", args: ["-k", "3", "300", "bash", "-c", WATCH],
    });
    if (!made?.terminal) return close();
    id = made.terminal.id;
    if (closed) return kill(id);
    stream = client.observeTerminal(id, event => {
      if (event.type === "output") output(event.data);
    });
    stream.subscribe({
      snapshot: () => {},
      update: event => { if (event.type === "terminal_stream_exit") close(); },
      error: close,
    });
    const connected = await stream.ready;
    if (closed || connected?.error) return close();
    await client.sendTerminalInput(id, { type: "input", data: "go\r" });
  }
  return {
    client, ...place, close,
    join(signal: AbortSignal, notify: Notify): Promise<void> {
      return new Promise(resolve => {
        const stop = () => {
          signal.removeEventListener("abort", stop);
          listeners.delete(listener);
          if (!listeners.size) close();
          resolve();
        };
        // A tab that disappeared during delivery must not take down the other tabs.
        const listener = {
          notify(event: "ready" | "changed") {
            try { notify(event); } catch { stop(); }
          },
          stop,
        };
        listeners.add(listener);
        signal.addEventListener("abort", stop, { once: true });
        if (listeners.size === 1) void start().catch(close);
        else if (ready) listener.notify("ready");
      });
    },
  };
}

/** One terminal per linked client and workspace. A stream end lets each caller retry. */
export function queueWatch() {
  const active = new Set<ReturnType<typeof session>>();
  return {
    subscribe(client: Client, place: Place, signal: AbortSignal, notify: Notify): Promise<void> {
      if (signal.aborted) return Promise.resolve();
      for (const feed of active) {
        if (feed.client === client && feed.cwd === place.cwd && feed.workspaceId === place.workspaceId) {
          return feed.join(signal, notify);
        }
      }
      const feed = session(client, place, () => active.delete(feed));
      active.add(feed);
      return feed.join(signal, notify);
    },
    close() {
      for (const feed of active) feed.close();
    },
  };
}

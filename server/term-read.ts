// A short-lived Paseo terminal for fixed, read-only JSON projections.
// The optional index stays in the Hub process. Only summaries cross the terminal
// until a visible request asks for its exact version while the feed is current.
// Only the request identity travels on stdin. Neither scripts nor write payloads do.
import { randomUUID } from "node:crypto";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { TermOut } from "./term-run.ts";

type Client = Pick<DaemonClient, "createTerminal" | "observeTerminal" | "sendTerminalInput" | "killTerminal">;

export const READ_LOOP = `
stty -echo || exit 1
while read -r -t 90 mark mode key rev; do
  case "$mode" in
    list)
      unset items
      if [[ -n "$3" ]]; then
        items=$(sh -c "$3" queue </dev/null 2>/dev/null) &&
          output=$(printf %s "$items" | jq -ace 'map(.row)' 2>/dev/null)
        rc=$?
        if (( rc != 0 )); then unset items output; fi
      else
        output=$(sh -c "$1" queue </dev/null 2>/dev/null); rc=$?
      fi ;;
    detail|selected)
      id=$(printf %s "$key" | base64 -d) || exit 1
      [[ "$id" =~ ^hq-[a-z0-9]{1,61}$ ]] || exit 1
      version=$(printf %s "$rev" | base64 -d) || exit 1
      if [[ "$mode" == selected && -n "$items" ]]; then
        output=$(printf %s "$items" | jq -ace --arg id "$id" --arg version "$version" '
          .[] | select(.row.id == $id and .row.version == $version) |
          {id: $id, version: $version} + (.detail // {description})' 2>/dev/null)
        rc=$?
      else
        output=$(sh -c "$2" queue "$id" "$version" </dev/null 2>/dev/null); rc=$?
      fi ;;
    *) exit 1 ;;
  esac
  printf '%s %s %s\\n' "$mark" "$rc" "$output"
  unset output
done`;

type Place = { cwd: string; workspaceId: string; name: string; ms: number };
type Reply = { mark: string; resolve: (answer: TermOut) => void; reject: (error: Error) => void };

async function connect(client: Client, place: Place, scripts: string[]) {
  const made = await client.createTerminal(place.cwd, place.name, undefined, {
    workspaceId: place.workspaceId, command: "bash", args: ["-c", READ_LOOP, "queue", ...scripts],
  });
  if (!made?.terminal) throw new Error("No Hub reader");
  const id = made.terminal.id;
  let pending: Reply | undefined;
  let closed = false;
  let buffer = "";
  const decoder = new TextDecoder();
  let timer: ReturnType<typeof setTimeout>;
  let stream: ReturnType<typeof client.observeTerminal>;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    pending?.reject(new Error("Hub reader disconnected"));
    pending = undefined;
    buffer = "";
    void Promise.resolve().then(() => stream?.release()).catch(() => {});
    void Promise.resolve().then(() => client.killTerminal(id)).catch(() => {});
  };
  try {
    stream = client.observeTerminal(id, (event) => {
      if (!pending || event.type !== "output") return;
      const bytes = event.data;
      const part = typeof bytes === "string" ? bytes : decoder.decode(bytes, { stream: true });
      buffer += part;
      if (!part.includes("\n")) return;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith(pending.mark + " ")) continue;
        const result = /^(\d+) (.*)$/.exec(line.slice(pending.mark.length + 1).replace(/\r$/, ""));
        if (!result) return close();
        pending.resolve({ code: Number(result[1]), out: result[2] ?? "" });
        pending = undefined;
        buffer = "";
        clearTimeout(timer);
        timer = setTimeout(close, 75000);
        return;
      }
    });
    stream.subscribe({
      snapshot: () => {},
      update: (event) => { if (event.type === "terminal_stream_exit") close(); },
      error: close,
    });
  } catch (error) {
    close();
    throw error;
  }
  return {
    close,
    get closed() { return closed; },
    read: (args: string[], ms: number, selected: boolean) => new Promise<TermOut>((resolve, reject) => {
      if (closed) return reject(new Error("Hub reader closed"));
      const mark = randomUUID();
      const command = args.length ? (selected ? "selected " : "detail ") + args.map(arg => Buffer.from(arg).toString("base64")).join(" ") : "list";
      pending = { mark, resolve, reject };
      clearTimeout(timer);
      timer = setTimeout(close, ms);
      Promise.resolve(stream.ready).then(ready => {
        if (closed || ready?.error) return close();
        return client.sendTerminalInput(id, { type: "input", data: mark + " " + command + "\r" });
      }).catch(close);
    }),
  };
}

// Serialize commands so each reply has exactly one owner, including during reconnect.
export function queueReader(list: string, detail: string, index?: string) {
  let active: Awaited<ReturnType<typeof connect>> | undefined;
  let owner: Client | undefined;
  let location = "";
  let tail = Promise.resolve();
  return {
    close: () => tail.then(() => active?.close()),
    read(client: Client, place: Place, args: string[], selected = false) {
      const job = tail.then(async () => {
        const key = JSON.stringify([place.cwd, place.workspaceId]);
        if (!active || active.closed || client !== owner || key !== location) {
          active?.close();
          active = await connect(client, place, index ? [list, detail, index] : [list, detail]);
          owner = client;
          location = key;
        }
        return active.read(args, place.ms, selected);
      });
      tail = job.then(() => {}, () => {});
      return job;
    },
  };
}

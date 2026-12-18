import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type Entry, key, projection } from "./fixtures/hub-projection.ts";

const digest = (bytes: Uint8Array) => "SHA-256=" + createHash("sha256").update(bytes).digest("base64url");
function entry(id: string, status: Entry["request"]["status"], hub = "east"): Entry {
  const bytes = new Uint8Array([0, 255, 1, 42]);
  const at = "2026-12-18T00:00:00Z";
  return {
    hub, revision: 8, objects: new Map([["trace.bin", bytes]]),
    request: {
      id, status, title: "Fixture", description: "details", priority: 0, created_at: at,
      created_by: "project", created_key: "guest", updated_by: "handler", updated_at: at,
      labels: ["kind:change", "from:lead", "from:other"],
      comments: [{ author: "handler", text: "needs approval", created_at: at }],
      ...(status === "closed" ? { closed_at: at, close_reason: "verified" } : {}),
      ...(status === "in_progress" ? { assignee: "handler", started_at: at, lease_expires_at: "2026-12-18T00:05:00Z" } : {}),
      attachments: [
        { name: "trace.bin", digest: digest(bytes), size: bytes.length },
        { name: "old.bin", digest: digest(bytes), size: bytes.length, expired_at: at },
      ],
    },
  };
}

// Independent final inventory from the authoritative source, after replay.
function reconcile(source: Entry[], copy: Entry[]) {
  const actual = new Map(copy.map(e => [key(e), e]));
  if (actual.size !== copy.length || copy.length !== source.length) throw Error("inventory mismatch");
  for (const original of source) {
    const id = key(original);
    const found = actual.get(id);
    if (!found || original.revision !== found.revision || !isDeepStrictEqual(original.request, found.request))
      throw Error("record mismatch " + id);
    actual.delete(id);
    const names = new Set<string>();
    for (const file of found.request.attachments ?? []) {
      if (file.expired_at) continue;
      if (names.has(file.name)) throw Error("duplicate attachment " + id);
      names.add(file.name);
      for (const side of [original, found]) {
        const bytes = side.objects.get(file.name);
        if (!bytes || file.size !== bytes.length || file.digest !== digest(bytes))
          throw Error("attachment mismatch " + id + " " + file.name);
      }
    }
    if (names.size !== original.objects.size || names.size !== found.objects.size) throw Error("orphan object " + id);
  }
}

test("replay concurrent updates over a snapshot, reconcile and discard without changing Hub", () => {
  const source = [entry("hq-a", "open"), entry("hq-b", "in_progress"), entry("hq-c", "blocked"),
    entry("hq-d", "closed"), entry("hq-a", "open", "west")];
  delete source[4].request.labels;
  const initial = structuredClone(source);
  const view = projection();
  view.apply(initial.slice(0, 2));
  source[0].revision++;
  source[0].request.status = "blocked";
  source[2].revision++;
  source[2].request.title = "Changed during scan";
  view.apply([source[2], source[0]]);
  view.apply(initial);
  view.apply(source);
  reconcile(source, view.snapshot());
  expect(view.read("east")).toHaveLength(3);
  expect(view.read("east")[0]).toEqual({
    id: "hq-a", title: "Fixture", priority: 0, status: "blocked", from: "lead", created_at: source[0].request.created_at,
  });
  expect(view.read("west")[0].from).toBe("project");
  const detached = view.snapshot();
  detached[0].request.title = "modified locally";
  detached[0].objects.get("trace.bin")!.fill(1);
  reconcile(source, view.snapshot());
  expect(source[0].request.title).toBe("Fixture");
  expect(source[0].objects.get("trace.bin")![0]).toBe(0);
});

test("a missed revision stops reconciliation until replay catches up", () => {
  const source = [entry("hq-a", "blocked")];
  const view = projection();
  view.apply(source);
  source[0].revision++;
  source[0].request.status = "closed";
  expect(() => reconcile(source, view.snapshot())).toThrow("record mismatch");
  view.apply(source);
  reconcile(source, view.snapshot());
  expect(view.read("east")).toEqual([]);
});

const corruptions: Record<string, (e: Entry) => void> = {
  comment: e => { e.request.comments = []; },
  writer: e => { e.request.created_key = "project"; },
  digest: e => { e.request.attachments![0].digest = "wrong"; },
  truncated: e => { e.objects.set("trace.bin", new Uint8Array(1)); },
  bytes: e => { e.objects.get("trace.bin")![2]++; },
  missing: e => { e.objects.delete("trace.bin"); },
  orphan: e => { e.objects.set("unlisted", new Uint8Array()); },
};
for (const [name, corrupt] of Object.entries(corruptions)) {
  test("reconciliation rejects corruption: " + name, () => {
    const source = [entry("hq-a", "closed")];
    const view = projection();
    view.apply(source);
    const copy = view.snapshot();
    corrupt(copy[0]);
    expect(() => reconcile(source, copy)).toThrow();
  });
}

test("duplicate and missing records, and a bad digest copied faithfully, still fail", () => {
  const source = [entry("hq-a", "closed"), entry("hq-b", "open")];
  expect(() => reconcile(source, [source[0], source[0]])).toThrow("inventory");
  expect(() => reconcile(source, source.slice(1))).toThrow("inventory");
  source[0].request.attachments![0].digest = "wrong";
  expect(() => reconcile(source, structuredClone(source))).toThrow("attachment");
});

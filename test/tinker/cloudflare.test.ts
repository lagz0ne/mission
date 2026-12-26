import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { cloudflareHost } from "../../server/cloudflare-run.ts";
import type { CloudFile } from "../../shared/cloudflare.ts";

const cli = resolve(import.meta.dir, "../../cmds/mission.ts");
const run = ["cloudflare", "run", "--", "cf", "tunnels", "list"];
const north = "a".repeat(32), south = "b".repeat(32);

function setup() {
  const home = mkdtempSync(join(tmpdir(), "cf-")), cwd = join(home, "store"), state = join(home, "state");
  const file = join(state, "cloudflare/keys.json"), config = join(home, "settings.json"), cf = join(home, ".local/bin/cf");
  const projects = { journal: join(home, "journal"), store: cwd };
  const settings = { projects, ledgerDir: join(home, "notes"), appStateDir: state, paseoHome: join(home, "paseo") };
  const records = join(settings.paseoHome, "agents");
  for (const path of [cwd, projects.journal, join(home, ".local/bin"), join(state, "cloudflare"), join(records, "one")]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }
  writeFileSync(config, JSON.stringify(settings));
  const agent = (id: string, role: string, key = "journal/site", extra = {}) => {
    const metadata = { mission: { key, ...(role === "lead" ? {} : { role }) } };
    writeFileSync(join(records, "one", id + ".json"), JSON.stringify({ id, metadata, labels: { role, project: "journal", mission: "site" }, ...extra }));
  };
  agent("lead-0001", "lead");
  agent("doer-0002", "doer");
  const token = () => "invented-" + crypto.randomUUID();
  const key = { id: crypto.randomUUID(), name: "Publishing", token: token(), works: true, owned: false, accountId: south, checked: 1, attempt: 1, issue: "",
    accounts: [{ id: south, name: "South", domains: [] }, { id: north, name: "North", domains: ["north.example"] }] };
  const other = { ...key, id: crypto.randomUUID(), name: "Store", token: token() };
  const book: CloudFile = { version: 1, keys: [key, other], projects: { journal: { keyId: key.id, accountId: north }, store: { keyId: other.id, accountId: south } } };
  const save = () => writeFileSync(file, JSON.stringify(book), { mode: 0o600 });
  save();
  const called = join(home, "called");
  writeFileSync(cf, `#!/bin/sh
printf x >> "$HOME/called"
test "$PWD" = "$HOME/store" && test "$KEEP" = yes || exit 11
test -z "\${CF_API_KEY+x}" && test -z "\${CLOUDFLARE_API_BASE_URL+x}" || exit 12
if test "$3" = store; then
  test "$CLOUDFLARE_ACCOUNT_ID" = "${south}" || exit 13
  exit 0
fi
if test "$3" = overflow; then exec head -c 34603008 /dev/zero; fi
if test "$3" = terminate; then kill -TERM $$; fi
test "$CLOUDFLARE_ACCOUNT_ID" = "${north}" || exit 13
test "$1" = tunnels && test "$2" = list || exit 14
if test "$3" = echo; then
  printf 'denied %s' "$CLOUDFLARE_API_TOKEN" >&2
  printf '%s' "$CLOUDFLARE_API_TOKEN" | cut -c1-6 | tr -d '\\n'
  printf '%s' "$CLOUDFLARE_API_TOKEN" | cut -c7-
  exit 23
fi
printf '[]\\n'
`, { mode: 0o700 });
  const call = (id = "lead-0001", argv = run, extra = {}, main = cli) => {
    const result = spawnSync(process.execPath, [main, ...argv], { cwd, encoding: "utf8", timeout: 15000, env: {
      HOME: home, PATH: process.env.PATH, MISSION_CONFIG: config, PASEO_AGENT_ID: id, KEEP: "yes",
      CLOUDFLARE_ACCOUNT_ID: south, CLOUDFLARE_API_TOKEN: "wrong", CF_API_KEY: "wrong", CLOUDFLARE_API_BASE_URL: "wrong", ...extra,
    } });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  return { home, book, key, token, cf, called, config, settings, file, agent, records, save, call };
}

test("a lead and a doer run the home cf with their project's pick, even from another project's folder", () => {
  const s = setup();
  const ok = { code: 0, out: "[]\n", err: "journal · Publishing · North\n" };
  expect(s.call()).toEqual(ok);
  expect(s.call("doer-0002")).toEqual(ok);
  expect(s.call("doer-0002", run, {}, resolve(import.meta.dir, "../../bin/mission.ts"))).toEqual(ok);
  expect(readFileSync(s.called, "utf8")).toBe("xxx");
  const notice = s.call("lead-0001", ["rules", "journal/site"]).out;
  expect(notice.split("\n").filter((line) => line.includes("Publishing"))).toEqual([
    "Cloudflare for journal uses Publishing · North. Run mission cloudflare run -- cf tunnels list. You can use everything this key allows.",
  ]);
  delete s.book.projects.journal;
  s.save();
  expect(s.call("lead-0001", ["rules", "journal/site"]).out).not.toContain("Cloudflare");
}, 30000);

test("a second project uses its own key and account", () => {
  const s = setup();
  s.agent("other-lead", "lead", "store/site", { labels: { role: "lead", project: "store", mission: "site" } });
  expect(s.call("other-lead", [...run, "store"])).toEqual({ code: 0, out: "", err: "store · Store · South\n" });
});

test("an unsafe keys folder refuses even a private file", () => {
  const s = setup();
  chmodSync(dirname(s.file), 0o755);
  expect(s.call()).toEqual({ code: 1, out: "", err: "Couldn’t read the private Cloudflare keys. Check Accounts on this machine.\n" });
  expect(existsSync(s.called)).toBe(false);
});

test.each([
  "--account", "--account-id", "--profile", "--debug", "--token",
  "--api-key", "--api-token", "--api-headers", "--api-base-url", "--base-url",
])("refuses override %s before cf starts", (flag) => {
  const s = setup();
  for (const extra of [[flag, "other"], [flag + "=other"]]) {
    const got = s.call("doer-0002", [...run, ...extra]);
    expect(got.code).toBe(1);
    expect(got.err).toContain("Leave out overrides and debug flags.");
  }
  expect(existsSync(s.called)).toBe(false);
}, 30000);

test("cf output over the limit is discarded with a specific explanation", () => {
  const got = setup().call("lead-0001", [...run, "overflow"]);
  expect(got.code).toBe(1);
  expect(got.out.length).toBe(0);
  expect(got.err).toBe("cf output exceeded 32 MiB. Ask for less output.\n");
}, 30000);

test("cf stopped by a signal names it and returns the shell exit code", () => {
  const got = setup().call("lead-0001", [...run, "terminate"]);
  expect(got.err).toContain("cf stopped by signal SIGTERM.");
  expect(got.code).toBe(143);
});

test("cf usage warns against commands that never finish", () => {
  const got = setup().call("lead-0001", ["cloudflare"]);
  expect(got.err).toContain("Use only commands that finish. Leave out tail and tunnel run.");
});

test("a missing choice, key, account, invalid key and missing cf never fall through to the other pick", () => {
  const s = setup(), pick = s.book.projects.journal;
  delete s.book.projects.journal;
  const refusal = (message: string, code = 1) => expect(s.call()).toEqual({ code, out: "", err: message + "\n" });
  s.save();
  refusal("Choose a Cloudflare key for journal in Accounts.");
  s.book.projects.journal = { ...pick, keyId: crypto.randomUUID() };
  s.save();
  refusal("The Cloudflare key for journal is missing. Choose a key in Accounts.");
  s.book.projects.journal = { ...pick, accountId: "c".repeat(32) };
  s.save();
  refusal("Publishing can’t see the chosen account. Check again or choose an account in Accounts.");
  s.book.projects.journal = pick;
  s.key.works = false;
  s.save();
  refusal("Publishing needs a new key. Replace it in Accounts.");
  s.key.works = true;
  s.save();
  renameSync(s.cf, s.cf + ".off");
  refusal("cf is missing here. Install cf in ~/.local/bin.", 127);
  expect(existsSync(s.called)).toBe(false);
}, 30000);

test("only an unambiguous, active local lead or doer may run cf, without overrides", () => {
  const s = setup();
  s.agent("agent-003", "reviewer");
  s.agent("agent-004", "lead", "store/site");
  s.agent("agent-005", "doer", "journal/site", { archivedAt: "yesterday" });
  s.agent("agent-006", "lead", "journal/site", { metadata: {} });
  mkdirSync(join(s.records, "two"));
  writeFileSync(join(s.records, "two/lead-0001.json"), readFileSync(join(s.records, "one/lead-0001.json")));
  for (const id of ["", "unknown", "agent-003", "agent-004", "agent-005", "agent-006", "lead-0001"]) {
    expect(s.call(id).code).toBe(1);
  }
  expect(s.call("doer-0002", run, { PASEO_HOST: "offline" }).code).toBe(1);
  expect(s.call("doer-0002", run.slice(0, 3).concat("env")).code).toBe(1);
  expect(existsSync(s.called)).toBe(false);
}, 40000);

test("missing machine setting and unsafe or broken files fail closed", () => {
  const s = setup();
  writeFileSync(s.config, JSON.stringify({ ...s.settings, appStateDir: undefined }));
  expect(s.call().err).toBe("Set appStateDir in Mission config.\n");
  writeFileSync(s.config, JSON.stringify(s.settings));
  chmodSync(s.file, 0o644);
  expect(s.call().code).toBe(1);
  chmodSync(s.file, 0o600);
  writeFileSync(s.file, "broken");
  expect(s.call().code).toBe(1);
  expect(existsSync(s.called)).toBe(false);
}, 30000);

test("a thrown cf launch error reports only fixed words", () => {
  const s = setup();
  let out = "", err = "";
  const host = cloudflareHost(s.settings.appStateDir, s.home, { BAD: "invalid\0value" }, {
    out: (line) => { out += line; }, err: (line) => { err += line; },
  });
  expect(host.run("journal", ["tunnels", "list"])).toBe(1);
  expect(out).toBe("");
  expect(err).toBe("Couldn’t run cf. Check the local installation.\n");
  expect(existsSync(s.called)).toBe(false);
});

test("a malformed saved token never reaches a launch diagnostic", () => {
  const s = setup(), prefix = s.key.token;
  s.key.token += "\0suffix";
  s.save();
  const result = s.call();
  expect((result.out + result.err).includes(prefix)).toBe(false);
  expect(result.code).toBe(1);
  expect(result.out).toBe("");
  expect(result.err).toBe("Couldn’t read the private Cloudflare keys. Check Accounts on this machine.\n");
  expect(existsSync(s.called)).toBe(false);
});

test("cf exit and output survive rotation, with the exact key masked across writes and on stderr", () => {
  const s = setup();
  for (let i = 0; i < 2; i++) {
    s.key.token = s.token();
    s.save();
    const result = s.call("doer-0002", [...run, "echo"]);
    expect(result.code).toBe(23);
    expect(result.out).toBe("[redacted]\n");
    expect(result.err).toBe("journal · Publishing · North\ndenied [redacted]");
    for (const name of readdirSync(s.home, { recursive: true, withFileTypes: true })) {
      const path = join(name.parentPath, name.name);
      if (name.isFile() && path !== s.file) expect(readFileSync(path, "utf8").includes(s.key.token)).toBe(false);
    }
  }
  expect(existsSync(s.settings.ledgerDir)).toBe(false);
}, 30000);

test("the mission operation passes only the caller's project and cf arguments to the host", async () => {
  const s = setup();
  const { loadConfig } = await import("../../server/core/config.ts");
  const { createScope, resource } = await import("@tinkered/core");
  const { exits } = await import("@tinkered/cli/test");
  const { disk } = await import("../../server/disk.ts");
  const { mission } = await import("../../src/mission/index.ts");
  const { hostOf } = await import("../../src/mission/deps.ts");
  const { paseoLink } = await import("../../cmds/link.ts");
  const calls: string[][] = [];
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }) => ({ ...disk,
    cloudflare: { hint: () => "", run(project: string, args: string[]) { calls.push([project, ...args]); return 9; } },
    err: () => {},
  }) });
  const none = resource({ label: "test.none", factory: () => ({ open: async () => { throw Error("Unexpected Paseo call"); } }) });
  const cfg = loadConfig({ HOME: s.home, MISSION_CONFIG: s.config });
  const app = mission({ cfg: { ...cfg, cacheDir: join(s.home, "cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: none }) });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try {
    const input = { argv: run, agentId: "doer-0002", taskActor: "", cwd: s.settings.projects.store };
    expect(await live.run(app.main, { input })).toBe(9);
    expect(await live.run(app.main, { input: { ...input, remote: { mission: "journal/site", host: "far", name: "far" } } })).toBe(1);
    expect(calls).toEqual([["journal", "tunnels", "list"]]);
  } finally { await live.close(); }
});

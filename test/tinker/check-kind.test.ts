// The kind of a check (pkind, in src/mission/ledger.ts and server/core/ledger.ts): Python's own unittest, a shell test
// script, and the script "test" of another folder or workspace count as behavior only when a command runs them, in both
// cores. Pure: no check is run here.
import { afterAll, expect, test } from "bun:test";

import { createScope } from "@tinkered/core";

import { pkind as corePkind } from "../../server/core/ledger.ts";
import { lstate, pkind } from "../../src/mission/ledger.ts";

const scope = createScope();
afterAll(() => scope.close());
const kinds = async (checks: readonly string[]) => Promise.all(checks.map(async (c) => `${await scope.run(pkind, { input: c })} ${c}`));
/** The same kind in both cores: src/mission for the command line, server/core for the mission tools of the plugin. */
const both = async (cmds: string[], kind: string) => {
  expect(await kinds(cmds)).toEqual(cmds.map((c) => `${kind} ${c}`));
  expect(cmds.map((c) => `${corePkind(c)} ${c}`)).toEqual(cmds.map((c) => `${kind} ${c}`));
};

/** The case that asked for it: create's image has no pytest. */
const REAL = "podman run --rm --network none --cpus 3 --security-opt label=disable -e PYTHONDONTWRITEBYTECODE=1 -v /srv/media:/app:ro -w /app localhost/scan-bench:1 python3 test/scan_scraps_test.py";

test("python's own unittest counts as behavior when a command runs it", async () => {
  const runs = [REAL, "python -m unittest", "python3 -m unittest discover -s test", "python3.12 -m unittest", "/usr/bin/python3 -m unittest -v",
    "python3 -B -m unittest", "python3 -Bm unittest", "python3 -munittest", "python3 -W error -m unittest", "python3 -X dev test_scan.py",
    "python3 test/scan_scraps_test.py", "python3 test/test_scan.py --quick", "cd sub && python3 -m unittest", "CI=1 env A=2 timeout 60 python3 -m unittest",
    "if python3 -m unittest; then true; fi", "true\npython3 -m unittest", "docker run --rm -it -v /a:/b img:1 python3 -m unittest",
    "podman run -itv /a:/b --env=X=1 img timeout 60 python3 test_a.py", "docker run --entrypoint python3 img -m unittest",
    "podman run --entrypoint=/usr/bin/python3 img test/a_test.py", "timeout 90 podman run --rm img python -m unittest",
    "podman run --rm -v \"$PWD:/app:ro\" img python3 test_scan.py", "podman run -v $(pwd):/app img python3 -m unittest", "podman run --rm \\\n  img python3 test_a.py",
    "python3 \"$dir\"/a_test.py", "# it's a note\npython3 -m unittest", "python3 -- test_a.py", "python3 -m unittest # all of them", "cat <<EOF > x\nhi\nEOF\npython3 -m unittest", "cat <<'A' <<<b; python3 -m unittest\nA"];
  await both(runs, "behavior");
});

test("a word in quotes, a search, a print, a read or python -c stays a proxy", async () => {
  const not = ["grep -q unittest a.py", "grep -rn 'python3 -m unittest' .", "echo python3 -m unittest", "echo \"python3 test/a_test.py\"",
    "cat test/a_test.py", "test -f test/test_a.py", "ls test_a.py a_test.py", "python3 -c 'import unittest'", "python3 -c import_unittest a_test.py",
    "python3 scripts/make.py test_a.py", "python3 - test_a.py", "python3 -m unittests", "python3 -m http.server", "python3 latest.py", "python3 contest.py",
    "pythonish -m unittest", "podman run img echo python3 -m unittest", "podman run -e python3 img ls test_a.py", "podman build -t python3 .",
    "docker run --rm img sh -c 'python3 -m unittest'", "podman run --unknown-option value img python3 -m unittest",
    "python3 \"helper.py\" test_scan.py", "echo hello \\| python3 -m unittest", "python3 --version test_scan.py", "python3 -V test_a.py", "python3 -h test_a.py",
    "python3 \"-c\" test_a.py", "python3 -m \"unittest\"", "echo ok # ; python3 -m unittest", "echo \\n python3 -m unittest", "python3 --\"version\" test_a.py", "cat <<'EOF'\npython3 -m unittest\nEOF", "echo \"note\\\n; python3 -m unittest ;\"", "python3 -- -m unittest", "docker run --help img python3 -m unittest", "python3 -m unittest --help", "python3 tests/test_scan.py --help", "cat <<'EOF'\n    EOF\npython3 -m unittest\nEOF"];
  await both(not, "proxy");
});

test("a shell test script counts as behavior when bash, sh or the file itself runs it", async () => {
  const runs = ["bash scripts/offload-install.test.sh", "sh test_build.sh", "bash ./ci/release_test.sh --quick", "/usr/bin/bash a.test.sh", "bash -x a_test.sh",
    "bash -euo pipefail a.test.sh", "bash -e -o xtrace a.test.sh", "bash --norc --noprofile a.test.sh", "sh -- test_a.sh", "./scripts/a.test.sh", "test/test_a.sh -v",
    "cd sub && CI=1 timeout 60 bash a_test.sh", "bash $DIR/a.test.sh 2>&1", "bash a.test.sh > out.log", "if ./a_test.sh; then true; fi",
    "docker run --rm -v /a:/b img bash test_a.sh", "podman run --rm img ./a.test.sh", "podman run --entrypoint sh img a_test.sh",
    "bash $(dirname $0)/a.test.sh", "out=$(bash a.test.sh)", "cd $(git rev-parse --show-toplevel) && ./ci/a_test.sh", "echo `./a_test.sh`"];
  await both(runs, "behavior");
});

test("a shell script that is only read, parsed, asked for help or not named as a test stays a proxy", async () => {
  const not = ["bash -n a.test.sh", "bash -xn a.test.sh", "bash -o noexec a.test.sh", "bash -c ./a.test.sh", "bash -lc 'bash a.test.sh'", "bash -c \"bash a.test.sh\"",
    "bash -s a.test.sh", "bash - a.test.sh", "bash < a.test.sh", "bash <a_test.sh", "cat a.test.sh | bash", "bash <<EOF\n./a.test.sh\nEOF",
    "bash --help a.test.sh", "bash --version a.test.sh", "bash --unknown a.test.sh", "bash -Z a.test.sh", "bash -O extglob a.test.sh",
    "bash a.test.sh --help", "sh a.test.sh -h", "bash a.test.sh --version", "bash a.test.sh --list", "./a.test.sh -l", "bash a.test.sh --list-tests",
    "cat a.test.sh", "test -f a.test.sh", "grep -q set a_test.sh", "ls test_a.sh", "chmod +x a.test.sh", "bash deploy.sh", "./deploy.sh", "bash test.sh",
    "bash latest.sh", "bash a.test.sh.bak", "bash deploy.sh a.test.sh", "echo bash a.test.sh", "echo './a.test.sh'", "bash \"a.test.sh\"", "\"./a.test.sh\"",
    "zsh a.test.sh", "source a.test.sh", "bash -o -n a.test.sh",
    "cat $(mktemp -d)/a.test.sh", "test -x $(dirname $0)/a.test.sh", "grep -q set `git root`/a.test.sh", "echo $(date) a_test.sh", "diff <(sort x) a_test.sh", "podman run img echo bash a.test.sh", "docker run --help img bash a.test.sh", "# bash a.test.sh\ntrue"];
  await both(not, "proxy");
});

test("a redirection glued to a word is no part of it, and the run stays a run", () =>
  both(["bash a.test.sh>out.log", "bash a.test.sh >>log 2>&1", "bash 2>/dev/null a.test.sh", "sh a.test.sh &>log", "./a.test.sh>log", "bash a.test.sh >\"$out\"",
    "bash a.test.sh <<<yes", "python3 test_a.py>out.log", "python3 -m unittest>log"], "behavior"));

test("help or a list asked for in quotes or before a redirection, and a test file only written to, stay a proxy", () =>
  both(["bash ci/a.test.sh --help>/dev/null", "sh ci/a.test.sh --list>tests.txt", "bash a.test.sh --help&>log", "bash a.test.sh '--help'", "sh a.test.sh \"--version\"",
    "./a.test.sh '-l'", "bash <a.test.sh", "bash >a.test.sh", "echo ok >a.test.sh", "python3 -m unittest --help>/dev/null", "python3 test_a.py \"--help\""], "proxy"));

test("a check of any length is read: many substitutions do not overflow the stack", async () => {
  const long = "``".repeat(20_000);
  await both([long], "proxy");
  await both([long + "; bash a.test.sh", "$(".repeat(200) + ")".repeat(200) + "\nbash a.test.sh"], "behavior");
});

const ELSEWHERE = ["bun run --cwd apps/app test", "bun --cwd apps/app test", "bun --cwd=apps/app run test", "bun run --filter app test",
  "bun --filter=web run test", "bun run --filter '*' test", "npm --prefix web test", "npm --prefix=web run test", "npm -C web test", "pnpm --prefix web test",
  "pnpm -C web run test", "bun run --cwd \"apps/my app\" test", "cd x && CI=1 timeout 60 bun run --silent --cwd a test -- --bail",
  "podman run --rm img bun run --cwd a test"];
const NOT_ELSEWHERE = ["bun run --cwd apps/app build", "bun run --cwd apps/app test:unit", "npm --prefix web run lint", "pnpm -C web install test",
  "bun run --cwd test build", "bun run --cwd a test --help", "bun --help run --cwd a test", "npm -C web test -- -h", "echo bun run --cwd apps/app test",
  "echo \"bun --cwd a test\"", "grep -n 'bun run --cwd a test' ci.sh", "bun run --cwd a \"test\"", "bun run --cwd a --unknown v test",
  "make --prefix a test", "test -f apps/app/test", "ls --cwd a test"];

test("the script test of another folder or workspace counts as behavior, in both cores", async () => {
  expect(await kinds(ELSEWHERE)).toEqual(ELSEWHERE.map((c) => `behavior ${c}`));
  expect(ELSEWHERE.map((c) => `${corePkind(c)} ${c}`)).toEqual(ELSEWHERE.map((c) => `behavior ${c}`));
});

test("a script of another name there, --help and a quoted word stay a proxy, in both cores", async () => {
  expect(await kinds(NOT_ELSEWHERE)).toEqual(NOT_ELSEWHERE.map((c) => `proxy ${c}`));
  expect(NOT_ELSEWHERE.map((c) => `${corePkind(c)} ${c}`)).toEqual(NOT_ELSEWHERE.map((c) => `proxy ${c}`));
});


test("with --if-present a script that is not there passes, so it stays a proxy", () =>
  both(["npm --prefix web run --if-present test", "bun run --cwd a --if-present test"], "proxy"));

test("only one run is skipped: a second one is the script that runs", () =>
  both(["bun run --cwd a run test", "npm --prefix web run run test"], "proxy"));

test("--version, -v and --dry-run anywhere mean no test run", () =>
  both(["bun --version run --cwd a test", "npm -C web test -v", "bun run --cwd a test --dry-run", "pnpm -v -C web test"], "proxy"));

test("pnpm --filter <name> test counts as behavior, another script there does not", async () => {
  await both(["pnpm --filter web test", "pnpm --filter=web run test"], "behavior");
  await both(["pnpm --filter web build"], "proxy");
});

test("a stored result keeps its stored proof; the check of the stream reads as its kind is now", async () => {
  const lines = [
    { t: "2026-12-01T00:00:00Z", by: "a", stream: "s", kind: "open", text: "x", check: REAL, proof: "proxy", baseline: "fail" },
    { t: "2026-12-01T00:00:01Z", by: "mission", stream: "s", kind: "result", res: "ok", rc: 0, proof: "proxy", ran: REAL },
  ];
  const [row] = await scope.run(lstate, { input: lines });
  expect([row!.open, row!.proof, row!.res, row!.res_proof]).toEqual([true, "behavior", "ok", "proxy"]);
});

// A stand-in for `mission rules --roles --json` in the reader tests. Made-up short texts only.
const mode = process.env.FAKE_RULES ?? "good";

if (mode === "slow") await new Promise((done) => setTimeout(done, 10_000));

if (mode === "long-output") {
  process.stdout.write("x".repeat(5000));
  process.exit(0);
}

if (mode === "exit1" || mode === "unknown" || mode === "busy") {
  const line =
    mode === "unknown"
      ? "error: unknown option '--roles'\n"
      : mode === "busy"
        ? "mission: the ledger is busy\n"
        : "mission: use <project>/<slug>\n";
  process.stderr.write(line);
  process.exit(1);
}

const roles = [
  { role: "manager", given: "system", text: "Manager prompt.\nSecond line.\n" },
  { role: "lead", given: "system", text: "Lead prompt." },
  { role: "doer", given: "first-message", text: "Doer prompt." },
  { role: "reviewer", given: "first-message", text: "Reviewer prompt." },
];

const unit = "Việt Nam — dòng thử: 0123456789.\n";

const realRoles = [
  { role: "manager", given: "system", text: unit.repeat(110) },
  { role: "lead", given: "system", text: unit.repeat(400) + "Đ".repeat(100) + "\n" },
  { role: "doer", given: "first-message", text: unit.repeat(70) },
  { role: "reviewer", given: "first-message", text: unit.repeat(45) + "\n" },
];

if (mode === "real-size") {
  process.stdout.write(
    JSON.stringify({
      version: 1,
      command: "a5b6b6e765c230fcc669c3169ee58387e2dc4c4f",
      roles: realRoles,
    }),
  );
} else if (mode === "too-big") {
  process.stdout.write(
    " ".repeat(1_000_000) +
      JSON.stringify({
        version: 1,
        command: "a5b6b6e765c230fcc669c3169ee58387e2dc4c4f",
        roles,
      }),
  );
} else if (mode === "command-path") {
  process.stdout.write(
    JSON.stringify({
      version: 1,
      command: "/tmp/mission/rules",
      roles,
    }),
  );
} else if (mode === "empty-text") {
  process.stdout.write(
    JSON.stringify({
      version: 1,
      command: "a5b6b6e765c230fcc669c3169ee58387e2dc4c4f",
      roles: [{ ...roles[0], text: "" }, roles[1], roles[2], roles[3]],
    }),
  );
} else if (mode === "wrong-version") {
  process.stdout.write(
    JSON.stringify({ version: 2, command: "a5b6b6e765c230fcc669c3169ee58387e2dc4c4f", roles }),
  );
} else if (mode === "wrong-shape") {
  process.stdout.write(
    JSON.stringify({
      version: 1,
      command: "a5b6b6e765c230fcc669c3169ee58387e2dc4c4f",
      roles: roles.slice(0, 3),
    }),
  );
} else if (mode === "not-json") {
  process.stdout.write("not json\n");
} else {
  process.stdout.write(
    JSON.stringify({
      version: 1,
      command: "a5b6b6e765c230fcc669c3169ee58387e2dc4c4f",
      roles,
    }),
  );
}

export {};

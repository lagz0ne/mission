// Scratch-only Codex discovery. The two clones share project markers but have different personal ones.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function skill(root: string, name: string) {
  const dir = join(root, "skills", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Scratch discovery marker\n---\nScratch only.\n`);
}

export function codexFixture(executable: string, node: string, base: string) {
  const tag = crypto.randomUUID().slice(0, 12);
  const project = ["repo-rules-" + tag, "repo-skill-" + tag] as const;
  const personal = (host: string) => ["user-rules", "user-config", "user-skill", "codex-skill"].map(key => `${key}-${host}-${tag}`);
  const markers = [...project, ...personal("home"), ...personal("b")];
  return {
    seed(dir: string) {
      writeFileSync(join(dir, "AGENTS.md"), project[0]);
      skill(join(dir, ".agents"), project[1]);
    },
    provider(host: string, home: string, daemon: string) {
      const codex = join(home, ".codex");
      const [rules, config, userSkill, codexSkill] = personal(host);
      skill(join(home, ".agents"), userSkill);
      skill(codex, codexSkill);
      writeFileSync(join(codex, "AGENTS.md"), rules);
      writeFileSync(join(codex, "config.toml"), `developer_instructions = "${config}"\n`);
      // The npm Codex launcher uses env node. Supply just that runtime in the scratch provider PATH.
      const bin = join(daemon, "lead-homes", "bin");
      mkdirSync(bin, { recursive: true, mode: 0o700 });
      symlinkSync(node, join(bin, "node"));
      return { args: [JSON.stringify({ executable, base, host, markers })], env: { CODEX_HOME: codex } };
    },
    verify(label: string, found: unknown, control?: string) {
      const expected = control ? [...project, ...personal(control)] : project;
      if (JSON.stringify(found) !== JSON.stringify(expected)) throw new Error(label + " unexpected Codex prompt markers");
      return label + " Codex prompt kept both project markers and " + (control ? "all four personal markers" : "no personal markers");
    },
  };
}

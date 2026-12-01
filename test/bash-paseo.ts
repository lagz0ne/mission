// What the bash CLI needs to see of Paseo in the test world: a "paseo" on its PATH, and its two helpers in the home
// of the world. mission-meta gets the made-up daemon client in place of its connection; nothing else in it changes.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ROOT, STATE } from "./world.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

export function prepareBashPaseo(bin: string): void {
  const put = (f: string, text: string): void => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); chmodSync(f, 0o755); };
  put(join(ROOT, "shims", "paseo"), `#!/bin/bash\nFAKE_PASEO=${STATE} exec ${process.execPath} ${join(HERE, "paseo-shim.ts")} "$@"\n`);
  const local = join(ROOT, "home", ".local", "bin");
  mkdirSync(local, { recursive: true });
  copyFileSync(join(bin, "lead-budget.mjs"), join(local, "lead-budget.mjs"));
  const meta = readFileSync(join(bin, "mission-meta.mjs"), "utf8");
  const from = meta.indexOf("const D = "), toMark = "const c = await connectToDaemon({ target });", to = meta.indexOf(toMark);
  if (from === -1 || to === -1) throw new Error("the connection lines were not found in mission-meta.mjs");
  put(join(local, "mission-meta.mjs"), meta.slice(0, from)
    + `const { fakeClient } = await import(${JSON.stringify(join(HERE, "fake-paseo.ts"))});\nconst target = {}; const buildWorkspaceSource = (x) => x;\n`
    + `const c = fakeClient(${JSON.stringify(STATE)}, Number(process.env.FAKE_EPOCH) * 1000);` + meta.slice(to + toMark.length));
}

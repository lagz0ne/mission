// A profile of the login layer (login-layer/) is a Paseo provider named layer-<profile>. The operator assigns it to the
// doer of one mission (mission profile add); only that doer runs there, and no other account takes its place.
export const LAYER = "layer-";
/** The provider (account) of "<provider>" or "<provider>/<model>". */
export const providerOf = (value: string): string => value.split("/")[0] ?? "";
export const isLayer = (value: string): boolean => providerOf(value).startsWith(LAYER);
export const onlyAssigned = (id: string, role: string): string => `${id} is for its assigned doer only: no ${role} runs there`;

const at = (o: unknown, k: string): unknown => (o !== null && typeof o === "object" && Object.hasOwn(o, k) ? Reflect.get(o, k) : undefined);

/** The first config word that puts a lead, the project chat, a reviewer or the rotation on a profile; "" for none. */
export function layerFault(raw: unknown): string {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []), rotation = at(raw, "rotation");
  const words: [string, unknown][] = [["lead", at(raw, "lead")], ["reporter", at(raw, "reporter")], ["reviewer", at(at(raw, "reviewer"), "model")],
    ...["accounts", "fallback"].flatMap((k) => list(at(rotation, k)).map((x): [string, unknown] => [`rotation.${k}`, x]))];
  for (const [k, v] of words) if (typeof v === "string" && isLayer(v)) return `"${k}" names ${providerOf(v)}, and ${providerOf(v)} is for its assigned doer only`;
  return "";
}

/** The launcher of a Paseo entry that is the login kit's builder entry for this provider, as "launch entry <profile>"
 *  prints it (a person may turn it off); "" for any other entry. */
export function kitLauncher(id: string, entry: unknown): string {
  if (!id.startsWith(LAYER) || entry === null || typeof entry !== "object" || Array.isArray(entry)) return "";
  const profile = id.slice(LAYER.length), command = at(entry, "command"), env = at(entry, "env");
  if (!Object.keys(entry).every((k) => ["enabled", "extends", "label", "command", "env"].includes(k))) return "";
  if (!Array.isArray(command) || command.length !== 3 || command[1] !== "run" || command[2] !== profile) return "";
  const launcher: unknown = command[0];
  if (typeof launcher !== "string" || !launcher.startsWith("/")) return "";
  const home = launcher.slice(0, launcher.lastIndexOf("/")) + "/profiles/" + profile;
  return at(entry, "extends") === "codex" && at(entry, "label") === "Mission builder " + profile && env !== null && typeof env === "object"
    && Object.keys(env).length === 1 && at(env, "CODEX_HOME") === home ? launcher : "";
}

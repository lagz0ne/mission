// A lead's start and the daemon that is to run it: what does not answer stops the start (shared/no-answer.ts).
import { noAnswer, SILENT } from "../../shared/no-answer.ts";
import { Die } from "./fail.ts";

/** How long a start waits for the first word of the daemon, its config. */
export const CONFIG_MS = 15_000;

/** For the catch of a read of a start: no answer stops it; another failure gives `or`. */
export const unlessSilent = <T>(or: T) => (e: unknown): T => { if (noAnswer(e)) throw new Die(SILENT); return or; };
/** For a read that says which daemon an account is picked on: every failure stops the start, as it was. */
export const mustRead = (e: unknown): never => { if (noAnswer(e)) throw new Die(SILENT); throw e; };
/** For a read that goes without an account pick: any failure gives `or`. */
export const orElse = <T>(or: T) => (): T => or;

/** A read of the daemon's config, within the time a start gives it. No answer stops the start; another failure gives `or`. */
export const within = async <T, O>(read: Promise<T> | undefined, or: O): Promise<T | O | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Die(SILENT)), CONFIG_MS); });
  try { return await Promise.race([read?.catch(unlessSilent(or)), late]); } finally { clearTimeout(timer); }
};
/** What each login of the daemon is built on, from its config. undefined: it has none to say. */
export const configAnswer = (port: { providerBases?(): Promise<Record<string, string>> }): Promise<Record<string, string> | undefined> => within(port.providerBases?.(), undefined);

// How a command ends early, as "die" ends the bash CLI.

/** "mission: <text>" on stderr, exit code. silent: no word, as when set -e stops bash. */
export class Die extends Error {
  readonly code: number;
  readonly silent: boolean;
  constructor(message: string, code = 1, silent = false) { super(message); this.code = code; this.silent = silent; }
}
/** A call to Paseo that failed. The message is what the paseo CLI prints after "Error: ". */
export class PaseoFail extends Error {
  /** A text, or any thrown value: its message. */
  constructor(err: unknown) { super(err instanceof Error ? err.message : String(err), { cause: err }); }
}

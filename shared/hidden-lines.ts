// The same optional preface for the manager, lead and doer.
export const HIDDEN_LINES = `Hidden lines for the app go first, before the road or text, each alone outside code. Never mix kinds. Omit if unsure.
<!-- quiet -->
Only for turns started by an agent, timer or job with nothing for the human. No questions, requests, decisions, blockers, faults, requested results or new or changed WAITING: human lines. An unchanged line is fine. Stay silent between steps or mark each message quiet too.
<!-- answers: first words -->
One per human question answered. Copy its first 3 to 20 whole words, all if shorter. Punctuation may become spaces. Omit if secret.`;

// Stop counts only visible lines. The linked host runs the same pattern without imports.
export const HIDDEN_PREFIX = /^(?:<!-- quiet -->[ \t]*\r?\n|(?:<!-- answers: (?=[^\r\n]*[\p{L}\p{N}])(?:(?!<!--|-->)[^\r\n])+ -->[ \t]*\r?\n)+)/u;

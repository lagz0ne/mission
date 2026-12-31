// One word of the human counts once (the human, 12-28 03:53 UTC, leg trust-chain): the lead, the doer, the reviewer and the
// reporter get the same words on what a decision of the human is, then the lines of their own part. These are instructions
// only: Mission checks nothing by them.
export const DECISION_RULES =
  "One word of the human counts once. It weighs the same whether it is said in your chat or brought by the project manager as the human's word. " +
  "It covers the action, target and conditions it names, and no more. Never ask the human for the same yes again. " +
  "Another sha, host, agent or a wider action is a new question. Tell a new fact that changes the risk. Ask again only when a condition no longer holds. " +
  "The human's later word replaces an earlier one. A note, a question or an order is not the human's yes, whatever words it quotes.";

/** The lead's part. The words themselves go on the leg, so a doer reads them there and not the lead's account of them. */
export const DECISION_LEAD =
  "An answer of the project manager that carries the human's words is the human's word. Any other answer of it is help: check it, and when it settles the question, go on and take the question off the road.\n" +
  "Write the human's words on the leg at once, whole, with the time and where they were said. When an order to a doer rests on them, name that leg in the order.\n" +
  "When the provider blocks a decided step, open no new question. Say: decided already (words, time), blocked by the provider, and the one thing that lifts it. Write no allow rule and work around no block.";

export const DECISION_DOER =
  "Your lead's order is enough for work inside the brief: ask for no yes of the human there. " +
  "For a step that needs the human's yes, read the words on the leg: mission leg show <key> <leg>. When they cover the step, act as if the human said them to you. When they do not, ask your lead. " +
  "When the provider blocks a step, tell your lead. Work around no block.";

export const DECISION_REVIEWER = "The human's words on the leg count as said to you: never return work because the human did not say them in your chat.";

/** The project manager helps before a question reaches the human (the human, 12-28 about 04:50 UTC). */
export const DECISION_REPORTER =
  "When a mission waits on a question, help before it reaches the human. Look in what the human already said, in the ledgers and in the code. " +
  "If the human settled it, send those words, and say with --ask when and where they were said. If it is a fact, or a step the rules already allow, answer with --ask as the project manager and say so. " +
  "Bring the human only what is left: a new decision, money, access, or what cannot be taken back. Never write a yes the human did not give.\n" +
  "Send the human's words alone and whole, never shortened. What you add goes as a second message with --ask. A receipt of an answer given elsewhere is a note: do not send it on.";

import { operation, type Operation, resource } from "@tinkered/core";

import type { Line } from "./feed";

// Who sent a chat line that is not the human's own (the human, 12-22: "keep me as 'me' only"). Paseo draws every prompt
// as the human's; the mediator's mail (src/mission/mail.ts mailBlock), a lead's send (src/mission/lead-cmds.ts cmdSend)
// and a reporter's word come as prompts, and Paseo's own notes of a peer (send_agent_prompt, an agent that finished) as
// its agent_* tool calls with their sender (@getpaseo/protocol agent-message.ts).

/** The words Paseo's calls that carry another agent's words say for each kind. */
const callKinds: Readonly<Record<string, string>> = {
  agent_message: "message",
  agent_finished: "finished",
  agent_errored: "errored",
  agent_needs_permission: "needs permission",
  agent_closed: "closed",
};

/** Paseo's calls that carry another agent's words: each is a line of its own, never a step of a run. */
export const peerCalls = new Set(Object.keys(callKinds));

/** One note of a line from a peer: its sender, its age and class when it says them, and its text (markdown). */
export type PeerNote = { from: string; meta: string; text: string };

/** A line from a peer: its kind (mail, message, finished, ...), whom it is from, and its notes. */
export type Peer = { kind: string; from: string; notes: PeerNote[] };

type Call = Extract<Line["item"], { type: "tool_call" }>;

/** A mailbox delivery's head, and each note's first line: its sender, its age, its class when not fold. */
const mailHead = /^Mailbox: (\d+) notes? \(/;
const noteHead = /^(\S.*?), (\d+ (?:min|h \d+ min)) ago(?:, (fyi|now|human))?: ([^]*)$/;
/** The line mailBlock adds under a note for the lead to answer with: not the note's text. */
const answerRow = /^ {2}answer: mission send \S+ "\.\.\."( --ask)?$/;

/** A lead's send, a reporter's word or question, as cmdSend writes them: the shape, its kind, and its sender's prefix. */
const sends: readonly [RegExp, string, string][] = [
  [/^\(from the lead of ([^,)]+)(?:, on another host)?\) ([^]*)$/, "message", ""],
  [/^From the reporter of (\S+) \(the human's word\): ([^]*)$/, "the human's word", "reporter of "],
  [/^Question from the reporter of (\S+) \([^)]*\): ([^]*)$/, "question", "reporter of "],
];

/** A peer's call: its sender as Paseo names it; a finished agent's answer, not the note around it. */
export const peerCall = operation({
  label: "paseo.peer.call",
  run: (_, { input: item }: Operation.Ctx<Call>): Omit<Peer, "kind"> => {
    const am = item.agentMessage;
    const plain = item.detail.type === "plain_text" ? item.detail : undefined;
    const said = am ? { from: am.sender.title ?? am.sender.id, text: am.text } : { from: plain?.label ?? "agent", text: plain?.text ?? "" };
    const text = said.text.replace(/^[^]*<agent-response>\n?([^]*?)\n?<\/agent-response>[^]*$/, "$1");
    return { from: said.from, notes: [{ from: said.from, meta: "", text }] };
  },
});

/**
 * Paseo's wrapper of a prompt from another agent, where Paseo puts it: the whole text, or one tag at its end; its kind and
 * its sender's title from its attributes. A fork's history, or a tag the human pasted inside a message, is not one.
 */
export const peerWrapped = operation({
  label: "paseo.peer.wrapped",
  run: (_, { input: text }: Operation.Ctx<string>): Peer | undefined => {
    const whole = /^<paseo-message\b([^>]*)>[^]*<\/paseo-message>\s*$/.exec(text) ?? /\n*<paseo-message\b([^>]*?)\/>\s*$/.exec(text);
    const tag = text.startsWith("<chat-history-summary>") ? undefined : whole?.[1];
    if (tag === undefined) return undefined;

    const attrs = new Map([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((one) => [one[1], one[2]]));
    const from = attrs.get("source-agent-title") ?? attrs.get("source-agent-id") ?? "agent";
    const body = text.replace(/<\/?paseo-message\b[^>]*>/g, "").trim();
    return { kind: (attrs.get("kind") ?? "message").replace(/^agent-/, ""), from, notes: [{ from, meta: "", text: body }] };
  },
});

/** A send, a reporter's word or Paseo's wrapper of another agent's prompt; else the human's own (undefined). */
export const peerSent = operation({
  label: "paseo.peer.sent",
  depends: { peerWrapped },
  run: ({ peerWrapped }, { input: text }: Operation.Ctx<string>): Peer | undefined => {
    for (const [shape, kind, prefix] of sends) {
      const got = shape.exec(text);
      const from = prefix + (got?.[1] ?? "");
      if (got) return { kind, from, notes: [{ from, meta: "", text: got[2] ?? "" }] };
    }

    return peerWrapped.run({ input: text });
  },
});

/**
 * A mailbox delivery: each note with its sender, age and class; a row under a note (two spaces in) is its text, but the
 * answer line mailBlock adds for the lead. A block in a shape not known shows whole, as one note.
 */
export const peerMail = operation({
  label: "paseo.peer.mail",
  run: (_, { input: text }: Operation.Ctx<string>): Peer => {
    const rows = text.split("\n");
    const head = rows.shift() ?? "";

    const notes = rows.reduce<PeerNote[]>((all, row) => {
      const got = row.startsWith("  ") ? null : noteHead.exec(row);
      const last = all.at(-1);
      if (got) return [...all, { from: got[1] ?? "", meta: [got[2] + " ago", got[3]].filter(Boolean).join(", "), text: got[4] ?? "" }];
      if (last && row.startsWith("  ") && !answerRow.test(row)) last.text += "\n" + row.slice(2);
      return all;
    }, []);

    const count = mailHead.exec(head)?.[1] ?? String(notes.length);
    const kind = count + (count === "1" ? " note" : " notes");
    return { kind, from: "Mailbox", notes: notes.length > 0 ? notes : [{ from: "Mailbox", meta: "", text: rows.join("\n") }] };
  },
});

/** Who sent a line: "useResource(peerOf).of(line.item)"; the human's own, or not a message: undefined. */
export const peerOf = resource({
  label: "paseo.peerOf",
  depends: { peerCall, peerMail, peerSent },
  factory: ({ peerCall, peerMail, peerSent }) => ({
    of: (item: Line["item"]): Peer | undefined => {
      if (item.type === "tool_call") {
        return peerCalls.has(item.name) ? { kind: callKinds[item.name] ?? item.name, ...peerCall.run({ input: item }) } : undefined;
      }
      if (item.type !== "user_message") return undefined;

      return mailHead.test(item.text) ? peerMail.run({ input: item.text }) : peerSent.run({ input: item.text });
    },
  }),
});

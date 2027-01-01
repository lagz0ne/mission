import { operation, type Operation, resource } from "@tinkered/core";

import { type Agent, humanMessagePrefix } from "./contract";
import type { Line } from "./feed";

// Who sent a chat line that is not the human's own (the human, 12-22: "keep me as 'me' only"). Paseo draws every prompt
// as the human's; the mediator's mail (src/mission/mail.ts mailBlock), a lead's send (src/mission/lead-cmds.ts cmdSend)
// and a reporter's word come as prompts, and Paseo's own notes of a peer (send_agent_prompt, an agent that finished) as
// its agent_* tool calls with their sender (@getpaseo/protocol agent-message.ts). Project chat also gets a lead's
// coordination and the coordinator's wake (shared/manager-send.ts coordination, managerUpdate); tests/peer.test.ts reads
// their real text.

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

/**
 * A lead's send, a reporter's word or question (cmdSend), a lead's coordination and the coordinator's wake to Project
 * chat (shared/manager-send.ts): the whole shape from the start, its kind, its sender (a fixed start, then the group
 * that names it), and the groups of its text and of the words beside it.
 */
type Send = {
  shape: RegExp;
  kind: string;
  from: string;
  who?: number;
  said: number;
  meta: readonly number[];
};

const sends: readonly Send[] = [
  {
    shape: /^\(from the lead of ([^,)]+)(?:, on another host)?\) ([^]*)$/,
    kind: "message",
    from: "",
    who: 1,
    said: 2,
    meta: [],
  },
  {
    shape: /^From the reporter of (\S+) \(the human's word\): ([^]*)$/,
    kind: "the human's word",
    from: "reporter of ",
    who: 1,
    said: 2,
    meta: [],
  },
  {
    shape: /^Question from the reporter of (\S+) \([^)]*\): ([^]*)$/,
    kind: "question",
    from: "reporter of ",
    who: 1,
    said: 2,
    meta: [],
  },
  // its head line is not its text: beside it, its flags (none when plain) and another host
  {
    shape:
      /^Coordination from the lead of (([^\s/]+)\/[^\s/]+)( on another host)? for \2\/[^\s/]+ \((plain|--ask(?: --now)?(?: --fyi)?|--now(?: --fyi)?|--fyi), no human mandate\)\.\n([^]*)$/,
    kind: "coordination",
    from: "",
    who: 1,
    said: 5,
    meta: [4, 3],
  },
  // all of it is its text; its project beside it
  {
    shape:
      /^(Project coordination only\. Lead activity changed\. Refresh mission board (\S+) and mission news \2 --mark\. Verify current evidence before acting\. Stay silent unless the human needs a decision, a blocker needs their help, or a requested outcome is verified\.)\s*$/,
    kind: "coordination",
    from: "Project coordinator",
    said: 1,
    meta: [2],
  },
  // the three words of the goal loop (server/goal-loop.ts): all of each is its text, its mission or project beside it
  {
    shape:
      /^(Mission goal check for (\S+)\. (?:Doer [\w-]+(?:, [\w-]+)* works and wrote no report|No report and no move|Ready work waits for a check) since [^\n]* When it is fine, answer with a quiet turn\. This comes once for each silence\.)\s*$/,
    kind: "goal check",
    from: "Mission",
    said: 1,
    meta: [2],
  },
  {
    shape:
      /^(Mission report for (\S+)\. \d\d:\d\d UTC, doer [^\n]* When it is fine, answer with a quiet turn\.)\s*$/,
    kind: "report",
    from: "Mission",
    said: 1,
    meta: [2],
  },
  {
    shape:
      /^(Project coordination only\. Work stands still\. ([^\s/]+)\/\S+: (?:no report and no move|ready work waits for a check) since [^\n]* This comes once for each silence\.)\s*$/,
    kind: "coordination",
    from: "Project coordinator",
    said: 1,
    meta: [2],
  },
];

/** A peer's call: its sender as Paseo names it; a finished agent's answer, not the note around it. */
export const peerCall = operation({
  label: "paseo.peer.call",
  run: (_, { input: item }: Operation.Ctx<Call>): Omit<Peer, "kind"> => {
    const am = item.agentMessage;
    const plain = item.detail.type === "plain_text" ? item.detail : undefined;
    const said = am ? { from: am.sender.title || am.sender.id, text: am.text } : { from: plain?.label ?? "agent", text: plain?.text ?? "" };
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
    const from = attrs.get("source-agent-title") || attrs.get("source-agent-id") || "agent";
    const body = text.replace(/<\/?paseo-message\b[^>]*>/g, "").trim();
    return { kind: (attrs.get("kind") ?? "message").replace(/^agent-/, ""), from, notes: [{ from, meta: "", text: body }] };
  },
});

/** One of the sends above as it matched: its sender, its text, and the words beside it ("plain" says nothing). */
const peerSend = operation({
  label: "paseo.peer.send",
  run: (_, { input: { send, got } }: Operation.Ctx<{ send: Send; got: RegExpExecArray }>): Peer => {
    const from = send.from + (send.who === undefined ? "" : (got[send.who] ?? ""));
    const meta = send.meta
      .map((at) => got[at]?.trim() ?? "")
      .filter((word) => word !== "" && word !== "plain");
    return {
      kind: send.kind,
      from,
      notes: [{ from, meta: meta.join(", "), text: got[send.said] ?? "" }],
    };
  },
});

/**
 * A send, a reporter's word, a coordination or Paseo's wrapper of another agent's prompt; else the human's own
 * (undefined). A wrapper's text is read for a send too, so its head is not shown and its sender is the one it names.
 */
export const peerSent = operation({
  label: "paseo.peer.sent",
  depends: { peerWrapped, peerSend },
  run: ({ peerWrapped, peerSend }, { input: text }: Operation.Ctx<string>): Peer | undefined => {
    const wrapped = peerWrapped.run({ input: text });
    const body = wrapped?.notes[0]?.text ?? text;
    for (const send of sends) {
      const got = send.shape.exec(body);
      if (got) return peerSend.run({ input: { send, got } });
    }

    return wrapped;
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

/** A sender with no title is named by its id. */
const agentId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the tab knows of a sender. */
export type Known = Pick<Agent, "title" | "labels" | "reporter">;

/** The project a Project chat is of, when an agent is one; a label alone does not make one. */
const chatFor = operation({
  label: "paseo.peer.chatFor",
  run: (_, { input: { labels, reporter } }: { input: Known }): string =>
    labels.mission === "reporter" && (reporter === "verified" || reporter === "archived")
      ? (labels.project ?? "")
      : "",
});

/** The mission ("project/mission") an agent is the lead or a doer of; "" for any other, and for a Project chat. */
const missionOf = operation({
  label: "paseo.peer.missionOf",
  run: (_, { input: { labels } }: { input: Known }): string => {
    const { project, mission } = labels;
    return project && mission && mission !== "reporter" ? `${project}/${mission}` : "";
  },
});

/**
 * The name of a sender Paseo gave only by its id: its project's Project chat, its mission as a lead, its title, its
 * mission as a doer; an agent the tab does not know, its short id.
 */
export const peerKnownAs = operation({
  label: "paseo.peer.knownAs",
  depends: { chatFor, missionOf },
  run: (
    { chatFor, missionOf },
    { input: { id, agent } }: { input: { id: string; agent: Known | undefined } },
  ): string => {
    const short = id.slice(0, 7);
    if (!agent) return short;

    const project = chatFor.run({ input: agent });
    if (project) return "Project chat for " + project;

    const mission = missionOf.run({ input: agent });
    if (mission && agent.labels.role === "lead") return mission;
    return agent.title || (mission ? "doer of " + mission : short);
  },
});

/** The name of a sender: `idOf` a name that is an id (else ""), and what to call that one. */
export const peerNames = resource({
  label: "paseo.peer.names",
  depends: { peerKnownAs },
  factory: ({ peerKnownAs }) => ({
    idOf: (from: string) => (agentId.test(from) ? from : ""),
    of: (id: string, agent: Known | undefined) => peerKnownAs.run({ input: { id, agent } }),
  }),
});

/** Who sent a line: "useResource(peerOf).of(line.item)"; the human's own, or not a message: undefined. */
export const peerOf = resource({
  label: "paseo.peerOf",
  depends: { peerCall, peerMail, peerSent },
  factory: ({ peerCall, peerMail, peerSent }) => {
    const fromText = (text: string) =>
      mailHead.test(text) ? peerMail.run({ input: text }) : peerSent.run({ input: text });
    const call = (item: Call): Peer | undefined => {
      if (!peerCalls.has(item.name)) return undefined;
      const peer = peerCall.run({ input: item });
      if (item.name === "agent_message") {
        const sent = fromText(peer.notes[0]?.text ?? "");
        if (sent?.kind === "coordination") return sent;
      }
      return { kind: callKinds[item.name] ?? item.name, ...peer };
    };
    const message = (item: Extract<Line["item"], { type: "user_message" }>) => {
      if (item.clientMessageId?.startsWith(humanMessagePrefix)) return undefined;
      if (item.messageId?.startsWith(humanMessagePrefix)) return undefined;

      // Older sends lack the prefix. Neither coordination command attaches files.
      if (item.images?.length && sends.some((send) => send.kind === "coordination" && send.shape.test(item.text))) {
        return undefined;
      }
      return fromText(item.text);
    };

    return {
      fromText,
      of: (item: Line["item"]): Peer | undefined => {
        if (item.type === "tool_call") return call(item);
        return item.type === "user_message" ? message(item) : undefined;
      },
    };
  },
});

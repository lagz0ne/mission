import { useData, useResource, useRun } from "@tinkered/react";
import { Clock, Image, ListEnd, Paperclip } from "lucide-react";

import { CopyButton } from "@/components/copy";
import { Button } from "@/components/ui/button";

import { Rewind } from "./agent-menu";
import { chatListed } from "./chat-listed";
import { chatPlace } from "./chat-place";
import { ChatTime } from "./chat-time";
import { humanMessagePrefix } from "./contract";
import { pictures } from "./feed";
import { homes } from "./homes";
import { LinkedText } from "./links";
import { drafts, outbox, type Outgoing } from "./outbox";
import { messageFiles } from "./send-files";
import { editBack, sendAgain, sendNow, takeBack } from "./sending";

// The human's own messages in the chat: a line of the timeline (chat-screen.tsx, You), and one still on its way
// (outbox.ts), in the same look and place, so its line takes that place with nothing moving. A quiet mark says it is on
// its way; a failure stays on it, with what to do.

/** The chat a fork began with, folded: Paseo sends it in the first message, before what the fork does. */
function History({ text }: { text: string }) {
  return text ? (
    <details data-history className="ml-auto max-w-[94%] text-xs text-muted-foreground">
      <summary className="cursor-pointer text-right select-none">
        Forked with the chat so far · {text.split("\n").length} lines
      </summary>
      <pre className="mt-1 max-h-96 overflow-auto font-mono whitespace-pre-wrap">{text}</pre>
    </details>
  ) : null;
}

/** A fork's history at the start of a message, and what follows it. */
const forked = /^<chat-history-summary>\n([^]*)\n<\/chat-history-summary>\n*([^]*)$/;

/** A file the human sent with a message, as Paseo keeps it. */
type Sent = { fileName: string; mimeType: string };

/** Under the human's message, one chip for each file it carried: its kind's icon and its name. */
function SentFiles({ files = [] }: { files?: readonly Sent[] }) {
  return files.length ? (
    <ul className="ml-auto flex max-w-[94%] flex-wrap justify-end gap-1">
      {files.map((one, at) => {
        const kind = one.mimeType.startsWith("image/") ? "image" : "file";
        const name = one.fileName || kind;
        const Icon = kind === "image" ? Image : Paperclip;
        return (
          <li
            key={at}
            data-sent-file={kind}
            aria-label={`Attached: ${name}`}
            title={name}
            className="flex max-w-48 items-center gap-1 rounded-md border bg-card px-1.5 py-0.5 text-xs text-muted-foreground"
          >
            <Icon className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{name}</span>
          </li>
        );
      })}
    </ul>
  ) : null;
}

/**
 * A message from the human, as written, its links live (links.tsx). A long one takes nearly the whole column, with a
 * small step on the left (the human, 12-25: "slightly bigger, ... a little bit more space in the left"). A fork's first
 * message folds its history. Under it, a chip for each file it carried, then where it stands while it is on its way
 * (`state`), then its actions.
 */
export function Said({
  agent,
  text,
  message,
  files,
  time,
  state,
}: {
  agent: string;
  text: string;
  message?: string;
  files?: readonly Sent[];
  time?: string;
  state?: { one: Outgoing; blocked: boolean };
}) {
  const [, history = "", said = text] = forked.exec(text) ?? [];
  return (
    <div data-you className="group flex flex-col gap-1">
      <History text={history} />
      <div className="relative ml-auto w-fit max-w-[94%]">
        <div
          data-said
          className="rounded-lg bg-card px-3 py-2 text-sm whitespace-pre-wrap wrap-anywhere sm:text-base [&_a]:underline [&_a]:underline-offset-2"
        >
          <LinkedText text={said} />
        </div>
        {state ? <OnItsWay one={state.one} blocked={state.blocked} /> : null}
      </div>
      <SentFiles files={files} />
      {state ? <Where one={state.one} blocked={state.blocked} /> : null}
      <SaidActions
        agent={agent}
        said={said}
        message={message}
        going={!!state && !stuck.has(state.one.stand)}
        time={time}
      />
    </div>
  );
}

/**
 * Keep the room for copy, rewind and time until the message lands. A failed send can still be copied.
 * They take none of its width, and little height: the row reaches into the gap to the next line. Under the last line
 * of the chat that gap is 4 px, then comes the working band (working.tsx).
 */
function SaidActions({
  agent,
  said,
  message,
  going,
  time,
}: {
  agent: string;
  said: string;
  message?: string;
  going: boolean;
  time?: string;
}) {
  return (
    <div
      className={`${going ? "invisible" : ""} -mt-1 -mb-2.5 ml-auto [[data-chat-column]>:last-child_&]:-mb-1 flex h-6 items-center max-sm:h-11 pointer-coarse:h-11`}
    >
      <div className="flex items-center">
        {said ? (
          // Feedback grows to the left, without changing the width of the message.
          <div className="relative size-6 max-sm:size-11 pointer-coarse:size-11">
            <CopyButton
              label="Copy message"
              text={() => said}
              className="absolute right-0 h-full min-w-full cursor-pointer justify-center px-1 whitespace-nowrap focus-visible:-outline-offset-2 data-failed:[&_svg]:hidden"
            />
          </div>
        ) : null}
        {message ? <Rewind agent={agent} message={message} /> : null}
        {/* on its way: no rewind yet, but its room, so copy stays in its place when it comes */}
        {going && !message ? (
          <span aria-hidden className="size-6 max-sm:size-11 pointer-coarse:size-11" />
        ) : null}
      </div>
      {/* Reserve the time's place while sending so Copy and Rewind stay put. */}
      <span className="flex w-18 justify-end">
        {!going && time ? <ChatTime time={time} /> : null}
      </span>
    </div>
  );
}

/**
 * On its way, a small clock on the message's corner, over it: it takes no room, so its going moves nothing. Said to a
 * screen reader.
 */
function OnItsWay({ one, blocked }: { one: Outgoing; blocked: boolean }) {
  const going = (one.stand === "waiting" && !one.waitingLink) || one.stand === "sending";
  return going && !blocked ? (
    <span
      role="status"
      aria-label="Sending"
      data-sending
      className="absolute -bottom-1 -left-1 grid size-4 place-items-center rounded-full border bg-background text-muted-foreground"
    >
      <Clock className="size-2.5" aria-hidden />
    </span>
  ) : null;
}

/**
 * Where a message stands in words, under it, when it waits longer than a send: after the running turn (queued, as
 * Paseo queues it), behind a message that failed, or failed itself.
 */
function Where({ one, blocked }: { one: Outgoing; blocked: boolean }) {
  if (stuck.has(one.stand)) return <Trouble one={one} />;

  return <WhereGoing one={one} blocked={blocked} />;
}

/** A message that is not failed: waiting on the link, behind another, on its files, or after this turn. */
function WhereGoing({ one, blocked }: { one: Outgoing; blocked: boolean }) {
  if (one.waitingLink) {
    return (
      <div className="ml-auto flex max-w-[94%] flex-col items-end gap-1">
        <Waits kind="link" said="Waiting for the connection" />
        <Mend one={one} />
      </div>
    );
  }
  if (blocked) {
    return (
      <div className="ml-auto flex max-w-[94%] flex-col items-end gap-1">
        <Waits kind="blocked" said="Waits for the message above" />
        <Mend one={one} />
      </div>
    );
  }

  if (one.stand === "waiting") return <WaitsForFiles one={one} />;

  const queued = one.queue && !one.landed && one.stand !== "sent";
  return queued ? <Queued one={one} /> : null;
}

/** A message whose files are still going up goes once they are; till then the human can edit or remove it. */
function WaitsForFiles({ one }: { one: Outgoing }) {
  const files = useData(messageFiles.where({ agent: one.agent }));
  if (!files.some((file) => file.message === one.id && file.stand === "going")) {
    return one.queue ? <Queued one={one} /> : null;
  }

  return (
    <div className="ml-auto flex max-w-[94%] flex-col items-end gap-1">
      <Waits kind="files" said="Sends when its files are up" />
      <Mend one={one} />
    </div>
  );
}

const queueWords = {
  sending: "Sending now…",
  missing: "This message is no longer in the queue.",
  dispatching: "Already sending.",
  unknown: "The server didn’t confirm Send now. Check the chat.",
  moved: "The chat changed servers. Check the original queue.",
};

function Queued({ one }: { one: Outgoing }) {
  const promote = useRun(sendNow);
  const said = one.promotion ? queueWords[one.promotion] : "Sends after this turn";
  return (
    <div
      className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-2 text-right"
      role="status"
    >
      <Waits kind="queued" said={said} />
      {one.stand === "queued" && !one.promotion ? (
        <Button
          type="button"
          size="sm"
          variant="plain"
          className="max-sm:h-11 pointer-coarse:h-11"
          onClick={() => promote.run({ input: { agent: one.agent, id: one.id } })}
        >
          Send now
        </Button>
      ) : null}
    </div>
  );
}

/** Why a message waits, in small words under it. */
function Waits({ kind, said }: { kind: "blocked" | "queued" | "files" | "link"; said: string }) {
  return (
    <p data-waits={kind} className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
      {kind === "queued" ? <ListEnd className="size-3.5" aria-hidden /> : null}
      {said}
    </p>
  );
}

/**
 * A message that failed: not sent, when surely not; else not confirmed, and the human looks before sending it again.
 * Send again uses its own id, so the daemon takes it once. Edit puts it back in the box, once the box is clear; Remove
 * drops it. The messages after it wait until one of these, or until its line shows it went.
 */
function Trouble({ one }: { one: Outgoing }) {
  const unsent = one.stand === "unsent";
  return (
    <div
      role="alert"
      data-trouble={one.stand}
      className="ml-auto flex max-w-[94%] flex-col items-end gap-1 text-right text-xs"
    >
      <p className="text-destructive" title={one.reason || undefined}>
        {unsent
          ? "Not sent."
          : "Could not confirm it was sent. Look in the chat before you send it again."}
        {one.error ? <span className="text-muted-foreground"> {one.error}</span> : null}
      </p>
      <Mend one={one} again={!one.over && !one.answer} />
    </div>
  );
}

/**
 * What the human can do with a message that failed (`again`), or waits behind one: send it again, edit it (once the box
 * is clear), remove it.
 */
function Mend({ one, again = false }: { one: Outgoing; again?: boolean }) {
  const resend = useRun(sendAgain);
  const back = useRun(takeBack);
  const edit = useRun(editBack);
  const busy = useData(drafts, (all) => {
    const draft = all.get(one.agent)?.();
    return !!draft?.text || !!draft?.reading;
  });
  const attached = useData(pictures, (all) => !!all[one.agent]?.length);
  const filed = useData(messageFiles.where({ agent: one.agent })).some((file) => !file.message);
  const occupied = busy || attached || filed;
  const key = { agent: one.agent, id: one.id };

  return (
    <>
      {occupied ? (
        <p className="text-xs text-muted-foreground">Clear the box to edit this message.</p>
      ) : null}
      <div className="flex gap-1">
        {again ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-again
            disabled={resend.status === "pending"}
            className="max-sm:h-9"
            onClick={() => resend.run({ input: key })}
          >
            Send again
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-edit
          disabled={occupied}
          className="max-sm:h-9"
          onClick={() => edit.run({ input: key })}
        >
          Edit
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-remove
          className="text-destructive max-sm:h-9"
          onClick={() => back.run({ input: key })}
        >
          Remove
        </Button>
      </div>
    </>
  );
}

/** A failed message, or one waiting on a failed one, holds the ones sent after it to the same agent. */
const stuck = new Set(["unsent", "unclear"]);

/**
 * The human's messages to this agent still on their way, at the chat's newest end, in the order sent: each in the look
 * its line will have (Said), until that line takes its place. A plugin's command shows only if it failed, or while its
 * files are on their way: no plugin may take it then, and it goes as a message.
 */
export function OutgoingRows({ agent }: { agent: string }) {
  const server = useData(homes)[agent] ?? "";
  const listed = useResource(chatListed);
  const place = useResource(chatPlace);
  // one for another server's agent of this id stands in that one's chat; one for an agent that moved stays with it. One
  // a reload brought back always shows: its server may go by another way now, and the human must find their words
  const mine = useData(outbox.where({ agent })).filter((one) => {
    const theirs = place(one);
    return one.restored || theirs === server || !listed({ agent, server: theirs });
  });
  const all = mine.toSorted((a, b) => a.at - b.at);
  const firstStuck =
    all.find((one) => !one.over && (stuck.has(one.stand) || one.waitingLink))?.at ??
    Number.POSITIVE_INFINITY;

  const going = useData(messageFiles.where({ agent })).filter((file) => file.stand === "going");
  const waits = new Set(going.map((file) => file.message));

  return (
    <>
      {all
        .filter((one) => !one.landed && (!one.command || stuck.has(one.stand) || waits.has(one.id)))
        .map((one) => (
          <OutgoingRow
            key={one.id}
            one={one}
            blocked={!one.answer && one.stand === "waiting" && one.at > firstStuck}
          />
        ))}
    </>
  );
}

/** One message on its way, as its line will draw it. */
function OutgoingRow({ one, blocked }: { one: Outgoing; blocked: boolean }) {
  const { text, images } = one.body();
  const sent = useData(messageFiles.where({ agent: one.agent }));
  // as its line will have them (sent-files.server.ts): the pictures, then the files
  const files = [
    ...images.map((image) => ({ fileName: image.fileName ?? "", mimeType: image.mimeType })),
    ...sent
      .filter((file) => file.message === one.id)
      .toSorted((a, b) => a.at - b.at)
      .map((file) => ({ fileName: file.name, mimeType: file.mimeType })),
  ];
  return (
    // No content-visibility: at the newest end it is always seen, and a first frame at the guessed size would move rows.
    // No rewind yet: the daemon has no such message until its line comes.
    <div data-outgoing={one.id}>
      <Said agent={one.agent} text={text} files={files} state={{ one, blocked }} />
    </div>
  );
}

/** A message of the human's, as its line has it. */
type Item = {
  text: string;
  messageId?: string;
  clientMessageId?: string;
  images?: readonly Sent[];
};

/**
 * The human's line in the chat. While its send is still on its way, or failed, it keeps where it stands (by the id the
 * tab gave it), so the line takes the place of the message on its way with the same mark.
 */
export function Mine({ agent, item, time }: { agent: string; item: Item; time: string }) {
  const id = [item.clientMessageId, item.messageId].find((one) =>
    one?.startsWith(humanMessagePrefix),
  );
  const one = useData(outbox.of({ agent, id: id ?? "" }));
  return (
    <Said
      agent={agent}
      text={item.text}
      time={time}
      message={item.messageId}
      files={item.images}
      state={one ? { one, blocked: false } : undefined}
    />
  );
}

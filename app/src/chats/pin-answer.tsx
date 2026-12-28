import { data } from "@tinkered/core";
import { useController, useData, useResource } from "@tinkered/react";

import { AnswerBox } from "@/board/answer-box";
import type { PinShown } from "@/board/pins";
import { openPanel } from "@/paseo/card-sends";
import { relay } from "@/paseo/relay";

const pinReplies = data<Readonly<Record<string, string>>>({
  label: "chat.pinReplies",
  initial: {},
});

type To = { id: string; panel: string; lead: string };

/** Any standing pin accepts a reply. The open ask panel renders its own Answer instead. */
export function PinAnswer({ pin, ...to }: To & { pin: PinShown }) {
  if (!to.lead || pin.gone) return null;

  // The question number identifies the reply, never whether the person can write one.
  const number = /\bQ\d+\b/i.exec(pin.text + " " + pin.pin)?.[0];
  const name = number ? number.toUpperCase() + " (" + pin.pin + ")" : pin.pin;
  return <Reply {...to} name={name} />;
}

function Reply({ id, panel, lead, name }: To & { name: string }) {
  const open = useController(openPanel);
  const replies = useController(pinReplies);
  const draft = useData(pinReplies, (all) => all[id] ?? "");
  const { client } = useResource(relay);

  const save = (text: string) => replies.update((all) => ({ ...all, [id]: text }));
  const send = (text: string) => {
    const current = open.get();
    if (current.id !== panel || current.pin !== id || current.lead !== lead) return;
    // The card send folds the panel synchronously. The outbox keeps failed replies and their retry ids.
    void client.sendAgentMessage(lead, name + ": " + text.trim()).catch(() => undefined);
    save("");
  };

  return (
    <AnswerBox
      key={id}
      leg={name}
      placeholder="Reply"
      draft={draft}
      onType={save}
      pending={false}
      done={undefined}
      onSend={send}
    />
  );
}

import { useData } from "@tinkered/react";

import { agents } from "@/paseo/chat";

// The purposes the chats on no mission have now (their Paseo label `purpose`, src/chats/threads.ts): a purpose box
// offers them, so a chat joins a purpose by its word and does not start a near twin of it.

/** The purposes in use, as a datalist the purpose boxes read (`list="chat-purposes"`). */
export function Purposes() {
  const words = useData(agents, (list) =>
    [...new Set(list.map((one) => (one.labels.purpose ?? "").trim()).filter(Boolean))]
      .sort()
      .join("\n"),
  );
  return (
    <datalist id="chat-purposes">
      {words
        .split("\n")
        .filter(Boolean)
        .map((word) => (
          <option key={word} value={word} />
        ))}
    </datalist>
  );
}

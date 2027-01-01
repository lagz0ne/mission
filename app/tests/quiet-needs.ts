// One table of what is for the human, and of each place a reply with it can stand in a turn. The chat's test and the
// push's test both go through it: none of these may read as quiet.

export const needs = [
  ["a question", "Which key should I use?"],
  ["a question with no mark of one", "Do you want me to deploy now"],
  ["an ask", "Approve the deployment."],
  ["sign in", "Sign in to the host."],
  ["sign in again", "The token ran out: you have to sign in again."],
  ["sign back in", "To continue, sign back in to the console."],
  ["log in", "The token ran out, so log in on the phone."],
  ["log into", "The deploy stops until someone signs the form and LOG INTO the console."],
  ["log back in", "The session ended: log back in."],
  ["log yourself back in", "You can log yourself back in now."],
  ["a refusal", "Permission denied. Deployment stopped."],
  ["a card", "\x60\x60\x60ui\nCard(1)\n\x60\x60\x60"],
] as const;

/** The agent's word on its own sign-in is a report, and reads as quiet wherever a harmless reply does. */
export const own = "I can now sign in.";

const say = (text: string) => ({ type: "assistant_message", text });

/** Each place, with the items of a turn that has `words` there. Unmarked, only a notice can read as quiet. */
export const stands = (words: string, tool: object) =>
  [
    ["the only reply, no mark", [say(`Nothing new.\n${words}`)]],
    ["before a quiet reply, no mark", [say(`Nothing new.\n${words}`), tool, say("Nothing new.")]],
    [
      "short, before a tool and a quiet summary",
      [say(words), tool, say("<!-- quiet -->\nNothing new.")],
    ],
    ["mark first", [say(`<!-- quiet -->\n${words}`)]],
    ["mark last", [say(`${words}\n<!-- quiet -->`)]],
  ] as const;

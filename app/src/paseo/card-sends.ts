import { data } from "@tinkered/core";

/**
 * How many messages the plugins' cards sent to each agent from this tab (relay.ts). A panel that shows a card keeps the
 * count it opened at, and shuts once a button in the card sent something (src/chats/pin-bar.tsx).
 */
export const cardSends = data<Readonly<Record<string, number>>>({
  label: "paseo.cardSends",
  initial: {},
});

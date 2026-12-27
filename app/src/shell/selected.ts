/** One selected look for every menu (the human, 12-22: the current sidebar item was not selected on a mission's page,
 *  "make sure others to match"): the theme's accent behind the item of the open page. */
export const selectedPlace = "aria-[current=page]:bg-accent aria-[current=page]:text-foreground";

/** A menu row that holds the link of the open page. */
export const selectedRow = "has-[a[aria-current=page]]:bg-accent";

/**
 * The item of each page, the first that matches: each item owns its own path and the paths under it. Pages with no item
 * of their own show the item they belong to: a mission (with any panel open) is Missions; an agent's chat,
 * here or on a host, is Chats; a workspace's terminals are Terminals, its files Missions (a file opens full from a
 * mission's chat); a host and a plugin's screen are Settings.
 */
export const owners = [
  [/^\/$/, "/"],
  [/^\/m(\/|$)/, "/"],
  [/^\/(chats|agents)(\/|$)/, "/chats"],
  [/^\/hosts\/[^/]+\/a(\/|$)/, "/chats"],
  [/^\/workspaces\/[^/]+\/terminals(\/|$)/, "/terminals"],
  [/^\/workspaces(\/|$)/, "/"],
  [/^\/terminals(\/|$)/, "/terminals"],
  [/^\/(accounts|engines)(\/|$)/, "/accounts"],
  [/^\/harnesses(\/|$)/, "/harnesses"],
  [/^\/(settings|hosts|plugins)(\/|$)/, "/settings"],
] as const;

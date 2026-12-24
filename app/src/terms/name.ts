import { resource } from "@tinkered/core";

// One name for a terminal (term-links, the human 12-23 03:57: "the terminal link should have a name (or render a random
// name so user can be recalled from the chat"). The name a person or an agent gave it; else two friendly words made from
// its id ("calm-otter"): the same on every screen, host and reload, and nothing is stored. A name that says nothing is no
// name given: the command line's "For you: <command>", Paseo's "Terminal 6", a shell's name, or the command itself (the
// title, which the shell sets to what runs). The command line is to make the same words from the same id
// (src/mission/term.ts, the next part of term-links): then a test in each pins the same ids to the same names.

const adjectives = [
  "amber",
  "bold",
  "brave",
  "brisk",
  "calm",
  "clear",
  "clever",
  "cosy",
  "crisp",
  "daring",
  "deft",
  "eager",
  "fair",
  "fleet",
  "fond",
  "frank",
  "gentle",
  "glad",
  "golden",
  "grand",
  "happy",
  "hardy",
  "honest",
  "jolly",
  "keen",
  "kind",
  "lively",
  "loyal",
  "lucky",
  "mellow",
  "merry",
  "mild",
  "modest",
  "neat",
  "nimble",
  "noble",
  "patient",
  "plucky",
  "polite",
  "proud",
  "quick",
  "quiet",
  "rapid",
  "ready",
  "rosy",
  "royal",
  "sharp",
  "shy",
  "silver",
  "sleek",
  "smart",
  "snug",
  "steady",
  "sunny",
  "swift",
  "tidy",
  "tough",
  "trusty",
  "upbeat",
  "vivid",
  "warm",
  "wise",
  "witty",
  "zesty",
] as const;

const animals = [
  "badger",
  "bear",
  "beaver",
  "bison",
  "camel",
  "cobra",
  "crane",
  "crow",
  "deer",
  "dingo",
  "dolphin",
  "eagle",
  "falcon",
  "ferret",
  "finch",
  "fox",
  "gecko",
  "goose",
  "hare",
  "hawk",
  "heron",
  "horse",
  "ibis",
  "koala",
  "lark",
  "lemur",
  "lion",
  "llama",
  "lynx",
  "magpie",
  "marten",
  "mole",
  "moose",
  "newt",
  "otter",
  "owl",
  "panda",
  "parrot",
  "pelican",
  "puffin",
  "quail",
  "rabbit",
  "raven",
  "robin",
  "salmon",
  "seal",
  "shark",
  "sloth",
  "snail",
  "sparrow",
  "squid",
  "stork",
  "swan",
  "tiger",
  "toad",
  "trout",
  "turtle",
  "walrus",
  "weasel",
  "whale",
  "wolf",
  "wombat",
  "wren",
  "yak",
] as const;

/** A shell's own name, as Paseo or the shell's title gives it ("zsh", "-bash", "/bin/sh"): no name given. */
const shells = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "tcsh",
  "csh",
  "nu",
  "pwsh",
  "powershell",
  "login",
]);

/** The command line's name for a terminal opened with no --name (src/mission/term.ts): "For you: <command>". */
const forYou = /^for you:\s*/i;

/** A shell's own name or its path, alone ("zsh", "-bash", "/bin/sh"); a command that ends in one is no shell. */
const shellName = new RegExp(`^-?(?:\\S*/)?(?:${[...shells].join("|")})$`, "i");

/** A terminal's names, and its title. */
export type TermNames = {
  id: string;
  /** The names a person or a lead gave, the first first: its owner record's, its lead's note of it (mission term). */
  names: readonly (string | null | undefined)[];
  /** Paseo's own name; never its title, which the shell sets to what runs now, so a name never moves with it. */
  paseo?: string | null;
  title?: string | null;
};

/** The two words for an id, and whether a name says something: what termNames reads. */
const termRules = resource({
  label: "terms.rules",
  factory: () => ({
    /** Two friendly words from an id: FNV-1a of its text, the low bits pick the first word, the next the second. */
    words: (id: string): string => {
      let hash = 0x811c9dc5;
      for (const char of id) {
        hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
      }
      return `${adjectives[hash % 64] ?? "calm"}-${animals[(hash >>> 6) % 64] ?? "otter"}`;
    },

    /** Move the three-character window back if the trailing characters also match. */
    piece: (id: string, twins: readonly string[]) => {
      for (let skip = 0; skip < id.length - 3; skip++) {
        const part = (one: string) => one.slice(-3 - skip, one.length - skip);
        if (!twins.some((other) => other !== id && part(other) === part(id))) return part(id);
      }
      return id.slice(0, 3);
    },

    /** Whether a name says something: not empty, not one made for the terminal, not a shell's. */
    given: (name: string): boolean => {
      const said = name.trim();
      return (
        said !== "" && !forYou.test(said) && !/^terminal \d+$/i.test(said) && !shellName.test(said)
      );
    },
  }),
});

export const termNames = resource({
  label: "terms.names",
  depends: { rules: termRules },
  factory: ({ rules }) => {
    const self = {
      words: rules.words,
      given: rules.given,
      supplied: ({ names, paseo }: TermNames) =>
        [...names, paseo].find((one): one is string => typeof one === "string" && rules.given(one)),
      /** The one name: the first given (a person's or a lead's, then Paseo's), else its generated name. */
      of: (term: TermNames): string => self.supplied(term) ?? rules.words(term.id),
      /** Disambiguate only generated twins in this list. Prefer the last three characters. */
      pieces: (list: readonly TermNames[]) => {
        const groups = new Map<string, string[]>();
        for (const term of list) {
          if (self.supplied(term)) continue;
          const name = rules.words(term.id);
          groups.set(name, [...(groups.get(name) ?? []), term.id]);
        }

        const pieces = new Map<string, string>();
        for (const ids of groups.values()) {
          if (ids.length < 2) continue;
          for (const id of ids) pieces.set(id, rules.piece(id, ids));
        }
        return pieces;
      },
      /** The name an owner record keeps when an owner is set: the one given, else Paseo's, else none. */
      kept: ({ names, paseo }: TermNames) =>
        names.find((one) => typeof one === "string" && one.trim() !== "") ?? paseo ?? "",
      /** What runs there, as the shell's title says it whole; "" when the title is a shell's name or none. */
      command: ({ title }: TermNames) => {
        const said = (title ?? "").trim();
        return shellName.test(said) ? "" : said;
      },
      /**
       * What the command line's own name said after "For you:": a preview only, since it cuts the command at 60
       * characters and drops its quotes (src/mission/term.ts); "" for none.
       */
      made: ({ names, paseo }: TermNames) =>
        ([...names, paseo].find((one) => typeof one === "string" && forYou.test(one)) ?? "")
          .replace(forYou, "")
          .trim(),
      /** Whose a terminal is, as its quiet line says it: its owner, who it was handed to, a lead waiting there. */
      about: (owner: { owner?: string; handedTo?: string } | undefined, waits: boolean) =>
        [
          owner?.owner ?? "",
          owner?.handedTo ? `handed to ${owner.handedTo}` : "",
          waits ? "waits for you" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      /** A long text cut in the middle, so its start and its end show: at most `most` characters. */
      cut: (text: string, most: number) => {
        if (text.length <= most) return text;
        const head = Math.ceil((most - 1) * 0.6);
        return `${text.slice(0, head)}…${text.slice(text.length - (most - 1 - head))}`;
      },
    };

    return self;
  },
});

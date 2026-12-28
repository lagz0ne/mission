import { useController, useData, useResource, useRun, useScope } from "@tinkered/react";
import {
  ArrowUp,
  Asterisk,
  Bot,
  Brain,
  Check,
  ChevronRight,
  ListEnd,
  Plus,
  Shield,
  ShieldEllipsis,
  ShieldOff,
  ShieldPlus,
  Sparkles,
  Square,
  Workflow,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { lazy, Suspense, useCallback, type ReactNode } from "react";

import { ShutDetails } from "@/components/shut-outside";
import { tap } from "@/components/tap";
import { Tip } from "@/components/tip";

import { BoxFiles } from "./box-files";
import { bridge } from "./bridge";
import { agents } from "./chat";
import { chatBoxes } from "./chat-box";
import type { Agent, Feature } from "./contract";
import { attach, pictures, pictureTypes, stop, unattach, type Picture } from "./feed";
import { homes } from "./homes";
import { hostViews } from "./hosts";
import { ModelPicker } from "./model-picker";
import { drafts, justSent, type Draft } from "./outbox";
import { Permission } from "./permission";
import { addFiles, messageFiles } from "./send-files";
import { post } from "./sending";
import { running } from "./state";
import { offer, offerCommands, offerFiles, stepOffer, unoffer } from "./suggest";
import {
  chatProfiles,
  profileChoice,
  nextProfiles,
  planProfile,
  chooseModel,
  loadModels,
  models,
  openPicker,
  pick,
  picks,
  pickView,
  unlisted,
  type Model,
  type Pick,
  type Selection,
} from "./tune";
import { ContextRing, Working, type Work } from "./working";

// The message box, as Paseo's own: one rounded box, the words on top; under them add, the agent's model (it opens the
// agent's settings), and send, which is stop while the agent works and the box is empty. / at the start and @ in a
// word list commands and files over the box, only while you type them.

// Composer pills: they load with the plugin runtime, when a plugin adds one.
const ComposerPills = lazy(() => import("./pills").then((m) => ({ default: m.ComposerPills })));

const noPictures: readonly Picture[] = [];
const noModels: readonly Model[] = [];
const noOptions: readonly { id: string; label: string }[] = [];
const noFeatures: readonly Feature[] = [];
const noPicks: Readonly<Record<string, Pick>> = {};
const noPending: readonly string[] = [];

/** The provider's mark beside its model, as in Paseo's chip. */
const marks: Readonly<Record<string, LucideIcon>> = { claude: Asterisk };

/** Each mode's shield, as Paseo draws them. */
const shields: Readonly<Record<string, LucideIcon>> = {
  plan: ShieldEllipsis,
  default: Shield,
  acceptEdits: ShieldPlus,
  bypassPermissions: ShieldOff,
};

/** A feature's mark, by its name. */
const signs: Readonly<Record<string, LucideIcon>> = { fast: Zap, ultracode: Workflow };

/** The round buttons at the box's right. */
const round =
  "grid size-8 shrink-0 place-items-center rounded-full transition-[color,background-color,scale] duration-150 ease-out";

/** Resolve the agent once for the turn, its controls and its context. A stale host keeps its last usage only. */
export function Composer({
  agent,
  byId,
  dock,
  phoneAction,
  to,
  focus,
}: {
  agent: string;
  byId?: boolean;
  dock?: (work: Work) => ReactNode;
  phoneAction?: ReactNode;
  /** who gets the words, in the box's hint (ChatBody) */
  to?: string;
  /** the box takes the keys as it shows (ChatBody) */
  focus?: boolean;
}) {
  const local = useData(agents, (list) => list.find((one) => one.id === agent));
  // a far lead or doer: its live row, as the server watches its host
  const farLead = useData(bridge.live.farLeads.of({ id: agent }));
  const farDoer = useData(bridge.live.farDoers.of({ id: agent }));
  const far = farLead ?? farDoer;
  const server = useData(homes, (list) => (Object.hasOwn(list, agent) ? list[agent] : undefined));
  const remote = useData(hostViews, (views) =>
    server ? views[server]?.agents.find((one) => one.id === agent) : undefined,
  );
  const out = useData(hostViews, (views) => server && views[server]?.out);

  const resolve = () => {
    if (!server) return { row: local, stale: false };
    if (far?.server === server) return { row: far.agent, stale: far.stale };
    return { row: remote, stale: out };
  };
  const { row, stale } = resolve();
  const turn = () => (!stale && row?.status === "running" ? (row.turnSince ?? "") : null);
  const since = turn();
  return (
    <>
      {dock ? dock({ agent, since }) : <Working agent={agent} since={since} />}
      <MessageBox
        agent={agent}
        byId={byId}
        phoneAction={phoneAction}
        since={since}
        row={row}
        server={server}
        to={to}
        focus={focus}
      />
    </>
  );
}

type Box = {
  agent: string;
  byId?: boolean;
  phoneAction?: ReactNode;
  to?: string;
  focus?: boolean;
  since: string | null;
  row?: Agent;
  server?: string;
};

/**
 * The message box. Enter sends, Shift+Enter breaks the line, Ctrl+Enter sends after the running turn, a pasted file,
 * or one dropped on the chat, goes on the message. A message that starts with a plugin's slash command goes to that plugin, as in Paseo.
 */
function MessageBox({ agent, byId, since, row, server, phoneAction, to, focus }: Box) {
  // a box for each server's agent of this id
  const restore = useResource(chatBoxes);
  const lost = useData(drafts, (all) => !!all.get(agent)?.().dropped);
  // the scope, not useRun: a run's state would draw the whole box again on each send
  const scope = useScope();
  const store = useController(drafts);
  const photos = useController(pictures);
  const read = () => store.get().get(agent)?.();
  const save = (one: Draft) => {
    const all = new Map(store.get());
    if (one.text || one.reading) all.set(agent, () => one);
    else all.delete(agent);
    store.set(all);
  };

  const edit = (text: string) => save({ ...read(), text });
  // The box is empty and free at once: the message stands in the chat (outgoing.tsx) and goes in its turn
  // (sending.ts), the next one can be written now. A picture still being read holds the send, so the two stay one; a
  // file still going up does not (its message waits in the chat), but one that can never go does: it says why.
  const filed = useData(messageFiles.where({ agent }));
  const next = useData(nextProfiles, (list) => list[agent]);
  const view = useResource(pickView);
  const picked = useData(picks, (all) => all[agent]);
  const reason = view.blocked(next, row, picked);
  const stuck =
    !!reason || filed.some((one) => !one.message && one.stand === "failed" && !one.again);
  const submit = (original: string, queue: boolean) => {
    const text = original.trim();
    const now = read();
    if (!text || now?.reading || stuck) return false;

    const images = [...(photos.get()[agent] ?? [])];
    save({ ...now, text: "" });
    if (images.length) photos.update((all) => ({ ...all, [agent]: [] }));
    void Promise.resolve(scope.run(post, { input: { agent, text, images, queue } })).catch(
      () => undefined,
    );
    return true;
  };

  // Count before starting each read, so a paste and Enter in the same tick cannot separate a message from its images.
  const reading = (by: number) => {
    const now = read() ?? { text: "" };
    // never under none: the box a picture was read for can be put away meanwhile (chat-box.ts)
    save({ ...now, reading: Math.max(0, (now.reading ?? 0) + by) });
  };
  const put = (files: File[], folders: string[] = []) =>
    void Promise.resolve(scope.run(addFiles, { input: { agent, files, folders } })).catch(
      () => undefined,
    );
  // what an agent sees as a picture goes inside the message; any other file goes up (send-files.ts)
  const prepare = (files: File[], folders?: string[]) => {
    const now = read();
    if (now?.dropped) save({ ...now, dropped: false });
    put(
      files.filter((one) => !pictureTypes.has(one.type)),
      folders,
    );
    const seen = files.filter((one) => pictureTypes.has(one.type));
    if (!seen.length) return;

    reading(1);
    void Promise.resolve(scope.run(attach, { input: { agent, files: seen } }))
      // a picture that does not read goes up as it is, and says why if that fails too
      .then(({ failed }) => put(failed))
      .catch(() => undefined)
      .finally(() => reading(-1));
  };
  /** What a paste or a drop carries, read at once: the browser empties it after the event. */
  const given = (carried: DataTransfer) => {
    const folders = [...carried.items].flatMap((item) => {
      const one = item.kind === "file" ? item.webkitGetAsEntry() : null;
      return one?.isDirectory ? [one.name] : [];
    });
    const files = [...carried.files].filter((one) => one.type || !folders.includes(one.name));
    if (!files.length && !folders.length) return false;

    prepare(files, folders);
    return true;
  };

  /**
   * Files dragged from the desktop drop anywhere on the chat (the form's parent, as `shown` reads it). One let go
   * beside a chat does nothing: a browser would leave the page to show it.
   */
  const dropped = (form: HTMLFormElement | null) => {
    const chat = form?.parentElement;
    if (!form || !chat) return;
    // A host link can set the route before its page opens. Only a row resolves a bare id.
    restore(agent, byId && !row ? null : (server ?? ""), byId);

    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      const inside = event.target instanceof Node && chat.contains(event.target);
      form.toggleAttribute("data-dropping", inside);
      if (inside) event.dataTransfer.dropEffect = "copy";
    };
    const left = (event: DragEvent) => {
      // out of the window: over no element
      if (!event.relatedTarget) form.removeAttribute("data-dropping");
    };
    const drop = (event: DragEvent) => {
      form.removeAttribute("data-dropping");
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      if (event.target instanceof Node && chat.contains(event.target)) given(event.dataTransfer);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", left);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", left);
      window.removeEventListener("drop", drop);
    };
  };

  const hide = useRun(unoffer);
  // what was sent shows: the hints close, the chat goes down to the newest (the human, 12-13: "on enter, reveal the
  // latest"), at once, not in a long smooth run up a long chat; the box keeps the keys, so a phone's keyboard stays up
  const shown = (form: HTMLFormElement) => {
    hide.run();
    const scroller = form.parentElement?.querySelector("[data-scroller]");
    if (scroller && scroller.scrollTop < -1) scroller.scrollTop = 0;
    const field = form.elements.namedItem("text");
    if (field instanceof HTMLTextAreaElement && document.activeElement !== field) field.focus();
  };
  const move = useRun(stepOffer);
  const pills = useData(running, (all) =>
    Object.values(all).some((one) =>
      one.items.some((item) => item.slot === "pill" && item.agentId === agent),
    ),
  );

  return (
    <form
      data-composer
      ref={dropped}
      // it gives way when the chat has no more room to give: the files and the words shrink and scroll, never the rest
      className="group/drop flex min-h-0 flex-col px-6 pt-1 pb-3 max-sm:px-2 max-sm:pb-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const value = new FormData(form).get("text");
        const submitter =
          event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
        const queue = submitter?.getAttribute("name") === "queue";
        if (typeof value !== "string" || !submit(value, queue)) return;

        // Consume the submitted value before a second click can read the same draft.
        const field = form.elements.namedItem("text");
        if (field instanceof HTMLTextAreaElement) field.value = "";
        shown(form);
      }}
    >
      <div
        data-composer-column
        className="mx-auto flex min-h-0 w-full max-w-[30rem] flex-col gap-1.5 *:shrink-0 md:max-w-3xl"
      >
        <NextPermission next={next} reason={reason} />
        {lost && (
          <p role="status" className="text-xs text-muted-foreground">
            Attachments were lost on reload. Add them again.
          </p>
        )}
        {/* many files scroll in a box of their own, and give way before the words do, down to one row */}
        <div
          data-box-carries
          className="grid max-h-40 min-h-12.5 shrink-2! grid-cols-1 gap-1.5 overflow-y-auto overscroll-y-contain pt-1.5 empty:hidden"
        >
          <Pictures agent={agent} />
          <BoxFiles agent={agent} />
        </div>
        <div
          // never under one line of words and the buttons
          className="group/box relative flex min-h-20 shrink! flex-col rounded-3xl border bg-card px-4 max-sm:min-h-19.5 pt-3 pb-1.5 focus-within:border-ring/50 max-sm:px-3 max-sm:pt-2.5"
          onKeyDownCapture={(event) => {
            // the list over the box takes the keys that move in it and choose from it
            const chosen = event.currentTarget.querySelector("[data-hint][aria-selected=true]");
            if (event.shiftKey || event.nativeEvent.isComposing) return;
            // A failed @ search can show an error without a selectable hint.
            if (event.key === "Escape" && event.currentTarget.querySelector("[role=listbox]")) {
              event.preventDefault();
              event.stopPropagation();
              hide.run();
              return;
            }
            if (!(chosen instanceof HTMLButtonElement)) return;

            const act = new Map<string, () => void>([
              ["Enter", () => chosen.click()],
              ["Tab", () => chosen.click()],
              ["ArrowDown", () => move.run({ input: 1 })],
              ["ArrowUp", () => move.run({ input: -1 })],
            ]).get(event.key);
            if (!act) return;

            event.preventDefault();
            event.stopPropagation();
            act();
          }}
        >
          <p
            aria-hidden
            className="pointer-events-none absolute inset-0 z-10 hidden place-items-center rounded-3xl border-2 border-dashed border-primary bg-card text-sm group-data-dropping/drop:grid"
          >
            Drop to add
          </p>
          <Offered agent={agent} server={server} edit={edit} />
          <Field
            agent={agent}
            cwd={row?.cwd ?? ""}
            server={server}
            to={to}
            focus={focus}
            edit={edit}
            given={given}
          />
          <div data-box-acts className="flex shrink-0 items-center gap-1 pt-1">
            <AddFile prepare={prepare} />
            {row ? <ChatSettings key={agent} current={row} server={server} /> : null}
            {pills ? (
              <Suspense fallback={null}>
                <ComposerPills agent={agent} />
              </Suspense>
            ) : null}
            <span className="flex-1" />
            {phoneAction}
            {row ? <ContextRing row={row} server={server} /> : null}
            <Act agent={agent} busy={since !== null} stuck={stuck} />
          </div>
        </div>
      </div>
    </form>
  );
}

function NextPermission({ next, reason }: { next?: Selection; reason?: string }) {
  if (!next) return null;
  const mode = next.modes?.find((one) => one.id === next.mode);
  const detail = reason ?? (mode && `permission: ${mode.label}`);
  if (!detail) return null;

  const name =
    next.provider === "codex" ? "Codex" : next.provider === "claude" ? "Claude" : next.provider;
  return (
    <p role="status" className="px-3 text-xs text-muted-foreground wrap-anywhere">
      Next message · {name} · {detail}
    </p>
  );
}

/**
 * The words of the message: the one part that draws again as a key is typed. Enter sends, Shift+Enter breaks the line,
 * Ctrl+Enter sends after the running turn; on a phone Enter breaks the line and the send button sends. / at the start
 * and @ in a word list commands and files over the box. A pasted file goes on the message.
 */
function Field({
  agent,
  cwd,
  server,
  to,
  focus,
  edit,
  given,
}: {
  agent: string;
  cwd: string;
  server?: string;
  to?: string;
  focus?: boolean;
  edit: (text: string) => void;
  /** takes the files of a paste; false: it has none */
  given: (carried: DataTransfer) => boolean;
}) {
  const text = useData(drafts, (all) => all.get(agent)?.().text ?? "");
  const commands = useRun(offerCommands);
  const files = useRun(offerFiles);
  const hide = useRun(unoffer);
  const listed = useData(offer, (one) => one?.agent === agent);
  // a chat put in the main place: its box takes the keys once it shows (it can mount hidden while the chat loads)
  const takeKeys = useCallback(
    (node: HTMLTextAreaElement | null) => {
      if (!node || !focus) return;
      const shows = new IntersectionObserver((seen) => {
        if (!seen.some((one) => one.isIntersecting)) return;
        shows.disconnect();
        // An answer may already have the keys by the time the chat first shows.
        const active = document.activeElement;
        if (
          active?.closest("input, textarea, select, [contenteditable=true]") &&
          !active.closest("[inert]")
        ) {
          return;
        }
        node.focus();
      });
      shows.observe(node);
      return () => shows.disconnect();
    },
    [focus],
  );

  return (
    <textarea
      key={agent}
      ref={takeKeys}
      value={text}
      name="text"
      rows={1}
      aria-label="Message"
      placeholder={to ? `Message ${to}, @files, /commands` : "Message, @files, /commands"}
      className="field-sizing-content block max-h-48 min-h-6 w-full resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-muted-foreground max-sm:text-base"
      onInput={(event) => {
        const field = event.currentTarget;
        edit(field.value);

        const before = field.value.slice(0, field.selectionStart);
        const slash = /^\/(\S*)$/.exec(before);
        const file = /(?:^|\s)@(\S*)$/.exec(before);
        if (slash) {
          commands.run({ input: { agent, query: slash[1] ?? "", to: before.length } });
        } else if (file) {
          files.run({ input: { agent, cwd, server, query: file[1] ?? "", to: before.length } });
        } else if (listed) {
          hide.run();
        }
      }}
      onKeyDown={(event) => {
        const form = event.currentTarget.form;
        // on a phone, Enter is a new line and the send button sends (as Slack's, WhatsApp's), the human 12-13
        const plain = [
          event.shiftKey,
          event.nativeEvent.isComposing,
          matchMedia("(pointer: coarse)").matches,
        ].includes(true);
        if (event.key !== "Enter" || plain || !form) return;
        event.preventDefault();

        if (event.repeat) return;
        // Ctrl+Enter (⌘+Enter): after the running turn, as in Paseo
        const later = form.elements.namedItem(event.ctrlKey || event.metaKey ? "queue" : "");
        form.requestSubmit(later instanceof HTMLButtonElement ? later : null);
      }}
      onPaste={(event) => {
        if (given(event.clipboardData)) event.preventDefault();
      }}
    />
  );
}

/** The commands or files for the word being typed, over the box; a tap puts one in place of the word. */
function Offered({
  agent,
  server,
  edit,
}: {
  agent: string;
  server?: string;
  edit: (text: string) => void;
}) {
  const shown = useData(offer, (one) =>
    one?.agent === agent && (!one.want || one.server === server) ? one : null,
  );
  const hide = useRun(unoffer);
  if (!shown || (!shown.hints.length && !shown.error)) return null;

  return (
    <div
      role="listbox"
      aria-label="Suggestions"
      className="absolute inset-x-0 bottom-full z-20 mb-2 flex max-h-72 flex-col overflow-y-auto rounded-2xl border bg-popover p-1 shadow-md"
    >
      {shown.hints.map((hint, at) => (
        <button
          key={hint.key}
          type="button"
          data-hint
          role="option"
          aria-selected={at === shown.at}
          className="flex flex-col items-start rounded-xl px-3 py-1.5 text-left text-sm hover:bg-muted aria-selected:bg-muted"
          // the box keeps the focus, so the keyboard stays up on a phone
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            const field = event.currentTarget.form?.elements.namedItem("text");
            if (!(field instanceof HTMLTextAreaElement)) return;

            field.setRangeText(hint.insert, shown.from, shown.to, "end");
            edit(field.value);
            field.focus();
            hide.run();
          }}
        >
          <span className="max-w-full truncate font-mono text-[13px]">{hint.text}</span>
          {hint.about ? (
            <span className="line-clamp-1 text-xs text-muted-foreground">{hint.about}</span>
          ) : null}
        </button>
      ))}
      {shown.error ? <p className="px-3 py-1 text-xs text-destructive">{shown.error}</p> : null}
    </div>
  );
}

/**
 * While the agent works: a spinner, then stop while the box is empty, send (and send after the turn) once it is not.
 * stuck: a file in the box that can never go holds the send, but never the stop.
 */
function Act({ agent, busy, stuck }: { agent: string; busy: boolean; stuck: boolean }) {
  // a picture still being read holds the send: the message and its pictures go as one
  const locked = useData(drafts, (all) => !!all.get(agent)?.().reading);
  const off = useData(drafts, (all) => stuck || !!all.get(agent)?.().reading);

  const recent = useData(justSent, (all) => Object.hasOwn(all, agent));
  const held = locked || recent;
  const halt = useRun(stop);
  const press = useResource(tap);
  return (
    <>
      {halt.data?.kind === "failed" ? (
        <p className="text-xs text-destructive">Not stopped: {halt.data.error}</p>
      ) : null}
      {busy ? (
        <>
          <Tip label="Send after this turn" side="top">
            <button
              ref={press}
              type="submit"
              name="queue"
              disabled={off}
              aria-label="Send after this turn"
              // the box keeps the focus, so a phone's keyboard stays up
              onMouseDown={(event) => event.preventDefault()}
              className={`${round} text-muted-foreground hover:bg-muted hover:text-foreground group-has-[textarea:placeholder-shown]/box:hidden`}
            >
              <ListEnd className="size-4" />
            </button>
          </Tip>
          {!held ? (
            <Tip label="Stop" side="top">
              <button
                type="button"
                aria-label="Stop"
                className={`${round} bg-destructive text-white group-has-[textarea:not(:placeholder-shown)]/box:hidden`}
                onClick={() => halt.run({ input: { agent } })}
              >
                <Square className="size-3.5 fill-current" />
              </button>
            </Tip>
          ) : null}
        </>
      ) : null}
      <Tip label="Send" side="top">
        <button
          ref={press}
          type="submit"
          aria-label="Send"
          disabled={off}
          // the box keeps the focus, so a phone's keyboard stays up for the next message
          onMouseDown={(event) => event.preventDefault()}
          className={`${round} bg-primary text-primary-foreground disabled:opacity-50 ${busy && !held ? "group-has-[textarea:placeholder-shown]/box:hidden" : ""}`}
        >
          <ArrowUp className="size-4" />
        </button>
      </Tip>
    </>
  );
}

/** The images on the next message, each with its own way off. */
function Pictures({ agent }: { agent: string }) {
  const shown = useData(pictures, (all) => all[agent] ?? noPictures);
  const drop = useRun(unattach);
  return shown.length ? (
    <div className="flex flex-wrap gap-2 px-2">
      {shown.map((one, at) => (
        <div key={at} data-picture className="relative">
          <img
            src={`data:${one.mimeType};base64,${one.data}`}
            alt={one.fileName ?? ""}
            className="size-14 rounded-md border object-cover"
          />
          {one.fileName ? (
            <span aria-hidden className="block w-14 truncate text-xs" title={one.fileName}>
              {one.fileName}
            </span>
          ) : null}
          <button
            type="button"
            aria-label="Remove the image"
            className="absolute -top-1.5 -right-1.5 rounded-full border bg-background p-0.5 text-muted-foreground hover:text-foreground"
            onClick={() => drop.run({ input: { agent, at } })}
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  ) : null;
}

/** Any file: + opens the picker; what is picked goes on the next message. */
function AddFile({ prepare }: { prepare: (files: File[]) => void }) {
  return (
    <>
      <input
        type="file"
        name="files"
        multiple
        hidden
        onChange={(event) => {
          prepare([...(event.currentTarget.files ?? [])]);
          event.currentTarget.value = "";
        }}
      />
      <Tip label="Add a file" side="top">
        <button
          type="button"
          aria-label="Add a file"
          className={`${round} -ml-1.5 text-foreground hover:bg-muted`}
          onClick={(event) => {
            const field = event.currentTarget.form?.elements.namedItem("files");
            if (field instanceof HTMLInputElement) field.click();
          }}
        >
          <Plus className="size-5" />
        </button>
      </Tip>
    </>
  );
}

/**
 * The agent's model and how hard it thinks, as a chip; it opens the agent's settings: a sheet from the bottom on a
 * phone, a panel over the chip on a wide screen. Model, thinking, the provider's features, then the mode.
 */
function ChatSettings({ current, server }: { current: Agent; server?: string }) {
  const agent = current.id;
  const next = useData(nextProfiles, (list) =>
    Object.hasOwn(list, agent) ? list[agent] : undefined,
  );
  const load = useRun(loadModels);
  // a pick shows at once, before the daemon takes it (b-model-touch); quiet until it does
  const mine = useData(picks, (all) => all[agent] ?? noPicks);
  const view = useResource(pickView);

  const live = view.of(current, mine);
  const row = next
    ? {
        ...current,
        provider: next.provider,
        model: next.model ?? null,
        thinking: next.thinking,
        mode: next.mode,
        modes: next.modes,
      }
    : live.row;
  const pending = next ? noPending : live.pending;
  const catalog = server ? JSON.stringify([server, row.provider]) : row.provider;

  return (
    // a tap or click outside shuts it at every width, and presses nothing under it; the model picker over it is its own
    <ShutDetails
      under='[role="dialog"][aria-label="Model"]'
      data-controls
      className="min-w-0 sm:relative"
      onToggle={(event) => {
        if (event.currentTarget.open) {
          load.run({ input: { provider: row.provider, cwd: row.cwd, server, again: true } });
        }
      }}
      onKeyDown={(event) => {
        // Escape in the model picker shuts the picker only: it is over the page, not in the settings
        const inside = event.target instanceof Node && event.currentTarget.contains(event.target);
        if (event.key === "Escape" && inside) event.currentTarget.open = false;
      }}
    >
      <summary
        aria-label="Agent settings"
        data-pending={pending.length > 0 || undefined}
        className="flex h-8 min-w-0 cursor-pointer list-none items-center gap-1.5 rounded-full px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground data-pending:animate-pulse motion-reduce:data-pending:animate-none [&::-webkit-details-marker]:hidden"
      >
        {next ? <span>Next</span> : null}
        <Chip row={row} catalog={catalog} />
      </summary>
      <div
        aria-hidden
        className="fixed inset-0 z-40 bg-black/50 transition-opacity duration-300 ease-out starting:opacity-0 sm:hidden"
        onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}
      />
      <div
        role="dialog"
        aria-label="Agent settings"
        className="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col overflow-y-auto overscroll-contain rounded-t-xl border-t bg-popover pb-[max(1rem,env(safe-area-inset-bottom))] transition-[translate,scale,opacity] duration-300 ease-drawer starting:translate-y-full motion-reduce:starting:translate-y-0 motion-reduce:starting:opacity-0 sm:absolute sm:inset-x-auto sm:bottom-full sm:left-0 sm:mb-2 sm:max-h-[70vh] sm:w-96 sm:origin-bottom-left sm:rounded-lg sm:border sm:pb-3 sm:shadow-lg sm:duration-150 sm:ease-out sm:starting:translate-y-0 sm:starting:scale-[0.96] sm:starting:opacity-0"
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/40 sm:hidden" />
        <div className="flex items-center justify-between px-4 py-1.5">
          <h2 className="text-sm font-medium">Agent settings</h2>
          <button
            type="button"
            aria-label="Close"
            className={`${round} text-muted-foreground hover:bg-muted hover:text-foreground`}
            onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="flex flex-col gap-2 px-3">
          <ProfileRow current={live.row} row={row} server={server} planned={next} />
          <ModelRow
            row={row}
            catalog={catalog}
            server={server}
            planned={next}
            pending={pending.includes("model")}
          />
          {next ? (
            <Modes row={row} planned={next} />
          ) : (
            <>
              <Thinking row={row} catalog={catalog} pending={pending} />
              <Toggles row={row} pending={pending} />
              <Modes row={row} pending={pending} />
            </>
          )}
          <Unlisted provider={catalog} />
        </div>
      </div>
    </ShutDetails>
  );
}

function ProfileRow({
  current,
  row,
  server,
  planned,
}: {
  current: Agent;
  row: Agent;
  server?: string;
  planned?: Selection;
}) {
  const agent = current.id;
  const plan = useRun(planProfile);
  const profiles = useRun(chatProfiles);
  const view = useResource(pickView);
  const list = profiles.data?.kind === "read" ? profiles.data : null;
  const load = useRun(loadModels);

  return (
    <>
      <button
        type="button"
        aria-label="Profile"
        aria-expanded={profiles.data?.kind === "read"}
        className="flex h-9 w-full items-center gap-2 rounded-md border bg-card px-3 text-left text-sm"
        onClick={() =>
          profiles.data?.kind === "read"
            ? profiles.reset()
            : profiles.run({
                input: { agent, from: current.provider },
              })
        }
      >
        <span className="flex-1">Profile</span>
        <span className="truncate text-muted-foreground">{row.provider}</span>
        <ChevronRight className="size-4" />
      </button>
      {list ? (
        <div className="rounded-md border bg-card p-1">
          {list.profiles.map((provider) => (
            <ProfileOption
              key={JSON.stringify([current.provider, current.mode, provider])}
              provider={provider}
              current={current}
              bases={list.bases}
              chosen={provider === row.provider}
              onPick={(choice) => {
                if (provider !== row.provider || view.blocked(planned, current)) {
                  plan.run({
                    input: { agent, choice: provider === current.provider ? undefined : choice },
                  });
                  load.run({ input: { provider, cwd: current.cwd, server, again: true } });
                }
                profiles.reset();
              }}
            />
          ))}
        </div>
      ) : null}
      <Failed answer={profiles.data} />
      {planned ? (
        <p className="px-1 text-xs text-muted-foreground">
          Switches with your next message after the current turn.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => plan.run({ input: { agent } })}
          >
            Cancel switch
          </button>
        </p>
      ) : null}
    </>
  );
}

function ProfileOption({
  current,
  provider,
  bases,
  chosen,
  onPick,
}: {
  current: Agent;
  provider: string;
  bases: Record<string, string>;
  chosen: boolean;
  onPick: (choice: Selection) => void;
}) {
  const read = useRun(profileChoice);
  const waiting = read.isIdle || read.isPending;
  const why = waiting ? "Checking…" : "No safe permission available.";
  return (
    <button
      type="button"
      ref={(node) => {
        if (node && read.isIdle) {
          read.run({
            input: {
              agent: current.id,
              from: current.provider,
              mode: current.mode,
              cwd: current.cwd,
              provider,
              bases,
            },
          });
        }
      }}
      aria-busy={waiting}
      disabled={!read.data}
      aria-label={provider}
      aria-description={read.data ? undefined : why}
      aria-pressed={chosen}
      className="flex min-h-8 w-full items-center gap-2 rounded-md px-3 text-sm hover:bg-muted disabled:text-muted-foreground"
      onClick={() => {
        if (read.data) onPick(read.data);
      }}
    >
      {provider}
      {!read.data ? <span className="text-xs">{why}</span> : null}
      {chosen ? <Check className="size-4" /> : null}
    </button>
  );
}

/** The model by its name, then how hard it thinks, as Paseo's chip: "✳ Opus 5.5 High". */
function Chip({ row, catalog }: { row: Agent; catalog: string }) {
  const name = useData(
    models,
    (all) =>
      (all[catalog] ?? noModels).find((one) => one.id === row.model)?.label ??
      row.model ??
      row.provider,
  );
  const thinking = useData(
    models,
    (all) =>
      (all[catalog] ?? noModels)
        .find((one) => one.id === row.model)
        ?.thinkingOptions?.find((one) => one.id === row.thinking)?.label ?? "",
  );
  const Mark = marks[row.provider] ?? Bot;
  return (
    <>
      <Mark className="size-4 shrink-0" />
      <span className="truncate text-foreground/85" title={row.provider}>
        {name}
        {name !== row.provider && !["claude", "codex"].includes(row.provider) ? (
          <span className="text-muted-foreground"> · {row.provider}</span>
        ) : null}
      </span>
      {thinking ? <span className="shrink-0"> {thinking}</span> : null}
    </>
  );
}

/** The model: its name in a row that opens the model picker, as Paseo's. */
function ModelRow({
  row,
  catalog,
  server,
  planned,
  pending,
}: {
  row: Agent;
  catalog: string;
  server?: string;
  planned?: Selection;
  /** the model picked is on its way to the daemon */
  pending: boolean;
}) {
  const label = useData(
    models,
    (each) => (each[catalog] ?? noModels).find((one) => one.id === row.model)?.label,
  );
  const listed = useData(models, (each) => (each[catalog] ?? noModels).length > 0);
  const open = useRun(openPicker);
  const choose = useRun(chooseModel);
  const plan = useRun(planProfile);

  return listed ? (
    <>
      <button
        type="button"
        aria-label="Model"
        className="flex h-9 w-full items-center gap-2 rounded-md border bg-card px-3 text-left text-sm"
        onClick={() =>
          open.run({ input: { for: row.id, provider: row.provider, cwd: row.cwd, server } })
        }
      >
        <span className="flex-1">Model</span>
        <span
          data-pending={pending || undefined}
          className="max-w-[55%] truncate text-muted-foreground data-pending:animate-pulse motion-reduce:data-pending:animate-none"
        >
          {label ?? row.model ?? "Default"}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {/* the picker shuts on a pick: a refusal says why here, where the human is */}
      <Failed answer={choose.data} />
      <ModelPicker
        id={row.id}
        permission={<Modes row={row} planned={planned} compact />}
        model={row.model}
        thinking={row.thinking}
        onChoose={(model, thinking) =>
          planned
            ? plan.run({
                input: { agent: row.id, choice: { ...planned, model, thinking } },
              })
            : choose.run({ input: { agent: row.id, provider: row.provider, model, thinking } })
        }
      />
    </>
  ) : null;
}

/** One choice in a list: its name, and a check when it is the one now. */
function Choice({
  label,
  chosen,
  pending = false,
  onChoose,
  Icon,
}: {
  label: string;
  chosen: boolean;
  /** chosen, and on its way to the daemon */
  pending?: boolean;
  onChoose: () => void;
  Icon?: LucideIcon;
}) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      data-pending={pending || undefined}
      className="flex min-h-8 w-full items-center gap-3 rounded-md px-3 text-left text-sm hover:bg-muted data-pending:animate-pulse motion-reduce:data-pending:animate-none"
      onClick={onChoose}
    >
      {Icon ? <Icon className="size-4 shrink-0 text-muted-foreground" /> : null}
      <span className="flex-1">{label}</span>
      {chosen ? <Check className="size-4 shrink-0" /> : null}
    </button>
  );
}

/** How hard the model thinks: its options as stops on one track, the least at the left. */
function Thinking({
  row,
  catalog,
  pending = noPending,
}: {
  row: Agent;
  catalog: string;
  pending?: readonly string[];
}) {
  const options = useData(
    models,
    (each) =>
      (each[catalog] ?? noModels).find((one) => one.id === row.model)?.thinkingOptions ?? noOptions,
  );
  const set = useRun(pick);
  const at = options.findIndex((one) => one.id === row.thinking);
  return options.length ? (
    <div data-thinking className="rounded-md border bg-card px-3 py-2">
      <div className="flex items-center gap-3 text-sm">
        <Brain className="size-4 text-muted-foreground" />
        <span className="flex-1">Thinking</span>
        <span
          data-pending={pending.includes("thinking") || undefined}
          className="text-muted-foreground data-pending:animate-pulse motion-reduce:data-pending:animate-none"
        >
          {options[at]?.label}
        </span>
      </div>
      <div role="radiogroup" aria-label="Thinking" className="mt-2 flex h-7 rounded-full bg-muted">
        {options.map((one, index) => (
          <Stop
            key={one.id}
            label={one.label}
            index={index}
            at={at}
            onChoose={() =>
              set.run({
                input: {
                  agent: row.id,
                  provider: row.provider,
                  sets: [{ control: "thinking", value: one.id }],
                },
              })
            }
          />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-xs text-muted-foreground">
        <span>{options[0]?.label}</span>
        <span>{options.at(-1)?.label}</span>
      </div>
      <Failed answer={set.data} />
    </div>
  ) : null;
}

/** One stop on the thinking track: filled up to the one chosen, which holds the knob. */
function Stop({
  label,
  index,
  at,
  onChoose,
}: {
  label: string;
  index: number;
  at: number;
  onChoose: () => void;
}) {
  const fill = index <= at ? "bg-primary" : "";
  const ends = `${index === 0 ? "rounded-l-full" : ""} ${index === at ? "rounded-r-full" : ""}`;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={index === at}
      aria-label={label}
      className={`flex flex-1 items-center justify-center ${fill} ${ends}`}
      onClick={onChoose}
    >
      <span
        className={
          index === at
            ? "size-6 rounded-full bg-background shadow"
            : "size-1.5 rounded-full bg-foreground/40"
        }
      />
    </button>
  );
}

/** The provider's features the agent runs with: a toggle as a switch, a choice as a select. */
function Toggles({ row, pending = noPending }: { row: Agent; pending?: readonly string[] }) {
  const shown = row.features ?? noFeatures;
  return shown.length ? (
    <div className="divide-y rounded-md border bg-card">
      {shown.map((one) => (
        <Toggle key={one.id} row={row} one={one} pending={pending.includes(`feature:${one.id}`)} />
      ))}
    </div>
  ) : null;
}

function Toggle({ row, one, pending }: { row: Agent; one: Feature; pending: boolean }) {
  const set = useRun(pick);
  const input = { agent: row.id, provider: row.provider };
  const Sign = signs[one.label.toLowerCase()] ?? Sparkles;
  return (
    <>
      <label
        data-settings-row
        data-pending={pending || undefined}
        className="flex min-h-9 items-center gap-2 px-3 text-sm data-pending:animate-pulse motion-reduce:data-pending:animate-none"
      >
        <Sign className="size-4 shrink-0 text-muted-foreground" />
        <span className="flex-1 truncate">{one.label}</span>
        {one.type === "toggle" ? (
          <span className="relative inline-flex h-3.5 w-6 shrink-0">
            <input
              type="checkbox"
              role="switch"
              checked={one.value}
              onChange={(event) =>
                set.run({
                  input: {
                    ...input,
                    sets: [{ control: "feature", id: one.id, value: event.currentTarget.checked }],
                  },
                })
              }
              className="peer absolute inset-0 cursor-pointer appearance-none rounded-full bg-muted transition-colors checked:bg-primary"
            />
            <span className="pointer-events-none absolute top-px left-px size-3 rounded-full bg-foreground shadow transition-transform peer-checked:translate-x-2.5 peer-checked:bg-background" />
          </span>
        ) : (
          <select
            value={one.value ?? ""}
            onChange={(event) =>
              set.run({
                input: {
                  ...input,
                  sets: [{ control: "feature", id: one.id, value: event.currentTarget.value }],
                },
              })
            }
            className="min-w-0 max-w-[55%] truncate"
          >
            {one.options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        )}
      </label>
      <Failed answer={set.data} />
    </>
  );
}

/** The provider's modes, each with its shield; the one now has a check. */
function Modes({
  compact,
  row,
  pending = noPending,
  planned,
}: {
  row: Agent;
  pending?: readonly string[];
  compact?: boolean;
  planned?: Selection;
}) {
  const plan = useRun(planProfile);
  const set = useRun(pick);
  const list = row.modes ?? noOptions;

  const choose = (mode: string) =>
    planned
      ? plan.run({ input: { agent: row.id, choice: { ...planned, mode } } })
      : set.run({
          input: {
            agent: row.id,
            provider: row.provider,
            sets: [{ control: "mode", value: mode }],
          },
        });

  if (compact) {
    return (
      <>
        <Permission
          value={row.provider === "pi" && !list.length ? null : (row.mode ?? "")}
          modes={list}
          onPick={choose}
        />
        <Failed answer={set.data} />
      </>
    );
  }
  return list.length ? (
    <section className="flex flex-col gap-2">
      <h3 className="px-1 text-sm text-muted-foreground">Permission</h3>
      <div className="flex flex-col rounded-md border bg-card p-1">
        {list.map((one) => (
          <Choice
            key={one.id}
            label={one.label}
            Icon={shields[one.id] ?? Shield}
            chosen={one.id === row.mode}
            pending={one.id === row.mode && pending.includes("mode")}
            onChoose={() => choose(one.id)}
          />
        ))}
      </div>
      <Failed answer={set.data} />
    </section>
  ) : null;
}

/** Why a control was not changed, when it was not. */
function Failed({ answer }: { answer: { kind: string; error?: string } | undefined }) {
  return answer?.kind === "failed" ? (
    <p className="px-1 text-xs text-destructive">Not changed: {answer.error}</p>
  ) : null;
}

/** Why the provider listed no models, when it did not. */
function Unlisted({ provider }: { provider: string }) {
  const why = useData(unlisted, (all) => all[provider]);
  return why ? <p className="px-1 text-xs text-destructive">Models: {why}</p> : null;
}

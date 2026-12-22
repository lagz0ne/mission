// The tab: the board of the project of this workspace, and the road of the mission you pick. Both are the text the
// commands print, in a font with letters of one width, as in a terminal.
import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc, useTabState, useWorkspace } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { z } from "zod";
import { missionView, type MissionView } from "../shared/contracts.ts";
import { keepOrder } from "./order.ts";
import { usePanelInspect } from "./inspect.ts";

/** What the tab keeps when the app loads again. project null: the project of the folder; "": all projects. */
const pickSchema = z.object({ project: z.string().nullable(), mission: z.string().nullable() });
const NO_PICK: z.infer<typeof pickSchema> = { project: null, mission: null };
const EVERY_MS = 10_000;
/** this many missions show before "more" */
export const FIRST = 8;

export function MissionPanel({ theme, layout, workspaceId, revision, tab }: PluginWorkspacePanelProps) {
  const call = useRpc(missionView), ask = useRef(call);
  ask.current = call;
  const cwd = useWorkspace(workspaceId, (w) => w.directory);
  const [pick, setPick] = useTabState(tab, pickSchema, NO_PICK);
  const { project, mission } = pick;
  const [data, setData] = useState<MissionView | null>(null);
  const [fault, setFault] = useState<string | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // turn: the number of the newest question; running: calls with no answer yet; shown, order: what the reader has
  // on the screen, which stays until the reader picks something else
  const turn = useRef(0), running = useRef(0), shown = useRef<string | null>(null), order = useRef<string[]>([]);
  // the plugin's reverse inspection: where the panel is, what it holds, what it draws (client/inspect.ts)
  // no home path, host name or secret leaves the panel: the folder and the host lines stay out
  const root = usePanelInspect({ workspaceId, platform: layout.platform, compact: layout.compact, revision },
    () => ({ pick, all, fault, at, data: data === null ? null : { project: data.project, projects: data.projects, mission: data.mission, missions: data.missions, board: data.board, road: data.road } }));

  const refresh = useCallback(async () => {
    const mine = ++turn.current;
    running.current++;
    try {
      // with no pick, the first answer names the mission (the ledger written last); after that it stays, so the
      // road does not change under the reader when the lead of another mission writes a line
      const want = mission ?? shown.current;
      const got = await ask.current({ ...(cwd ? { cwd } : {}), ...(project !== null ? { project } : {}), ...(want !== null ? { mission: want } : {}) });
      // an answer that comes after a newer question (another pick) is old
      if (mine !== turn.current) return;
      shown.current = got.mission;
      order.current = keepOrder(order.current, got.missions);
      setData({ ...got, missions: order.current }); setFault(null); setAt(new Date().toTimeString().slice(0, 8));
    } catch (err) {
      // the plugin or the daemon starts again: what is on the screen stays, the next turn asks again
      if (mine === turn.current) setFault(err instanceof Error ? err.message : String(err));
    } finally { running.current--; }
  }, [cwd, project, mission]);

  useEffect(() => {
    void refresh();
    // the clock starts no call while one runs: a slow daemon must not get a pile of them
    const timer = setInterval(() => { if (running.current === 0) void refresh(); }, EVERY_MS);
    return () => { clearInterval(timer); turn.current++; };
  }, [refresh, revision]);

  const s = useMemo(() => {
    const c = theme.colors, pad = layout.compact ? 10 : 14, size = layout.compact ? 11 : 12;
    const mono = { fontFamily: layout.platform === "ios" ? "Menlo" : "monospace", fontSize: size, lineHeight: Math.round(size * 1.45) };
    return {
      screen: { flex: 1, backgroundColor: c.surface0 },
      body: { padding: pad, gap: 10 },
      row: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: 6 },
      head: { color: c.foreground, fontSize: size + 2, fontWeight: "700" as const },
      muted: { color: c.foregroundMuted, fontSize: size },
      warn: { ...mono, color: c.statusWarning },
      bad: { color: c.statusDanger, fontSize: size },
      block: { borderWidth: 1, borderColor: c.border, borderRadius: 6, backgroundColor: c.surface1 },
      text: { ...mono, color: c.foreground, padding: pad },
      chip: (on: boolean) => ({ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1, borderColor: on ? c.accent : c.border, backgroundColor: on ? c.accent : "transparent" }),
      chipText: (on: boolean) => ({ color: on ? c.accentForeground : c.foreground, fontSize: size }),
    };
  }, [theme, layout.compact, layout.platform]);

  // another project: its own missions, in its own order
  const toProject = (p: string) => { shown.current = null; order.current = []; setPick({ project: p, mission: null }); };
  const chip = (key: string, label: string, on: boolean, press: () => void) => (
    <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={press} style={s.chip(on)}>
      <Text style={s.chipText(on)}>{label}</Text>
    </Pressable>
  );
  // wide lines do not wrap: they scroll, as in a terminal
  const block = (text: string) => (
    <ScrollView horizontal style={s.block}>
      <Text selectable style={s.text}>{text.replace(/\n+$/, "")}</Text>
    </ScrollView>
  );

  if (data === null) {
    return (
      <View ref={root as never} style={[s.screen, s.body]}>
        <Text style={fault === null ? s.muted : s.bad}>{fault === null ? "Loading the board ..." : `The plugin gave no answer: ${fault}`}</Text>
      </View>
    );
  }
  const here = data.project, list = all ? data.missions : data.missions.slice(0, FIRST);
  // the mission on the screen is always in the row, also when it is not one of the first
  const row = data.mission !== null && !list.includes(data.mission) ? [...list, data.mission] : list;
  const name = (key: string): string => (here === null ? key : key.slice(here.length + 1));
  return (
    <ScrollView style={s.screen}>
      <View ref={root as never} style={s.body}>
      <View style={s.row}>
        <Text style={s.head}>Board</Text>
        {data.projects.length > 1 ? data.projects.map((p) => chip(`p:${p}`, p, here === p, () => toProject(p))) : null}
        {data.projects.length > 1 ? chip("p:", "all", here === null, () => toProject("")) : null}
        {chip("refresh", "Refresh", false, () => void refresh())}
        <Text style={s.muted}>{at === null ? "" : `read at ${at}`}</Text>
      </View>
      {fault !== null ? <Text style={s.bad}>{`The plugin gave no answer, this is the last one: ${fault}`}</Text> : null}
      {data.projects.length === 0 ? <Text style={s.muted}>No project in the config file of the mission tools.</Text> : null}
      {data.note !== "" ? <Text style={s.warn}>{data.note.trimEnd()}</Text> : null}
      {block(data.board)}
      {data.hosts?.length ? <>
        <Text style={s.head}>Mission links</Text>
        {data.hosts.map((line, i) => <Text key={i} selectable style={line.includes(": not ready:") ? s.warn : s.muted}>{line}</Text>)}
      </> : null}
      <View style={s.row}>
        <Text style={s.head}>Road</Text>
        {row.map((key) => chip(`m:${key}`, name(key), key === data.mission, () => setPick({ project, mission: key })))}
        {data.missions.length > FIRST ? chip("more", all ? "fewer" : `${data.missions.length - FIRST} more`, false, () => setAll(!all)) : null}
      </View>
      {data.mission === null ? <Text style={s.muted}>No mission with a ledger here yet.</Text> : block(data.road)}
      </View>
    </ScrollView>
  );
}

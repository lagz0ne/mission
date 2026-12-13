import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { store } from "./state";

// The tab's fonts (the human, 12-13: "we need more font choices"): one for the text, one for code. The page names
// them on html (data-font, data-mono); brand/theme.css gives each its stack, and cmds/index.html sets them before the
// first paint. The other faces are declared in their own sheet (faces.css), loaded once a tab picks or kept one; a
// browser fetches a face's files only when the page uses it (CSS Fonts: a @font-face loads on use).

/** The text faces, the first the default. */
export const textFaces = ["geist", "inter", "plex", "serif", "system"] as const;

/** The code faces, the first the default. */
export const codeFaces = ["geist-mono", "jetbrains", "fira", "system-mono"] as const;

/** How Settings names each face. */
export const faceNames = {
  geist: "Geist",
  inter: "Inter",
  plex: "IBM Plex Sans",
  serif: "Source Serif",
  system: "This device's",
  "geist-mono": "Geist Mono",
  jetbrains: "JetBrains Mono",
  fira: "Fira Code",
  "system-mono": "This device's",
} as const;

/** The text face the tab shows. */
export const textFace = data<(typeof textFaces)[number]>({ label: "shell.textFace", initial: "geist" });

/** The code face the tab shows. */
export const codeFace = data<(typeof codeFaces)[number]>({ label: "shell.codeFace", initial: "geist-mono" });

/** Where the tab keeps its faces; `cmds/index.html` reads them before the first paint. */
export const textKey = "mission.font";
export const codeKey = "mission.mono";

/** The faces' sheet, on first use: its own file, out of the start. */
export const faceSheet = resource({ label: "shell.faceSheet", factory: () => import("./faces.css") });

/** A face for the text: the page shows it (with the faces' sheet), and the tab keeps it. */
export const setTextFace = operation({
  label: "shell.setTextFace",
  input: z.enum(textFaces),
  depends: { face: textFace.controller, store: store.optional, faceSheet },
  run: async ({ face, store }, { input }) => {
    face.set(input);
    const html = globalThis.document?.documentElement.dataset ?? {};
    html.font = input;

    if (store.present) store.value.setItem(textKey, input);
    return input;
  },
});

/** A face for code: the page shows it (with the faces' sheet), and the tab keeps it. */
export const setCodeFace = operation({
  label: "shell.setCodeFace",
  input: z.enum(codeFaces),
  depends: { face: codeFace.controller, store: store.optional, faceSheet },
  run: async ({ face, store }, { input }) => {
    face.set(input);
    const html = globalThis.document?.documentElement.dataset ?? {};
    html.mono = input;

    if (store.present) store.value.setItem(codeKey, input);
    return input;
  },
});

/** The faces the tab kept, read at the start: the cells follow them; none kept (or one no longer offered), the default. */
export const keptFaces = operation({
  label: "shell.keptFaces",
  depends: { store: store.optional, setTextFace, setCodeFace },
  run: async ({ store, setTextFace, setCodeFace }) => {
    const kept = store.present ? store.value : null;
    const text = textFaces.find((one) => one === kept?.getItem(textKey));
    const code = codeFaces.find((one) => one === kept?.getItem(codeKey));
    if (text) await setTextFace.run({ input: text });
    if (code) await setCodeFace.run({ input: code });

    return { text: text ?? textFaces[0], code: code ?? codeFaces[0] };
  },
});

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, test, vi } from "vite-plus/test";

import { Markdown } from "@/components/markdown";
import { homes } from "@/paseo/homes";
import { LinkedText, LinkFrom } from "@/paseo/links";

test("a copied attachment URL in a chat opens on the chat host, as its original file URL does", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const origin = "https://mission.test";
  vi.stubGlobal("location", new URL(origin));
  try {
    scope.controller(homes).set({ far: "srv-far" });
    const path = "/srv/paseo/paseo-attachments/" + "a".repeat(64) + ".png";
    const url = "/api/attachment?path=" + encodeURIComponent(path);
    const render = (id: string, source: string) =>
      renderToString(
        createElement(ScopeProvider, {
          scope,
          children: createElement(
            LinkFrom.Provider,
            { value: id },
            createElement(Markdown, {
              children: "![Preview](" + source + ") [Download](" + source + ")",
            }),
          ),
        }),
      );

    const far = url + "&amp;host=srv-far";
    for (const source of ["file://" + path, url, origin + url]) {
      const html = render("far", source);
      expect(html).toContain('src="' + far + '"');
      expect(html).toContain('<a href="' + far + '"');
    }

    const pasted = createElement(LinkedText, { text: "[Download](" + url + ")" });
    const row = createElement(LinkFrom.Provider, { value: "far" }, pasted);
    const user = renderToString(createElement(ScopeProvider, { scope, children: row }));
    expect(user).toContain('<a href="' + far + '"');

    expect(render("home", url)).toContain('src="' + url + '"');
    expect(render("far", url + "&host=explicit")).toContain('src="' + url + '&amp;host=explicit"');
    expect(render("far", "https://external.test" + url)).toContain(
      'src="https://external.test' + url + '"',
    );
  } finally {
    vi.unstubAllGlobals();
    await scope.close();
  }
});

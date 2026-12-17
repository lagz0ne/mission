import { useData, useRun } from "@tinkered/react";
import { z } from "zod/mini";

import { agentCall, homes } from "@/paseo/homes";
import { approved } from "@/paseo/state";

import { Picture } from "./picture";

// Only a raster image returned by the plugin can become an image or the viewer's full-size link.
const raster = z.object({
  ok: z.literal(true),
  dataUrl: z
    .string()
    .check(z.regex(/^data:image\/(?:png|jpeg|gif|webp);base64,[a-zA-Z0-9+/]+={0,2}$/)),
});

const unavailable = (
  <span data-image-unavailable className="text-sm text-muted-foreground">
    Image unavailable
  </span>
);

/** A screenshot in a reply lives on the agent's machine. The plugin confines it to permitted folders. */
export function ChatImage({ agent, src, alt }: { agent: string; src: string; alt?: string }) {
  const allowed = useData(approved, (ids) => ids.includes("genui"));
  const host = useData(homes, (all) => all[agent]);
  if (!allowed || !/^file:\/\/\/(?!\/)[^?#\\]+$/i.test(src)) return unavailable;

  let path: string;
  try {
    path = decodeURIComponent(src.slice("file://".length));
  } catch {
    return unavailable;
  }
  if (!/\.(?:png|jpe?g|gif|webp)$/i.test(path)) return unavailable;
  if (path.includes("\0") || /\\|\/\.\.?\//.test(path)) return unavailable;
  return <Loaded key={JSON.stringify([host, agent, path])} agent={agent} path={path} alt={alt} />;
}

/** A new agent, host or file starts its own read. A late answer stays with its previous view. */
function Loaded({ agent, path, alt }: { agent: string; path: string; alt?: string }) {
  const read = useRun(agentCall);
  if (read.isIdle || read.isPending) {
    return (
      <span
        className="text-sm text-muted-foreground"
        ref={(node) => {
          if (!node || !read.isIdle) return;
          read.run({
            input: {
              agent,
              method: "invokePluginRpc",
              args: ["genui", "genui.load_image", { agentId: agent, path }],
            },
          });
        }}
      >
        Loading image…
      </span>
    );
  }

  if (read.data?.kind !== "done") return unavailable;
  const result = raster.safeParse(read.data.value);
  if (!result.success) return unavailable;
  return <Picture alt={alt} src={result.data.dataUrl} />;
}

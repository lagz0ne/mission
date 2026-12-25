/**
 * The client files of the build, by their paths in dist/client (scripts/embed-client.ts). `NODE_ENV` here is the
 * build's `define`, not the runtime env: only the built server loads them. Dev and tests have none (Vite serves the
 * page).
 */
export const files: Record<string, string> =
  process.env.NODE_ENV === "production" ? (await import("./client-files.gen")).default : {};

/** Hashed assets never change; the page itself is read fresh, so a deploy reaches the next load. */
const immutable = { "cache-control": "public, max-age=31536000, immutable" };
const fresh = { "cache-control": "no-cache" };

/** Text files go out gzipped, packed once at start: the start code is a third of its size on the wire. */
const packable = /\.(js|css|html|svg|json|webmanifest|txt)$/;

/**
 * Each client file as a static route, and the page for every other path (a deep link). Bun's
 * static routes take one Response, with no say in it per request, so a packed file is sent as
 * gzip to every client, as static hosts that keep only the .gz file do: every browser takes gzip.
 */
export const pages: Record<string, Response> = {};

// Select at server start, including deep links that get the plain shell.
const html = files["/index.html"] ? await Bun.file(files["/index.html"]).text() : undefined;

export const shellPage =
  process.env.APP_ONE_PLACE === "1" ? html?.replace("<html ", '<html data-one-place="1" ') : html;

for (const [path, file] of Object.entries(files)) {
  const bytes =
    path === "/index.html" && shellPage
      ? new TextEncoder().encode(shellPage)
      : await Bun.file(file).bytes();
  const pack = packable.test(path);

  pages[path] = new Response(pack ? Bun.gzipSync(bytes, { level: 9 }) : bytes, {
    headers: {
      ...(path.startsWith("/assets/") ? immutable : fresh),
      "content-type": Bun.file(path).type,
      ...(pack ? { "content-encoding": "gzip", vary: "accept-encoding" } : {}),
    },
  });
}

if (pages["/index.html"]) {
  pages["/*"] = pages["/index.html"].clone();
  // A file of an older build is gone: it is not the page. A tab still on that build sees a failed import and
  // reloads on the new one (cmds/browser.tsx), instead of running HTML as code.
  pages["/assets/*"] = new Response("Not found", {
    status: 404,
    headers: { "cache-control": "no-store", "content-type": "text/plain" },
  });
}

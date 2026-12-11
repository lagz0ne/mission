/**
 * The client files the build put inside the binary. `NODE_ENV` here is the build's `--define`, not
 * the runtime env: only the binary loads them. Dev and tests have none (Vite serves the page).
 */
const files: Record<string, string> =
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

for (const [path, file] of Object.entries(files)) {
  const bytes = await Bun.file(file).bytes();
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
}

/** The built page as text: the server's screens put their first data in it (src/first.server.ts). None in dev. */
export const shellPage = files["/index.html"]
  ? await Bun.file(files["/index.html"]).text()
  : undefined;

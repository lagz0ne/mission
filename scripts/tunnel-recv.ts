// Take one file on a loopback port (the host side of scripts/tunnel-send.ts): one connection, its bytes to <out>, then
// the sha256 and size back on the same connection, and exit. Binds 127.0.0.1 only; a second connection is refused.
// Run: bun scripts/tunnel-recv.ts <port> <out> [--wait <seconds>]   (default wait 600 s for the connection)
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const port = Number(args[0]), out = args[1];
const wi = args.indexOf("--wait"), wait = wi === -1 ? 600 : Number(args[wi + 1]);
if (!out || !Number.isInteger(port) || port <= 0 || port > 65535) {
  console.log("usage: bun scripts/tunnel-recv.ts <port> <out> [--wait <seconds>]");
  process.exit(2);
}
const parts: Uint8Array[] = [];
let taken = false;
const timer = setTimeout(() => { console.log("FAIL: no connection in " + wait + " s"); process.exit(1); }, wait * 1000);
const server = Bun.listen({
  hostname: "127.0.0.1",
  port,
  socket: {
    open(sock) { if (taken) { sock.end(); return; } taken = true; clearTimeout(timer); },
    data(_sock, b) { parts.push(new Uint8Array(b)); },
    end(sock) {
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) { all.set(p, at); at += p.length; }
      writeFileSync(out, all, { mode: 0o600 });
      const sha = createHash("sha256").update(all).digest("hex");
      sock.write(sha + " " + all.length + "\n");
      sock.end();
      console.log("OK " + sha + " " + all.length);
      server.stop();
      setTimeout(() => process.exit(0), 200);
    },
    error(_sock, e) { console.log("FAIL: " + e.message); process.exit(1); },
  },
});
console.log("listening on 127.0.0.1:" + port);

/**
 * The client files of the build, by their paths in dist/client (scripts/embed-client.ts). `NODE_ENV` here is the
 * build's `define`, not the runtime env: only the built server loads them. Dev and tests have none (Vite serves the
 * page).
 */
export const clientFiles =
  process.env.NODE_ENV === "production" ? (await import("./client-files.gen")).default : undefined;

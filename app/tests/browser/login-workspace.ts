// Model the daemon's fresh folder and background workspace on each host.
export function loginWorkspace(method: string, args: readonly unknown[], server?: string) {
  if (method === "createProjectDirectory") {
    return { directoryPath: "/scratch/" + Object(args[0]).name, error: null };
  }
  if (method === "createWorkspace") {
    const workspaceDirectory = Object(args[0]).source.path;
    return { workspace: { id: "login-" + (server ?? "home"), workspaceDirectory }, error: null };
  }
  return undefined;
}

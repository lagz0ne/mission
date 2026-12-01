// The port to Paseo: the few things the mission tools ask of it. The plugin gives it its own Paseo API;
// the bin gives it the running plugin (a local socket) or a daemon connection.

export interface PortAgent {
  id: string;
  /** the name people see */
  name: string;
  status: string;
  labels: Record<string, string>;
  metadata: Record<string, any>;
  workspaceId: string;
  cwd: string;
  createdAt: string;
  archivedAt: string | null;
}
export interface PortWorkspace {
  id: string;
  name: string;
  /** the folder of the workspace */
  dir: string;
  createdAt: string;
  metadata: Record<string, any>;
}
export interface PortSchedule { id: string; name: string }
export interface RunRequest {
  workspace: string; provider: string; mode: string; thinking: string; title: string; labels: Record<string, string>; prompt: string;
}

export interface PaseoPort {
  /** the agents that are not archived, also the closed ones */
  agents(): Promise<PortAgent[]>;
  /** the workspaces that are not archived */
  workspaces(): Promise<PortWorkspace[]>;
  /** starts an agent as the human (no parent), does not wait for it; gives the new id */
  run(req: RunRequest): Promise<string>;
  /** sends a message, does not wait; steer: the agent gets it inside its running turn. Gives the text paseo send prints. */
  send(agentId: string, text: string, steer: boolean): Promise<string>;
  updateAgent(agentId: string, change: { name?: string; labels?: Record<string, string> }): Promise<void>;
  setAgentMetadata(agentId: string, metadata: Record<string, any>): Promise<void>;
  /** gives the text paseo archive prints; throws when the agent runs */
  archiveAgent(agentId: string): Promise<string>;
  createWorkspace(dir: string, title: string, metadata: Record<string, any>): Promise<string>;
  setWorkspaceMetadata(id: string, metadata: Record<string, any>): Promise<void>;
  setWorkspaceTitle(id: string, title: string): Promise<void>;
  archiveWorkspace(id: string): Promise<string>;
  schedules(): Promise<PortSchedule[]>;
  pauseSchedule(id: string): Promise<string>;
}

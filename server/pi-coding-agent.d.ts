// What Mission's guard (server/pi-guard.ts) takes from Pi. Pi loads the guard and gives it this module; Mission does not install it.
declare module "@earendil-works/pi-coding-agent" {
  export interface Tool { name: string; description: string; parameters: any; execute(id: string, input: any, signal: any, update: any, ctx: any): Promise<any> }
  export interface FileOperations { readFile(path: string): Promise<Buffer>; access(path: string): Promise<void>; writeFile(path: string, text: string): Promise<void>; mkdir(path: string): Promise<void> }
  export function createReadTool(cwd: string, o?: { operations?: FileOperations }): Tool;
  export function createEditTool(cwd: string, o?: { operations?: FileOperations }): Tool;
  export function createWriteTool(cwd: string, o?: { operations?: FileOperations }): Tool;
  export function createBashTool(cwd: string, o?: { exposeSessionEnvironment?: boolean; spawnHook?: (c: { command: string; cwd: string; env: Record<string, string | undefined> }) => { command: string; cwd: string; env: Record<string, string | undefined> } }): Tool;
}

import { ipcRenderer } from 'electron'
import type { AgentSpace, SpaceControl } from '../../shared/mcp'

// MCP Server
export function createMcpApi() {
  return {
    listSpaces: (): Promise<AgentSpace[]> => ipcRenderer.invoke('mcp:list-spaces'),
    control: (workspaceId: string, action: SpaceControl): Promise<void> =>
      ipcRenderer.invoke('mcp:control', workspaceId, action),
    deleteWorkspace: (workspaceId: string): Promise<void> => ipcRenderer.invoke('mcp:delete-workspace', workspaceId),
    clearFinishedWorkspaces: (): Promise<{ deleted: number; skipped: number }> =>
      ipcRenderer.invoke('mcp:clear-finished-workspaces'),
    start: (): Promise<void> => ipcRenderer.invoke('mcp:start'),
    stop: (): Promise<void> => ipcRenderer.invoke('mcp:stop'),
    getStatus: (): Promise<{ enabled: boolean; running: boolean; toolCount: number; port: number }> =>
      ipcRenderer.invoke('mcp:get-status')
  }
}

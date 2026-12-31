import { ipcMain } from 'electron'
import type { SpaceControl } from '../../shared/mcp'
import { agentSpaces } from '../services/mcp/spaces'
import { webviewManager } from '../services/webview-manager'
import { mcpServerService } from '../services/mcp/server'
import { clearFinishedAgentWorkspaces, deleteAgentWorkspaceFromMenu, setMcpEnabled } from '../services/store'

function trustedWindow(event: Electron.IpcMainInvokeEvent) {
  const win = webviewManager.getMainWindow()
  if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
    throw new Error('Invalid sender')
  }
  return win
}

export function registerMcpIpcHandlers(): void {
  ipcMain.handle('mcp:list-spaces', () => agentSpaces.list())
  ipcMain.handle('mcp:control', (event, workspaceId: string, action: SpaceControl) => {
    if (event.sender !== webviewManager.getMainWindow()?.webContents) throw new Error('Invalid sender')
    agentSpaces.control(workspaceId, action)
  })
  ipcMain.handle('mcp:delete-workspace', (event, workspaceId: string) => {
    const win = trustedWindow(event)
    const tabId = deleteAgentWorkspaceFromMenu(workspaceId)
    if (tabId) webviewManager.destroyView(tabId)
    win.webContents.send('on:mcp:deleted', { workspaceId })
    if (tabId) win.webContents.send('on:tab:removed', tabId)
  })
  ipcMain.handle('mcp:clear-finished-workspaces', event => {
    const win = trustedWindow(event)
    // 接管仅暂停任务，仍在活动列表里。以主进程当前状态为准。
    const active = new Set(agentSpaces.list().map(space => space.workspaceId))
    const { workspaceIds, tabIds, skipped } = clearFinishedAgentWorkspaces(active)
    for (const id of tabIds) webviewManager.destroyView(id)
    if (workspaceIds.length) win.webContents.send('on:mcp:deleted', { workspaceIds })
    for (const id of tabIds) win.webContents.send('on:tab:removed', id)
    return { deleted: workspaceIds.length, skipped }
  })

  ipcMain.handle('mcp:start', async () => {
    await mcpServerService.start()
    setMcpEnabled(true)
  })

  ipcMain.handle('mcp:stop', async () => {
    setMcpEnabled(false)
    await mcpServerService.stop()
  })

  ipcMain.handle('mcp:get-status', () => {
    return mcpServerService.getStatus()
  })
}

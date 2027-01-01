import { ipcRenderer, webUtils } from 'electron'
import type { WorkflowResume } from '../../shared/workflow'

export function createDebuggerApi() {
  return {
    runScriptRecording: (tabId: string, id: string, params: Record<string, unknown>):
      Promise<{ success: boolean; error?: string; result?: unknown; checked?: boolean }> =>
      ipcRenderer.invoke('debugger:run-script-recording', tabId, id, params),
    runWorkflow: (wcId: number, presetId: string, values: Record<string, string | boolean | File> = {}, preview = true, token?: string):
      Promise<{ success: boolean; message: string; resume?: WorkflowResume }> => {
      const files: string[] = []
      const data = Object.fromEntries(Object.entries(values).map(([key, value]) => {
        if (typeof value !== 'object' || !value) return [key, value]
        files.push(key)
        return [key, webUtils.getPathForFile(value)]
      }))
      return ipcRenderer.invoke('debugger:run-workflow', wcId, presetId, data, preview, files, token)
    },
    onWorkflowProgress: (callback: (wcId: number, message: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, wcId: number, message: string) => callback(wcId, message)
      ipcRenderer.on('on:debugger:workflow-progress', handler)
      return () => ipcRenderer.removeListener('on:debugger:workflow-progress', handler)
    },
    getTabs: (): Promise<any[]> => ipcRenderer.invoke('debugger:get-tabs'),
    getActionRun: (wcId: number): Promise<any> => ipcRenderer.invoke('debugger:get-action-run', wcId),
    clearActionSteps: (wcId: number): Promise<any> => ipcRenderer.invoke('debugger:clear-action-steps', wcId),
    injectActionRecorder: (wcId: number): Promise<any> => ipcRenderer.invoke('debugger:inject-action-recorder', wcId),
    startActionRecord: (wcId: number, options?: any): Promise<any> => ipcRenderer.invoke('debugger:start-action-record', wcId, options),
    stopActionRecord: (wcId: number): Promise<any> => ipcRenderer.invoke('debugger:stop-action-record', wcId),
    highlightActionStep: (wcId: number, step?: any | null): Promise<any> => ipcRenderer.invoke('debugger:highlight-action-step', wcId, step),
    playActionRun: (wcId: number, run: any, options?: any): Promise<any> => ipcRenderer.invoke('debugger:play-action-run', wcId, run, options),
    saveActionPreset: (name: string, run: any): Promise<any> => ipcRenderer.invoke('debugger:save-action-preset', name, run),
    shareActionPreset: (id: string): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('debugger:share-action-preset', id),
    resolveRecordingImport: (id: string, accepted: boolean): Promise<void> => ipcRenderer.invoke('debugger:resolve-recording-import', id, accepted),
    importActionPreset: (): Promise<{ success: boolean; cancelled?: boolean; error?: string }> => ipcRenderer.invoke('debugger:import-action-preset'),
    listActionPresets: (): Promise<any[]> => ipcRenderer.invoke('debugger:list-action-presets'),
    loadActionPreset: (id: string, editSteps = false): Promise<any> => ipcRenderer.invoke('debugger:load-action-preset', id, editSteps),
    updateActionPreset: (id: string, patch: any): Promise<any> => ipcRenderer.invoke('debugger:update-action-preset', id, patch),
    deleteActionPreset: (id: string): Promise<any> => ipcRenderer.invoke('debugger:delete-action-preset', id),
    stopActionPlay: (playId?: string): Promise<any> => ipcRenderer.invoke('debugger:stop-action-play', playId),
    onActionStep: (callback: (step: any) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, step: any) => callback(step)
      ipcRenderer.on('on:debugger:action-step', handler)
      return () => ipcRenderer.removeListener('on:debugger:action-step', handler)
    },
  }
}

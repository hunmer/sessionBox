import type { Backup, MainDataKey } from '../../shared/data-management'
import { ipcRenderer } from 'electron'

export function createDataApi() {
  return {
    clear: (key: MainDataKey): Promise<void> => ipcRenderer.invoke('data:clear', key),
    importBackup: (data: Backup): Promise<void> => ipcRenderer.invoke('data:importBackup', data),
    exportSaveFile: (content: string, defaultFileName?: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('data:exportSaveFile', content, defaultFileName),
  }
}

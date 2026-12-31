import { contextBridge } from 'electron'
import { injectExtensionAPIs } from './renderer'
import { injectUserScriptsAtDocumentStart } from './renderer/user-scripts'

if (process.type === 'service-worker') {
  // The isolated preload has no WorkerLocation. Check the worker's own origin
  // before exposing any IPC, synchronously before the MV3 background script.
  if (contextBridge.executeInMainWorld({ func: () => location.protocol === 'chrome-extension:' })) {
    injectExtensionAPIs()
  }
} else {
  injectUserScriptsAtDocumentStart()
  if (location.protocol === 'chrome-extension:') injectExtensionAPIs()
}

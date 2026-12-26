import { join } from 'path'
import { app } from 'electron'
import { JsonStore } from '../utils/json-store'

import type { SyncConfig } from '../../shared/models'
export type { SyncConfig, SyncTypes } from '../../shared/models'

export const DEFAULT_SYNC_CONFIG: SyncConfig = {
  serverUrl: '',
  userId: '',
  types: {
    bookmarks: true,
    history: true,
    extensions: true,
    plugins: true,
    proxies: true,
    containers: true,
  },
  lastSyncAt: 0,
}

const store = new JsonStore<{ config?: SyncConfig }>(
  join(app.getPath('userData'), 'sync-config.json'),
  {},
)

export function getSyncConfig(): SyncConfig {
  const saved = store.get('config')
  return { ...DEFAULT_SYNC_CONFIG, ...saved, types: { ...DEFAULT_SYNC_CONFIG.types, ...saved?.types } }
}

export function setSyncConfig(config: SyncConfig): void {
  store.set('config', { ...config, types: { ...config.types } })
}

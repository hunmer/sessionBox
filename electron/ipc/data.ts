import { ipcMain } from 'electron'
import { mergeRows, parseBackup, type Backup, type MainDataKey } from '../../shared/data-management'
import { clearProxies, listProxies, manageAccounts, upsertProxies } from '../services/store'
import { bookmarkStore, listBookmarks, listBookmarkFolders } from '../services/bookmark-store'
import { listPasswords, passwordStore } from '../services/password-store'
import { hotUpdateProxy } from './proxy'

export function registerDataIpc() {
  ipcMain.handle('data:clear', async (_, key: MainDataKey) => {
    switch (key) {
      case 'accounts': return manageAccounts()
      case 'bookmarks': return bookmarkStore.replace({ bookmarks: [], bookmarkFolders: [] })
      case 'passwords': return passwordStore.replace({ passwords: [] })
      case 'proxies':
        for (const proxy of listProxies()) await hotUpdateProxy(proxy.id, true)
        return clearProxies()
      default: throw new Error('未知数据类别')
    }
  })

  ipcMain.handle('data:importBackup', async (_, input: Backup) => {
    const data = parseBackup(input.type, input)
    switch (data.type) {
      case 'accounts': return manageAccounts(data)
      case 'bookmarks':
        return bookmarkStore.replace({
          bookmarks: mergeRows(listBookmarks(), data.bookmarks),
          bookmarkFolders: mergeRows(listBookmarkFolders(), data.bookmarkFolders),
        })
      case 'passwords':
        return passwordStore.replace({ passwords: mergeRows(listPasswords(), data.passwords) })
      case 'proxies':
        upsertProxies(data.proxies)
        for (const proxy of data.proxies) await hotUpdateProxy(proxy.id)
        return
      default: throw new Error('未知数据类别')
    }
  })
}

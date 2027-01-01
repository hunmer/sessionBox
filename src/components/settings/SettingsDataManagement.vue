<script setup lang="ts">
import { ref } from 'vue'
import { Database, Loader2 } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { db, MAX_HISTORY } from '@/lib/db'
import { mergeHistory } from '@/lib/sync-merge'
import { useBookmarkStore } from '@/stores/bookmark'
import { useContainerStore } from '@/stores/container'
import { usePageStore } from '@/stores/page'
import { usePasswordStore } from '@/stores/password'
import { useProxyStore } from '@/stores/proxy'
import { useTabStore } from '@/stores/tab'
import { useWorkspaceStore } from '@/stores/workspace'
import { parseBackup, type DataKey } from '../../../shared/data-management'

const api = window.api
const props = defineProps<{ syncing: boolean }>()
const busy = defineModel<boolean>('busy', { required: true })
const picker = ref<HTMLInputElement>()
const items = [
  { key: 'accounts', name: '账号分组', desc: '工作区、分组、容器和页面' },
  { key: 'bookmarks', name: '书签', desc: '书签与文件夹' },
  { key: 'history', name: '历史记录', desc: '按网址和时间合并，保留最近 10000 条' },
  { key: 'passwords', name: '密码与笔记', desc: '包含明文密码和自定义字段' },
  { key: 'proxies', name: '代理', desc: '包含明文凭据，清空时解除代理绑定' },
] as const
type Item = typeof items[number]
let selected: Item

async function readData(key: DataKey) {
  switch (key) {
    case 'accounts': return {
      workspaces: await api.workspace.list(), groups: await api.group.list(),
      containers: await api.container.list(), pages: await api.page.list(),
    }
    case 'bookmarks': return { bookmarkFolders: await api.bookmarkFolder.list(), bookmarks: await api.bookmark.list() }
    case 'history': return { history: await db.history.toArray() }
    case 'passwords': return { passwords: await api.password.list() }
    case 'proxies': return { proxies: await api.proxy.list() }
  }
}

async function refresh(key: DataKey) {
  if (key === 'history') window.dispatchEvent(new Event('history-data-changed'))
  if (key === 'bookmarks') {
    const store = useBookmarkStore()
    await Promise.all([store.loadFolders(), store.loadBookmarks()])
  }
  if (key === 'passwords') await usePasswordStore().loadEntries()
  if (key === 'proxies') await useProxyStore().loadProxies()
  if (key === 'accounts' || key === 'proxies') {
    await Promise.all([useWorkspaceStore().loadWorkspaces(), useContainerStore().init(), usePageStore().loadPages()])
  }
}

async function run(action: () => Promise<void>) {
  if (busy.value || props.syncing) return
  busy.value = true
  try {
    await action()
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '操作失败，请检查本地数据')
  } finally {
    busy.value = false
  }
}

function exportItem(item: Item) {
  if (['passwords', 'proxies'].includes(item.key) && !confirm('导出文件包含明文凭据，请妥善保管。继续导出？')) return
  return run(async () => {
    const data = { version: 1, type: item.key, exportedAt: new Date().toISOString(), ...await readData(item.key) }
    const result = await api.data.exportSaveFile(JSON.stringify(data, null, 2), `sessionbox-${item.key}-${data.exportedAt.slice(0, 10)}.json`)
    if (result.success) toast.success(item.name + '已导出')
  })
}

function chooseFile(item: Item) {
  selected = item
  picker.value?.click()
}

function importFile() {
  const file = picker.value?.files?.[0]
  if (!file || !picker.value) return
  picker.value.value = ''
  const item = selected
  return run(async () => {
    let input: unknown
    try {
      input = JSON.parse(await file.text())
    } catch {
      throw new Error('无法读取 JSON 文件，请检查文件格式')
    }
    const data = parseBackup(item.key, input)
    const rule = data.type === 'history' ? '相同网址和时间的记录会更新，最多保留最近 10000 条。' : '相同 ID 的记录会更新，其余记录保留。'
    if (!confirm(`从「${file.name}」导入${item.name}？${rule}请仅导入可信文件。`)) return
    if (data.type === 'history') {
      await db.transaction('rw', db.history, async () => {
        const local = await db.history.toArray()
        const rows = mergeHistory(data.history, local, data.history.length + local.length)
          .filter((row, index, all) => row.url !== all[index - 1]?.url)
          .slice(0, MAX_HISTORY)
        await db.history.clear()
        await db.history.bulkAdd(rows.reverse())
      })
    } else {
      await api.data.importBackup(data)
    }
    await refresh(item.key)
    toast.success(item.name + '已导入')
  })
}

function clearData(item?: Item) {
  const targets = item ? [item] : items
  const warning = targets.some(row => row.key === 'accounts')
    ? '将关闭所有标签页，重置默认工作区和默认容器。未保存的内容会丢失。' : ''
  if (!confirm(`确认清空本机的${targets.map(row => row.name).join('、')}？\n${warning}操作不可撤销，建议先导出备份。`)) return
  return run(async () => {
    const failed: string[] = []
    if (targets.some(row => row.key === 'accounts')) await useTabStore().closeAllForDataReset()
    // 先解除各容器的代理，再移除容器配置。
    for (const { key, name } of [...targets].reverse()) {
      try {
        if (key === 'history') await db.history.clear()
        else await api.data.clear(key)
        if (key === 'accounts') {
          const workspace = useWorkspaceStore()
          workspace.activeWorkspaceId = '__default__'
          workspace.workspaceHistory = []
          workspace.lastTabIds.clear()
        }
        await refresh(key)
      } catch {
        failed.push(name)
      }
    }
    if (failed.length) throw new Error('以下项目清空或刷新失败：' + failed.join('、'))
    toast.success(item ? item.name + '已清空' : '列表中的数据已清空')
  })
}
</script>

<template>
  <section class="space-y-3">
    <div class="flex items-center justify-between">
      <h3 class="flex items-center gap-2 text-lg font-semibold">
        <Database class="size-5" />数据管理
        <Loader2 v-if="busy" class="size-4 animate-spin" />
      </h3>
      <Button variant="destructive" size="sm" :disabled="busy || syncing" @click="clearData()">清空所有数据</Button>
    </div>
    <p class="text-xs text-muted-foreground leading-5">
      仅管理下列本机数据，保留应用设置、扩展、插件和网站登录数据。清空不影响服务器，下次同步可能恢复数据。
      导入对应的 JSON 备份时，同 ID 更新，其余保留。
    </p>
    <input ref="picker" type="file" accept=".json,application/json" hidden @change="importFile" />
    <div class="divide-y rounded-md border">
      <div v-for="item in items" :key="item.key" class="flex items-center justify-between gap-2 p-3">
        <div>
          <div class="text-sm">{{ item.name }}</div>
          <div class="text-xs text-muted-foreground">{{ item.desc }}</div>
        </div>
        <div class="flex shrink-0 gap-1">
          <Button variant="outline" size="sm" :disabled="busy || syncing" @click="exportItem(item)">导出</Button>
          <Button variant="outline" size="sm" :disabled="busy || syncing" @click="chooseFile(item)">导入 JSON</Button>
          <Button variant="ghost" size="sm" class="text-destructive" :disabled="busy || syncing" @click="clearData(item)">清空</Button>
        </div>
      </div>
    </div>
  </section>
</template>

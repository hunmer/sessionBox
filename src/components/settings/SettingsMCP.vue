<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { Server, Copy } from 'lucide-vue-next'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { useMcpStore } from '@/stores/mcp'
import { toast } from 'vue-sonner'

const mcpStore = useMcpStore()

onMounted(() => {
  mcpStore.init()
})

async function toggleEnabled(checked: boolean) {
  try {
    if (checked) {
      await mcpStore.startServer()
      toast.success('MCP Server 已启动')
    } else {
      await mcpStore.stopServer()
      toast.success('MCP Server 已停止')
    }
  } catch (error: any) {
    toast.error('操作失败: ' + error.message)
    await mcpStore.refreshStatus()
  }
}

const connections = computed(() => [
  {
    name: 'Codex CLI',
    config: `codex mcp add sessionbox --url ${mcpStore.browserUrl}`
  },
  {
    name: '其他客户端 · Streamable HTTP',
    config: JSON.stringify({ mcpServers: { sessionbox: { url: mcpStore.browserUrl } } }, null, 2)
  }
])

async function copyConfig(config: string) {
  await navigator.clipboard.writeText(config)
  toast.success('已复制到剪贴板')
}
</script>

<template>
  <div class="space-y-6">
    <div class="flex items-center justify-between">
      <div class="flex items-center gap-2">
        <Server class="w-5 h-5" />
        <h3 class="text-lg font-semibold">
          MCP Server
        </h3>
      </div>
      <Switch
        :model-value="mcpStore.enabled"
        @update:model-value="toggleEnabled"
      />
    </div>

    <div class="space-y-3 text-sm">
      <div class="flex items-center gap-2">
        <span class="text-muted-foreground">状态：</span>
        <span
          v-if="mcpStore.running"
          class="flex items-center gap-1.5 text-green-600"
        >
          <span class="w-2 h-2 rounded-full bg-green-500" />
          运行中
        </span>
        <span
          v-else
          class="flex items-center gap-1.5 text-muted-foreground"
        >
          <span class="w-2 h-2 rounded-full bg-muted-foreground/50" />
          已停止
        </span>
      </div>
      <div
        v-if="mcpStore.running"
        class="text-muted-foreground"
      >
        工作区工具：{{ mcpStore.toolCount }} 个 | 端口：{{ mcpStore.port }}
      </div>
    </div>

    <div class="space-y-4">
      <p class="text-sm text-muted-foreground">
        Agent 可以并行打开工作区、读取可见内容并操作网页。在任务页面底部可接管浏览器、交还 Agent 或取消控制。取消后保留页面。
      </p>
      <div
        v-for="item in connections"
        :key="item.name"
        class="space-y-1.5"
      >
        <div class="flex items-center justify-between">
          <h4 class="text-sm font-medium">
            {{ item.name }}
          </h4>
          <Button
            variant="ghost"
            size="sm"
            class="h-7 text-xs"
            @click="copyConfig(item.config)"
          >
            <Copy class="size-3.5" />复制
          </Button>
        </div>
        <pre class="bg-muted rounded-lg p-3 text-xs whitespace-pre-wrap break-all"><code>{{ item.config }}</code></pre>
      </div>
      <p class="text-xs leading-relaxed text-muted-foreground">
        仅在信任本机客户端时开启。未指定容器时共享默认会话。兼容入口
        <code>{{ mcpStore.sseUrl }}</code>
        同时开放，可访问原有标签、书签和调试工具。
      </p>
    </div>
  </div>
</template>

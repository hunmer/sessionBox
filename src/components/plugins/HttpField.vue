<script setup lang="ts">
import type { HttpField } from '../../../shared/plugin-http'
import { initialValue } from '@/lib/http-form'

defineProps<{ field: HttpField; name: string }>()
const value = defineModel<any>()
</script>

<template>
  <div v-if="field.type === 'array'" class="space-y-2">
    <div v-for="(_, i) in value" :key="i" class="flex items-start gap-2">
      <HttpField v-model="value[i]" :name="name + '[' + i + ']'" :field="field.items || { type: 'string' }" class="flex-1" />
      <button type="button" class="p-1 text-muted-foreground hover:text-destructive" @click="value.splice(i, 1)">移除</button>
    </div>
    <button type="button" class="text-primary" @click="value.push(initialValue(field.items || { type: 'string' }))">＋ 添加一项</button>
  </div>
  <div v-else-if="field.type === 'object'" class="grid gap-2 border-l pl-3">
    <div v-for="child in field.fields" :key="child.name" class="grid grid-cols-[minmax(80px,auto)_1fr] items-center gap-2">
      <span>{{ child.description || child.name }}{{ child.required ? ' *' : '' }}</span>
      <HttpField v-model="value[child.name]" :field="child" :name="name + '.' + child.name" />
    </div>
  </div>
  <select v-else-if="field.enum || field.type === 'boolean'" v-model="value" :aria-label="name">
    <option value="">未设置</option>
    <option v-for="option in field.enum || [true, false]" :key="String(option)" :value="option">{{ option }}</option>
  </select>
  <label v-else-if="field.type === 'file'" class="flex cursor-pointer items-center gap-2 focus-within:ring-1">
    <input type="file" class="sr-only" :aria-label="name" @change="value = ($event.target as HTMLInputElement).files?.[0] ?? value" />
    <span class="rounded border px-2 py-1 text-primary">选择文件</span>
    <span class="truncate">{{ value?.name || '未选择文件' }}</span>
  </label>
  <textarea v-else-if="['prompt', 'content', 'input'].includes(name.split('.').pop()!)" v-model="value"
    :aria-label="name" rows="2" :placeholder="field.example != null ? '示例 ' + field.example : field.description" />
  <input v-else v-model="value" :aria-label="name" :type="['integer', 'number'].includes(field.type) ? 'number' : name.toLowerCase() === 'authorization' ? 'password' : 'text'"
    :step="field.type === 'integer' ? 1 : 'any'" :min="field.min" :max="field.max"
    :placeholder="field.example != null ? '示例 ' + field.example : field.description" />
</template>

<style scoped>
input:not([type=file]), select, textarea { width: 100%; min-width: 0; padding: 6px 9px; border: 1px solid var(--border); border-radius: 6px; background: var(--background); }
</style>

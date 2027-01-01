<script setup lang="ts">
import { ref } from 'vue'
import { toast } from 'vue-sonner'
import { recordings as presets, type Preset } from './recordings'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'

const deleteTarget = ref<Preset | null>(null)
const deleteDialogOpen = ref(false)
const deleting = ref(false)

function requestDelete(item: Preset) {
  deleteTarget.value = item
  deleteDialogOpen.value = true
}

async function confirmDelete() {
  const item = deleteTarget.value
  if (!item || deleting.value) return
  deleting.value = true
  try {
    const result = await window.api.debugger.deleteActionPreset(item.id)
    if (result?.success !== true) return toast.error(result?.error || '删除录制失败')
    presets.value = presets.value.filter(preset => preset.id !== item.id)
    deleteDialogOpen.value = false
    deleteTarget.value = null
    toast.success(`已删除“${item.name}”`)
  } catch (error) {
    toast.error(`删除录制失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    deleting.value = false
  }
}

defineExpose({ requestDelete })
</script>

<template>
  <AlertDialog v-model:open="deleteDialogOpen">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>确认删除录制？</AlertDialogTitle>
        <AlertDialogDescription>将永久删除“{{ deleteTarget?.name }}”，此操作不可撤销。</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel :disabled="deleting">取消</AlertDialogCancel>
        <AlertDialogAction class="bg-destructive text-destructive-foreground hover:bg-destructive/90" :disabled="deleting" @click="confirmDelete">
          {{ deleting ? '删除中...' : '删除' }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>

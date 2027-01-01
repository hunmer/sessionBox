<script setup lang="ts">
import { computed, ref } from 'vue'
import { ListMusic, Pause, PictureInPicture2, Play, RotateCcw, RotateCw } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import type { MediaCommand, PageMedia } from '../../../shared/media'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

const props = defineProps<{ tabId: string, url: string, media: PageMedia | null }>()
const draft = ref<number | null>(null)
const site = computed(() => URL.parse(props.url)?.hostname ?? '')
const pipLabel = computed(() => props.media?.pip ? '退出画中画' : '画中画播放')

function onOpen(open: boolean) {
  draft.value = null
  if (open) void window.api.tab.watchMedia(props.tabId)
}

function time(seconds: number) {
  const total = Math.floor(seconds)
  const mm = Math.floor(total / 60)
  const ss = String(total % 60).padStart(2, '0')
  return mm < 60 ? `${mm}:${ss}` : `${Math.floor(mm / 60)}:${String(mm % 60).padStart(2, '0')}:${ss}`
}

async function send(action: MediaCommand, value?: number) {
  const ok = await window.api.tab.controlMedia(props.tabId, action, value).catch(() => false)
  draft.value = null
  if (!ok) toast.error(action === 'pip' ? '当前视频无法切换画中画' : '无法控制当前媒体')
}
</script>

<template>
  <Popover @update:open="onOpen">
    <PopoverTrigger as-child>
      <Button
        variant="ghost"
        size="icon"
        class="size-5 shrink-0 rounded-sm"
        :class="{ 'text-primary': media && !media.paused }"
        title="媒体控制"
        aria-label="媒体控制"
      >
        <ListMusic class="size-3.5" />
      </Button>
    </PopoverTrigger>
    <PopoverContent
      side="top"
      align="end"
      :side-offset="4"
      class="w-[360px] max-w-[95vw] p-3"
      aria-label="媒体控制"
      @open-auto-focus.prevent
    >
      <div
        v-if="media"
        class="space-y-3"
      >
        <div class="flex items-center gap-3">
          <div class="grid size-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted">
            <img
              v-if="media.artwork"
              :src="media.artwork"
              alt=""
              class="size-full object-cover"
            >
            <ListMusic
              v-else
              class="size-6 text-muted-foreground"
            />
          </div>
          <div class="min-w-0 flex-1">
            <div class="truncate text-xs text-muted-foreground">
              {{ site }}
            </div>
            <div
              class="truncate font-medium"
              :title="media.title"
            >
              {{ media.title || '页面媒体' }}
            </div>
            <div
              v-if="media.artist"
              class="truncate text-xs text-muted-foreground"
            >
              {{ media.artist }}
            </div>
          </div>
          <Button
            variant="secondary"
            size="icon"
            class="rounded-full"
            :aria-label="media.paused ? '播放' : '暂停'"
            @click="send(media.paused ? 'play' : 'pause')"
          >
            <Play
              v-if="media.paused"
              class="size-4"
            />
            <Pause
              v-else
              class="size-4"
            />
          </Button>
          <Button
            v-if="media.canPip"
            :variant="media.pip ? 'secondary' : 'ghost'"
            size="icon"
            :title="pipLabel"
            :aria-label="pipLabel"
            :aria-pressed="media.pip"
            @click="send('pip')"
          >
            <PictureInPicture2 class="size-4" />
          </Button>
        </div>
        <div
          v-if="media.duration > 0"
          class="flex items-center gap-1 text-xs tabular-nums text-muted-foreground"
        >
          <Button
            variant="ghost"
            size="icon-sm"
            title="后退 10 秒"
            aria-label="后退 10 秒"
            @click="send('seek', media.position - 10)"
          >
            <RotateCcw class="size-3.5" />
          </Button>
          <span>{{ time(draft ?? media.position) }}</span>
          <input
            type="range"
            class="mx-1 min-w-0 flex-1 accent-primary"
            aria-label="播放进度"
            min="0"
            :max="media.duration"
            step="0.1"
            :value="draft ?? media.position"
            @input="draft = ($event.target as HTMLInputElement).valueAsNumber"
            @change="send('seek', ($event.target as HTMLInputElement).valueAsNumber)"
          >
          <span>{{ time(media.duration) }}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            title="快进 10 秒"
            aria-label="快进 10 秒"
            @click="send('seek', media.position + 10)"
          >
            <RotateCw class="size-3.5" />
          </Button>
        </div>
      </div>
      <p
        v-else
        class="py-3 text-center text-sm text-muted-foreground"
      >
        当前页面没有正在播放的媒体
      </p>
    </PopoverContent>
  </Popover>
</template>

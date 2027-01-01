import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import PluginShell from './components/plugins/PluginShell.vue'
import PluginLog from './components/plugins/PluginLog.vue'
import HttpDebug from './components/plugins/HttpDebug.vue'
import ProfileSelector from './components/ProfileSelector.vue'
import './styles/globals.css'
// Toaster 的 position: fixed 等定位样式在包内 CSS 中，缺失会导致 toast 进入文档流撑高页面
import 'vue-sonner/style.css'

const pinia = createPinia()
const view = new URLSearchParams(window.location.search).get('view')
const views = new Map<string, import('vue').Component>([
  ['http-debug', HttpDebug],
  ['plugin-shell', PluginShell],
  ['plugin-log', PluginLog],
  ['profile-selector', ProfileSelector]
])
const app = createApp(views.get(view || '') || App).use(pinia)

// 在首次渲染前应用主题，避免闪烁
import { useThemeStore } from './stores/theme'
if (typeof window.api?.on === 'function') {
  useThemeStore()
  app.mount('#app')
} else {
  document.getElementById('app')!.textContent =
    '未加载 SessionBox 桌面接口。请在桌面客户端中打开此页面。若已在客户端中，请重启客户端。'
}

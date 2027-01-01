import { execFileSync } from 'node:child_process'
import { resolve } from 'path'
import { existsSync, copyFileSync, mkdirSync } from 'node:fs'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import vueDevTools from 'vite-plugin-vue-devtools'

// 获取编辑器路径（用于 DevTools 的 "在编辑器中打开" 功能）
function getEditor() {
  const editor = process.env.VUE_EDITOR || 'code'
  if (process.platform === 'win32' && (editor === 'code' || editor === 'vscode')) {
    const possiblePaths = [
      resolve(process.env.USERPROFILE || '', 'AppData/Local/Programs/Microsoft VS Code/bin/code.cmd'),
      resolve('C:/Program Files/Microsoft VS Code/bin/code.cmd'),
      resolve('C:/Program Files (x86)/Microsoft VS Code/bin/code.cmd')
    ]
    for (const p of possiblePaths) {
      if (existsSync(p)) return p
    }
  }
  return editor
}

const isProduction = process.env.NODE_ENV === 'production'

// 自定义插件：在构建后复制 chrome-extension-api.preload.js
function copyChromeExtensionPreload() {
  return {
    name: 'copy-chrome-extension-preload',
    closeBundle() {
      const src = resolve(__dirname, 'node_modules/electron-chrome-extensions/dist/chrome-extension-api.preload.js')
      const destDir = resolve(__dirname, 'out/preload')
      const dest = resolve(destDir, 'chrome-extension-api.preload.js')

      if (existsSync(src)) {
        if (!existsSync(destDir)) {
          mkdirSync(destDir, { recursive: true })
        }
        copyFileSync(src, dest)
        console.log('[copy-chrome-extension-preload] Copied to out/preload/')
      } else {
        console.warn('[copy-chrome-extension-preload] Source not found:', src)
      }
    }
  }
}

export default defineConfig({
  main: {
    plugins: [{
      name: 'system-media-controls',
      writeBundle() {
        if (!['darwin', 'win32'].includes(process.platform)) return
        const cwd = resolve(__dirname, 'native/media')
        try {
          execFileSync('node-gyp', ['rebuild'], { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
          copyFileSync(resolve(cwd, 'build/Release/media.node'), resolve(__dirname, 'out/main/media.node'))
        } catch (error) {
          if (isProduction) throw error
          console.warn('系统媒体控制模块编译失败，仅提供页面内控制', error)
        }
      }
    }],
    build: {
      rollupOptions: {
        output: {
          // 将 MCP 和主进程共用的模块单独打包，避免懒加载时回载 Electron 入口并重复注册协议。
          manualChunks(id) {
            if (id.includes('commonjsHelpers') || id.includes('/ajv/') || id.includes('/zod/') ||
                id.endsWith('/mcp/spaces.ts') || id.endsWith('/services/script-recording.ts') ||
                id.endsWith('/services/recording-links.ts')) {
              return 'mcp-shared'
            }
          }
        },
        input: {
          index: resolve(__dirname, 'electron/main.ts')
        }
      }
    }
  },
  preload: {
    plugins: [copyChromeExtensionPreload()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'preload/index.ts'),
          'user-agent': resolve(__dirname, 'preload/user-agent.ts'),
          'plugin-account-preload': resolve(__dirname, 'preload/plugin-account.ts'),
          'floating-ball-preload': resolve(__dirname, 'electron/floating-ball-preload.ts')
        }
      }
    }
  },
  renderer: {
    root: '.',
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src'),
        'vue': 'vue/dist/vue.esm-bundler.js'
      }
    },
    optimizeDeps: {
      exclude: [
        'electron-chrome-extensions'
      ]
    },
    plugins: [
      vue({
        isProduction: false,
        template: {
          compilerOptions: {
            isCustomElement: (tag) => tag === 'webview'
          }
        }
      }),
      tailwindcss(),
      // 仅开发环境启用 Vue DevTools
      ...(isProduction
        ? []
        : [
            vueDevTools({
              launchEditor: getEditor(),
              componentInspector: {
                // Ctrl+Shift+D 切换组件检查模式
                toggleComboKey: 'control-shift-d'
              }
            })
          ])
    ],
    build: {
      minify: 'esbuild',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'index.html')
        }
      }
    }
  }
})

# FolderTree

文件夹与标签树支持受控展开、搜索、内部排序和外部拖放。参数与事件见 [FolderTree.vue](FolderTree.vue)，节点、拖拽与分支线类型见 [types.ts](types.ts)。

## 用法

```vue
<script setup lang="ts">
import { ref } from 'vue'
import { FolderTree, type FolderTreeNodeData } from '@/components/ui/folder-tree'

const selectedKey = ref<string>()
const nodes: FolderTreeNodeData[] = [
  {
    id: 'design',
    label: '设计灵感',
    color: '#f59e0b', // 分支线颜色
    count: 24,
    open: true,
    children: [
      { id: 'motion', label: 'UI 动效', count: 12, children: [
        { id: 'trans', label: '转场动效', count: 6 },
        { id: 'micro', label: '微交互', count: 7 },
      ]},
      { id: 'color', label: '配色方案', count: 8 },
    ],
  },
  {
    id: 'dev',
    label: '开发资源',
    color: '#3b82f6',
    count: 31,
    children: [
      // icon 支持 http(s) URL（favicon），失败自动回退默认图标
      { id: 'lib', label: '组件库', icon: 'https://www.google.com/s2/favicons?domain=github.com&sz=32', count: 9 },
    ],
  },
]
</script>

<template>
  <FolderTree
    v-model:selected-key="selectedKey"
    show-base-categories
    :nodes="nodes"
    @select="(id) => console.log('select', id)"
  />
</template>
```

## 行为语义（同源组件）

- 有子节点的行：折叠态点击 = 展开 + 选中；展开态点击 = 仅折叠
- 叶子行：点击 = 选中
- chevron 始终显示在行尾（即使无子节点层级也有缩进对齐）
- 搜索期间强制全部展开，关闭搜索框自动清空关键词
- `nodes` 数据更新（如轮询刷新 count）不会重置用户手动折叠/展开状态
- `selectable: false` 的行：点击仅折叠/展开，不触发 select 与 v-model
- chevron 独立响应点击（`@click.stop`），仅折叠子级不影响行选中
- 内部拖拽：目标行上 30% 判 `before`、下 30% 判 `after`、中部判 `inside`（无子节点退化为 `after`），插入线/高亮框反馈由组件内置；`inside` 是否合法由业务在 `@node-drop` 里裁决
- 外部拖放：业务在 `@node-external-dragover` 中 `preventDefault()` 即表示接受，组件对目标行加高亮；dragleave/drop 自动清理

## 实现备注（移植时踩过的坑）

- 动态连线颜色必须走内联 `style`（`stroke` presentation attribute 不支持 `var()`，整层会隐形）
- rAF 防重入守卫在卸载清理时必须归零，否则一次 cancel 之后测量调度死锁，SVG 停留 1×1 空壳

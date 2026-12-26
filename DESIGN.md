# SessionBox 视觉取舍

MiniMax 官网的留白、圆角卡片和柔和阴影是灵感来源。桌面工具栏优先保证高密度操作的可读性，粉色仅作装饰，正文和按钮随主题变化。

[主题变量与动效](src/styles/globals.css)决定实际颜色、半径、阴影和过渡。[组件规则](scripts/contracts/lint.cjs)检查静态品牌色用法，[动效测试](scripts/contracts/motion.test.mjs)验证编译结果。图标切换是否晃动、暗色壁纸上文字是否清晰仍需视觉判断。

import type { WebContents } from 'electron'

const palette = [
  '#8e42e9', '#6769e8', '#47abe1', '#68def3', '#67cae3', '#59aeda', '#419be2', '#5d57ee',
  '#8e41e3', '#c75976', '#d1a036', '#eab748', '#d59531', '#d99c59', '#d875a1', '#b64ad7'
]

// 只移动四条窄边。每边错开四个色阶，平移四倍边长后正好回到起点。
const styles = `
  i {
    --depth: clamp(36px, 6vmin, 72px);
    --fade: #000 0 2px, #000a 3px, #0006 7px, #0003 15px, #0001 65%, transparent;
    position: absolute;
    display: block;
    overflow: hidden;
    animation: breathe 5s ease-in-out infinite;
  }
  i::before { content: ""; position: absolute; top: 0; left: 0; }
  .top, .bottom {
    left: 0; width: 100%; height: var(--depth);
    mask-image: linear-gradient(to bottom, var(--fade));
  }
  .right, .left {
    top: 0; height: 100%; width: var(--depth);
    mask-image: linear-gradient(to left, var(--fade));
  }
  .top { top: 0; }
  .right { right: 0; }
  .bottom { bottom: 0; transform: rotate(180deg); }
  .left { left: 0; transform: rotate(180deg); }
  .top::before, .bottom::before {
    width: 500%; height: 100%;
    background: linear-gradient(to bottom, #fffd, #fff4 1px, transparent 3px),
      linear-gradient(to right, var(--colors));
    animation: flow-x 10s linear infinite;
  }
  .right::before, .left::before {
    width: 100%; height: 500%;
    background: linear-gradient(to left, #fffd, #fff4 1px, transparent 3px),
      linear-gradient(to bottom, var(--colors));
    animation: flow-y 10s linear infinite;
  }
  @keyframes flow-x { to { transform: translateX(-80%); } }
  @keyframes flow-y { to { transform: translateY(-80%); } }
  @keyframes breathe { 0%, 100% { opacity: .62; } 50% { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) {
    i, i::before { animation: none !important; }
  }
`

const mount = `(() => {
  if (globalThis.__sessionBoxGlow?.isConnected || !document.documentElement) return;
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;inset:0!important;contain:strict!important;pointer-events:none!important;z-index:2147483646!important;';
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(${JSON.stringify(styles)});
  root.adoptedStyleSheets = [sheet];
  const colors = ${JSON.stringify(palette)};
  ['top', 'right', 'bottom', 'left'].forEach((side, i) => {
    const edge = document.createElement('i');
    edge.className = side;
    edge.style.setProperty('--colors', Array.from({length: 21}, (_, j) => colors[(4 * i + j) % colors.length]).join(','));
    root.append(edge);
  });
  document.documentElement.append(host);
  globalThis.__sessionBoxGlow = host;
})()`

const unmount = 'globalThis.__sessionBoxGlow?.remove(); delete globalThis.__sessionBoxGlow'

export async function setAgentGlow(wc: WebContents, active: boolean): Promise<void> {
  if (wc.isDestroyed()) return
  try {
    await wc.executeJavaScriptInIsolatedWorld(1027, [{ code: active ? mount : unmount }])
  } catch {
    // 导航或关闭时上下文可能已释放，新文档在 dom-ready 时恢复。
  }
}

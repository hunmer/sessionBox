import { join } from 'node:path'

export function executableCandidates(browser: 'chrome' | 'edge'): string[] {
  if (process.platform === 'darwin') {
    return browser === 'chrome'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
  }
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
      .filter((value): value is string => !!value)
    const suffix = browser === 'chrome'
      ? 'Google/Chrome/Application/chrome.exe'
      : 'Microsoft/Edge/Application/msedge.exe'
    return roots.map((root) => join(root, suffix))
  }
  return browser === 'chrome' ? ['google-chrome', 'google-chrome-stable'] : ['microsoft-edge', 'microsoft-edge-stable']
}

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ToolContext } from '../types'
import { registerBrowserTools } from './browser'
import { registerQueryTools } from './query'
import { registerTabTools } from './tab'
import { registerCdpTools } from './cdp'
import { registerWindowTools } from './window'

export { registerBrowserTools }

export function registerAllTools(server: McpServer, ctx: ToolContext): number {
  let total = registerBrowserTools(server, ctx)
  total += registerQueryTools(server, ctx)
  total += registerTabTools(server, ctx)
  total += registerCdpTools(server, ctx)
  total += registerWindowTools(server, ctx)
  return total
}

/**
 * 创造产物聚合（只读数据源）
 * =========================
 * 把用户在「创造模式」里真正留下的东西收进一处，供输入框的图标条直接展示：
 *   - 自建 Skill：/SKILL/ 下非内置技能，写入后即可被 Agent 加载
 *   - 插件工具：插件页安装并桥接到 Agent 的工具
 *   - MCP 服务：用户添加的连接
 *   - 工具 / 插件草稿：创造模式在 /SANDBOX/ 下产出、尚未集成的产物
 *
 * 强约束：这里只做读取与归类，不执行工具、不写外部系统、不修改任何产物。
 * 归类逻辑在 creation-library.js（纯函数），便于单测直接覆盖。
 */

import path from 'path'
import { getAgentRootDir } from './backend.js'
import { listSkills, BUILTIN_SKILLS } from './skills.js'
import { getBridgedToolNames } from './pluginBridge.js'
import { listMcpServers } from './mcp.js'
import { buildCreationLibrary, listSandboxDrafts } from './creation-library.js'

/** 供 IPC 调用：聚合当前真实创造产物，全程只读 */
export function listCreations() {
  const sandboxDir = path.join(getAgentRootDir(), 'SANDBOX')
  return buildCreationLibrary({
    skills: listSkills(),
    bridgedNames: getBridgedToolNames(),
    mcpServers: listMcpServers(),
    drafts: listSandboxDrafts(sandboxDir),
    builtinIds: BUILTIN_SKILLS
  })
}

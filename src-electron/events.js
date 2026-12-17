export const CONFIG_CHANGED = 'config-changed'
// 备份进度：主进程在 worker 线程打包过程中向渲染进程推送进度
export const BACKUP_PROGRESS = 'backup-progress'
export const CHAT_CHUNK = 'chat-chunk'
export const CHAT_REASONING_CHUNK = 'chat-reasoning-chunk'
export const CHAT_RAG_SOURCES = 'chat-rag-sources'
export const CHAT_DONE = 'chat-done'
// 回答完成后的后续建议提示词（异步生成，失败时不发送）
export const CHAT_SUGGESTIONS = 'chat-suggestions'
export const CHAT_ERROR = 'chat-error'
// 新会话创建完成：通知渲染进程把正在流式输出的临时会话绑定到真实 sessionId
export const CHAT_SESSION_CREATED = 'chat-session-created'
export const SESSION_TITLE_UPDATED = 'session-title-updated'
export const NOTE_AI_CHUNK = 'note-ai-chunk'
export const NOTE_AI_DONE = 'note-ai-done'
export const NOTE_AI_ERROR = 'note-ai-error'
export const NOTE_FIM_RESULT = 'note-fim-result'

// ========== 知识库文件监听事件 ==========
// 当 knowledge/ 目录下的文件/文件夹发生外部变更（新增/删除/重命名）时，
// 由主进程 fileWatcher.js 推送给渲染进程，触发当前视图按需刷新。
export const KB_DIRECTORY_CHANGED = 'kb-directory-changed'

// ========== Agent 相关事件 ==========
// 流式正文/思考分片复用 CHAT_CHUNK / CHAT_REASONING_CHUNK / CHAT_DONE / CHAT_ERROR，
// 这样前端流式渲染逻辑可最大化复用。以下为 Agent 专有事件：
//   - AGENT_TOOL_CALL: 工具调用开始（前端展示工具气泡）
//   - AGENT_TOOL_RESULT: 工具调用结果
//   - AGENT_TOOL_APPROVAL: 触发人机交互审批
export const AGENT_TOOL_CALL = 'agent-tool-call'
export const AGENT_TOOL_RESULT = 'agent-tool-result'
export const AGENT_TOOL_APPROVAL = 'agent-tool-approval'

// ========== 营造（Construction）实时施工事件 ==========
// AI 边产出结构化成果边「施工」：渲染层订阅这些事件，画布随产出实时生长，
// 不再依赖预先生成的完整蓝图 + 定时器回放。
//   - CONSTRUCTION_BEGIN: 一次施工开始（携带 request / 视图定义）
//   - CONSTRUCTION_OP:   增量组件操作（addComponent / setPlan 等），逐条到达逐条画
//   - CONSTRUCTION_DONE: 施工完成
export const CONSTRUCTION_BEGIN = 'construction-begin'
export const CONSTRUCTION_OP = 'construction-op'
export const CONSTRUCTION_DONE = 'construction-done'

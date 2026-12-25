import type { CodexErrorRule } from './model';

/**
 * Ordered error-rule catalog derived from observed Codex 26.x (Store desktop + CLI/shared logs).
 * First matching rule wins. Unmatched WARN entries degrade to noise; unmatched ERROR entries stay real.
 */
export const CODEX_ERROR_RULES: CodexErrorRule[] = [
  // SQLite (CLI / bundled app-server shared logs)
  {
    id: 'sqlite/thread-history-warn',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^codex_app_server_protocol::protocol::thread_history$/,
    matchMessage: /dropping turn-scoped item for unknown turn id/i,
    noise: true,
    category: 'thread',
    title: '忽略未知轮次的历史条目'
  },
  {
    id: 'sqlite/statsig-network',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^statsig_client(::|$)/,
    noise: true,
    category: 'telemetry',
    title: 'Statsig 遥测请求失败',
    cause: '功能开关与遥测上报失败，不影响正常使用。'
  },
  {
    id: 'sqlite/memories-noop',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^codex_memories_write(::|$)/,
    matchMessage: /Phase 2 no changes/i,
    noise: true,
    category: 'storage',
    title: '记忆写入无变更'
  },
  {
    id: 'sqlite/models-refresh-timeout',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^codex_models_manager::manager/,
    matchMessage: /failed to refresh available models.*timed out/i,
    category: 'network',
    title: '模型列表刷新超时',
    cause: 'Codex 无法在超时时间内获取可用模型列表，通常与代理或网络连通性有关。',
    suggestion: '检查系统代理是否已启动，或执行“应用代理并重启 Codex”。'
  },
  {
    id: 'sqlite/mcp-transport-closed',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^rmcp::transport::worker/,
    matchMessage: /Transport channel closed|HandshakeHttpRequest/i,
    category: 'mcp',
    title: 'MCP 传输通道关闭',
    cause: '远程 MCP 握手或连接失败（chatgpt.com/backend-api/ps/mcp）。',
    suggestion: '检查代理与网络后重试；反复出现时在 Codex 中停用异常 MCP。'
  },
  {
    id: 'sqlite/thread-store-conflict',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^codex_core::session(::|$)/,
    matchMessage: /thread-store conflict/i,
    category: 'thread',
    title: '线程存储冲突',
    cause: '同一会话被重复恢复，或线程状态库正被其它进程占用。',
    suggestion: '重启 Codex 后重试；避免同时运行多个 Codex/CLI 实例。'
  },
  {
    id: 'sqlite/thread-resume-failed',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^codex_core::session(::|$)/,
    matchMessage: /thread\/resume|Failed to create session|failed to initialize thread persistence/i,
    category: 'thread',
    title: '恢复会话失败',
    cause: 'Codex 无法恢复或初始化该会话。',
    suggestion: '重启 Codex 后重试；仍失败时新建会话。'
  },
  {
    id: 'sqlite/tool-router',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^codex_core::tools::router/,
    category: 'tool',
    title: '工具调用失败',
    cause: '工具执行或回调过程中返回错误。',
    suggestion: '展开原始日志确认失败的命令或工具后重试。'
  },
  {
    id: 'sqlite/plugin-catalog-failed',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^codex_core_plugins::manager/,
    matchMessage: /failed to refresh remote installed plugins cache/i,
    elevateWarn: true,
    category: 'network',
    title: '远程插件目录刷新失败',
    cause: '无法从 chatgpt.com 拉取已安装插件目录，插件列表可能停留在本地缓存。',
    suggestion: '检查系统代理与网络后重启 Codex。'
  },
  {
    id: 'sqlite/responses-retry',
    groupBy: 'rule',
    source: 'sqlite',
    matchTarget: /^codex_core::responses_retry/,
    elevateWarn: true,
    category: 'network',
    title: '模型响应重试',
    cause: '模型请求失败后自动重试，通常与网络波动或代理有关。',
    suggestion: '检查系统代理与网络；频繁重试时执行“应用代理并重启 Codex”。'
  },
  {
    id: 'sqlite/responses-websocket-connect',
    source: 'sqlite',
    matchTarget: /^codex_api::endpoint::responses_websocket/,
    matchMessage: /failed to connect to Responses WebSocket|stream connection failed|tls handshake eof|error sending request for url/i,
    groupBy: 'rule',
    category: 'network',
    title: 'Responses WebSocket 连接失败',
    cause: '模型流式通道（WebSocket）连接失败，通常与代理或网络连通性有关。',
    suggestion: '检查系统代理与网络；必要时执行“应用代理并重启 Codex”。'
  },
  {
    id: 'sqlite/realtime-voice',
    source: 'sqlite',
    matchTarget: /realtime/i,
    matchMessage: /failed to start realtime conversation|stream disconnected before completion|Failed to start realtime/i,
    groupBy: 'rule',
    category: 'network',
    title: '实时语音连接失败',
    cause: '实时语音依赖 WebRTC（UDP）与 sideband WebSocket，HTTP 代理无法承载媒体链路。',
    suggestion: '使用 TUN/全局代理，并确认系统代理绕过列表未包含 OpenAI 域名。'
  },
  // Electron desktop shell text logs
  {
    id: 'text/resize-observer',
    groupBy: 'rule',
    source: 'text',
    matchMessage: /ResizeObserver loop completed with undelivered notifications/i,
    noise: true,
    category: 'ui',
    title: '界面尺寸观察循环'
  },
  {
    id: 'text/app-server-connection-error',
    groupBy: 'rule',
    source: 'text',
    matchMessage: /app_server_connection\.(websocket_error|connection_failed_before_ready|reconnect_failed)/i,
    category: 'network',
    title: 'Codex 远程连接中断',
    cause: '桌面端与 Codex 后端的 durable WebSocket 连接失败。',
    suggestion: '检查系统代理是否作用于 Codex，或执行“应用代理并重启 Codex”。'
  },
  {
    id: 'text/wsl-distro',
    groupBy: 'rule',
    source: 'text',
    matchMessage: /error retrieving eligible distro/i,
    category: 'environment',
    title: 'WSL 发行版检测失败',
    cause: '桌面端无法枚举可用的 WSL 发行版。',
    suggestion: '未使用 WSL 可忽略；否则运行 wsl --status 检查。'
  }
];

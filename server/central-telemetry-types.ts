/**
 * 行类型契约（纯类型，无运行时依赖）：中心对话归档 / run 打标的写入方
 * （central-telemetry-store / central-run-telemetry-store）与无直连库形态的
 * HTTP 上报客户端（central-telemetry-http-client）共用。上报客户端只认这两份
 * 行类型，不必反向 import 两个 store。
 */
import type { StudioDeploymentEnvironment } from '../shared/studio-observability.js';

export type ConversationTurnCentralRow = {
  source_id?: string | null;
  recorded_at: string;
  sso_user_name: string | null;
  user_message: string;
  assistant_message: string;
  tools_used: string[];
  channel: string;
  outcome: string;
  error_detail: string | null;
  /** 稳定会话 id + SSO 用户 id(账号级同步/对话恢复的隔离键;可空,老行/未登录不参与隔离)。 */
  session_id?: string | null;
  sso_user_id?: string | null;
  /** 本轮权威 Run id；旧归档可空，不通过会话或时间窗回填。 */
  run_id?: string | null;
  /** 仅供传输兼容；写入时以本进程解析的环境为准。 */
  environment?: StudioDeploymentEnvironment | null;
  /** 来源形态:web-cloud / desktop / miniapp / web-self-host / local-dev。缺省按本进程部署形态兜底。 */
  client_type?: string | null;
  app_version?: string | null;
};

export type AgentRunRecordCentralRow = {
  source_id?: string | null;
  run_id: string;
  sso_user_id: string | null;
  device_id: string | null;
  device_model: string | null;
  channel: string;
  outcome: string;
  error_category: string | null;
  error_detail: string | null;
  tool_sequence: string[];
  tool_call_count: number;
  started_at: string;
  completed_at: string;
  elapsed_ms: number;
  first_event_ms?: number | null;
  first_text_ms?: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  model: string | null;
  retry_count?: number;
  /** RDK Studio 客户端会话 id；仅用于运营权限下精确关联对话归档。 */
  session_id?: string | null;
  /** 仅传输本轮失败工具名（可重复表示失败次数）；不含参数、结果或错误正文。 */
  failed_tool_sequence?: string[];
  /** 低敏失败类别；不传工具参数、命令、结果或原始错误正文。 */
  failed_tool_events?: Array<{
    toolName: string;
    category: string;
    toolCallId?: string | null;
    attempt?: number;
    code?: string | null;
    detail?: string;
  }>;
  /** 来源形态:web-cloud / desktop / miniapp / web-self-host / local-dev。缺省按本进程部署形态兜底。 */
  client_type?: string | null;
  app_version?: string | null;
};

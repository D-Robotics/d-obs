/**
 * Camera AI MCP 的服务器侧暂停开关。
 *
 * 线上曾以手改编译产物的方式暂停相机 MCP（MCP 入口返回 503、通用平台 MCP 隐藏并
 * 拒绝相关操作，REST 工作台照常），该状态只存在于发布目录，下一次发布即被覆盖。
 * 这里把同一语义收敛为一个受版本控制的部署开关：RDK_CAMERA_MCP_PAUSED=1。
 * 恢复由部署方显式移除该变量，不随代码发布自动改变。
 */
import { VISION_WORKSHOP_API } from './vision-workshop-operations.js';

export const CAMERA_MCP_PAUSED_ERROR = 'vision_workshop_mcp_paused';

export function cameraMcpPaused(): boolean {
  const value = String(process.env.RDK_CAMERA_MCP_PAUSED ?? '').trim().toLowerCase();
  return value === '1' || value === 'true';
}

/** operationId 形如 `GET /api/ops/observability/vision-workshop/...`。 */
export function isCameraMcpOperationPaused(operationId: string): boolean {
  if (!cameraMcpPaused()) return false;
  const route = operationId.slice(operationId.indexOf(' ') + 1);
  return route === VISION_WORKSHOP_API || route.startsWith(`${VISION_WORKSHOP_API}/`);
}

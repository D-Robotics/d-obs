/**
 * Registered platform-operation contract (pure types, no runtime dependencies).
 *
 * Shared by the operation registry / dispatcher (`platform-operations.ts`) and
 * the failure observer (`rsi-failure-observer.ts`), so the observer can type the
 * receipts it sees without importing the dispatcher that calls back into it.
 */
export type PlatformOperation = {
  id: string;
  description: string;
  group: string;
  method: string;
  path: string;
  mutating: boolean;
  tenantAccessible: boolean;
  parameters: { params: Record<string, string>; query: Record<string, string>; body: Record<string, string> };
};
export type PlatformOperationResult = { ok: boolean; status: number; data: unknown };

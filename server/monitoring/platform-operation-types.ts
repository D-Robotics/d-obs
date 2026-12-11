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

/**
 * Reviewed capability declaration attached to each published HTTP operation.
 * Lives here so every domain's `*-operations.ts` can type its declarations
 * without importing the aggregate catalog that imports them back.
 */
export type PlatformOperationMetadata = {
  /** Capability visibility only; the HTTP handler still enforces tenant authorization. */
  tenantAccessible: boolean;
  group: string;
  description: string;
  query?: Record<string, string>;
  body?: Record<string, string>;
};

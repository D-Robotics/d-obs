export const SAMPLE_SCHEMA: { name: string; encoding: string; schema: Record<string, unknown> };
export const SNAPSHOT_SCHEMA: { name: string; encoding: string; schema: Record<string, unknown> };
export function buildMcap(packet: unknown, options?: { profile?: string; library?: string }): Uint8Array;
export function readMcap(buffer: Uint8Array): {
  schemas: Array<{ id: number; name: string; encoding: string; data: Uint8Array }>;
  channels: Array<{ id: number; schemaId: number; topic: string; encoding: string; metadata: Record<string, string> }>;
  messages: Array<{ channelId: number; sequence: number; logTime: bigint; publishTime: bigint; data: Uint8Array }>;
  metadata: Record<string, Record<string, string>>;
};

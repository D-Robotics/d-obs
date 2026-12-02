import type { GatewayTraffic } from './gateway-audit-traffic.js';

/** Bounded operational facts shared by notification cards and historical alert details. */
export interface AlertEvidenceGroup {
  accountId: string | null;
  appVersion: string | null;
  clientType: string | null;
  module: string;
  failureCount: number;
  runCount: number;
}

export interface AlertEvidenceSample {
  eventId: string;
  occurredAt: string;
  accountId: string | null;
  appVersion: string | null;
  clientType: string | null;
  module: string;
  toolName: string | null;
  failureCategory: string | null;
  failureDetail: string | null;
}

export interface AlertMetricPoint {
  t: string;
  v: number;
}

export interface AlertMetricSnapshot {
  title: string;
  unit: string;
  windowLabel: string;
  source: string;
  points: AlertMetricPoint[];
  threshold?: number;
  criticalThreshold?: number;
  lowerIsWorse?: boolean;
  seriesLabel?: string;
  /** Optional PromQL expression for direct jump into #signals/promql. */
  promql?: string;
  /** Optional OTLP metric name for direct jump into #signals/metrics. */
  metric?: string;
  /** Preferred interactive chart window (snapped to 60/240/1440/10080 minutes). */
  windowMinutes?: number;
}

export interface AlertEvidence {
  /** An older window can be reconstructed only from retained original records. */
  source?: 'evaluation' | 'historical-reconstruction';
  capturedAt?: string;
  windowStart: string;
  windowEnd: string;
  eventCount: number;
  runCount: number;
  totalGroups: number;
  groups: AlertEvidenceGroup[];
  samples: AlertEvidenceSample[];
  gatewayTraffic?: GatewayTraffic;
  metricSnapshot?: AlertMetricSnapshot;
  /** Infrastructure rules have no account/client dimension. */
  applicability: 'business' | 'infrastructure';
}

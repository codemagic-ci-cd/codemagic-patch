// Adapted from codemagic-ci-cd/codemagic-patch@b41c6f556e13346ff9b666eb82490900672f1dd9
// client/src/events.ts (Apache-2.0). Changes from upstream, documented in
// specs/UPSTREAM-DIVERGENCE.md:
// 1. `NativeCodemagicPatch.enqueueMetricEvent(json)` (bare string arg) ->
//    `CodemagicPatch.enqueueMetricEvent({ eventJson: json })` (this package's
//    object-wrapped native contract, ../nativeCodemagicPatch).
// 2. `platform: "react-native"` -> `platform: "capacitor"`.

import CodemagicPatch from '../nativeCodemagicPatch';

import { nowIso, nowMs, state } from './runtime';
import type { MetricsEvent, RuntimePackage } from './types';
import { isRetryableDownloadError, networkFailurePayload } from './failurePayload';

const ACTIVE_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Every event names its deployment: the check's key, or the package's. */
type MetricEventFields = Omit<MetricsEvent, 'name' | 'at' | 'deploymentKey'> & {
  deploymentKey: string;
};

function createMetricEvent(name: string, fields: MetricEventFields): MetricsEvent {
  return {
    name,
    at: nowIso(),
    ...fields,
  };
}

function serializeMetricEvent(event: MetricsEvent, retryableDownload = false): string {
  const attributes: Record<string, string> = {};
  const binaryVersion = event.binaryVersion !== undefined ? event.binaryVersion : state.binaryVersion;
  const runningPackageHash =
    event.runningPackageHash !== undefined ? event.runningPackageHash : (state.runningPackage?.packageHash ?? null);

  if (event.deliveryType) attributes.delivery_type = event.deliveryType;
  if (event.status) attributes.status = event.status;
  if (event.reason) attributes.reason = event.reason;
  if (event.failureSubtype) attributes.failure_subtype = event.failureSubtype;
  // PROTOCOL.md carries the payload as a JSON *string* so `attributes` stays a
  // flat string map across every native bridge.
  if (event.payload) attributes.payload = JSON.stringify(event.payload);

  return JSON.stringify({
    ...(retryableDownload ? { retryable_download: true } : {}),
    event_id: `${event.name}-${event.at.replace(/[^A-Za-z0-9._-]/g, '_')}-${Math.random().toString(16).slice(2)}`,
    event_name: event.name,
    emitted_at: event.at,
    device_id: state.deviceId,
    deployment_key: event.deploymentKey ?? '',
    binary_version: binaryVersion,
    running_package_hash: runningPackageHash,
    target_package_hash: event.packageHash ?? null,
    platform: 'capacitor',
    attributes,
  });
}

export async function enqueueMetricEvent(event: MetricsEvent, retryableDownload = false): Promise<void> {
  try {
    await CodemagicPatch.enqueueMetricEvent({ eventJson: serializeMetricEvent(event, retryableDownload) });
  } catch {
    // Metrics are observability only; enqueue failures must not affect SDK flow.
  }
}

export async function recordEvent(
  name: string,
  fields: MetricEventFields,
  retryableDownload = false,
): Promise<MetricsEvent> {
  const event = createMetricEvent(name, fields);

  await enqueueMetricEvent(event, retryableDownload);
  state.events.push(event);
  return event;
}

export function recordDownloadFailure(
  fields: Pick<MetricEventFields, 'packageHash' | 'deploymentKey' | 'deliveryType'>,
  error: unknown,
): Promise<MetricsEvent> {
  return recordEvent(
    'Failed',
    {
      ...fields,
      status: 'download',
      reason: 'network',
      payload: networkFailurePayload(error),
    },
    isRetryableDownloadError(error),
  );
}

export function packageMetricFields(
  runtimePackage: RuntimePackage,
): Pick<MetricEventFields, 'binaryVersion' | 'deploymentKey' | 'packageHash' | 'runningPackageHash'> {
  return {
    packageHash: runtimePackage.packageHash,
    deploymentKey: runtimePackage.deploymentKey,
    binaryVersion: runtimePackage.binaryVersion,
    runningPackageHash: runtimePackage.packageHash,
  };
}

export function shouldEmitActive(runtimePackage: RuntimePackage): boolean {
  if (!runtimePackage.lastActiveReportedAt) {
    return true;
  }

  return nowMs() - Date.parse(runtimePackage.lastActiveReportedAt) >= ACTIVE_DEDUPE_WINDOW_MS;
}

export async function emitActiveIfDue(runtimePackage: RuntimePackage): Promise<void> {
  if (!shouldEmitActive(runtimePackage)) {
    return;
  }

  const event = await recordEvent('Active', {
    ...packageMetricFields(runtimePackage),
  });
  runtimePackage.lastActiveReportedAt = event.at;
}

export { createMetricEvent, serializeMetricEvent };

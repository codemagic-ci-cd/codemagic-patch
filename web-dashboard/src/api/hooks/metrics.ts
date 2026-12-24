import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";

import { authenticatedRequest } from "../client";
import { HttpProblemError } from "../problem";
import {
  fromDeploymentTimeseriesWire,
  fromFailureCodesWire,
  fromFailureDistributionWire,
  fromFailureEventsWire,
  fromMonthlyActiveDevicesWire,
  fromReleaseMetricsRowWire,
  fromReleaseMetricsWireResponse,
  type DeploymentMetricsWireResponse,
  type DeploymentTimeseriesWireResponse,
  type FailureCodesWireResponse,
  type FailureDistributionWireResponse,
  type FailureEventsWireResponse,
  type MonthlyActiveDevicesWire,
  type ReleaseMetricsWireResponse,
} from "../wire";
import {
  binaryVersionFilterParams,
  binaryVersionFilterValue,
  type BinaryVersionFilter,
} from "../../model/binaryVersionFilter";
import type { FailureEventPage } from "../../model/metrics";

export interface DeploymentMetricsParams {
  limit?: number;
  offset?: number;
}

export const metricsKeys = {
  all: ["metrics"] as const,
  deployment: (deploymentId: string, params: DeploymentMetricsParams) =>
    [...metricsKeys.all, "deployment", deploymentId, params] as const,
  failureCodes: (kind: string, id: string, reason: string) =>
    [...metricsKeys.all, kind, id, "failures", reason] as const,
  failureDistribution: (
    kind: string,
    id: string,
    reason: string,
    code: string | null,
  ) =>
    [...metricsKeys.all, kind, id, "failures", reason, "distribution", code] as const,
  failureEvents: (kind: string, id: string, reason: string, code: string | null) =>
    [...metricsKeys.all, kind, id, "failures", reason, "events", code] as const,
  monthlyActiveDevices: (deploymentId: string) =>
    [...metricsKeys.all, "deployment", deploymentId, "monthly-active-devices"] as const,
  release: (releaseId: string) => [...metricsKeys.all, "release", releaseId] as const,
  timeseries: (
    deploymentId: string,
    rangeDays: number | "default" = "default",
    binaryVersion: BinaryVersionFilter | null = null,
  ) =>
    [
      ...metricsKeys.all,
      "timeseries",
      deploymentId,
      rangeDays,
      binaryVersion === null ? null : binaryVersionFilterValue(binaryVersion),
    ] as const,
};

export function useDeploymentMetrics(
  deploymentId: string,
  { limit, offset }: DeploymentMetricsParams = {},
) {
  return useQuery({
    queryKey: metricsKeys.deployment(deploymentId, { limit, offset }),
    queryFn: ({ signal }) =>
      authenticatedRequest<DeploymentMetricsWireResponse>({
        method: "GET",
        path: `/metrics/deployments/${encodeURIComponent(deploymentId)}${searchString(
          { limit, offset },
        )}`,
        signal,
      }).then((response) => ({
        pagination: response.pagination,
        releases: response.releases.map(fromReleaseMetricsRowWire),
      })),
  });
}

/** Omitting rangeDays selects the server's default window. */
export function useDeploymentTimeseries(
  deploymentId: string,
  {
    binaryVersion = null,
    rangeDays,
  }: { binaryVersion?: BinaryVersionFilter | null; rangeDays?: number } = {},
) {
  return useQuery({
    queryKey: metricsKeys.timeseries(
      deploymentId,
      rangeDays ?? "default",
      binaryVersion,
    ),
    queryFn: ({ signal }) =>
      fetchDeploymentTimeseries(deploymentId, rangeDays, binaryVersion, signal),
    placeholderData: keepPreviousData,
  });
}

function fetchDeploymentTimeseries(
  deploymentId: string,
  rangeDays: number | undefined,
  binaryVersion: BinaryVersionFilter | null,
  signal?: AbortSignal,
) {
  const params: Record<string, string | number | undefined> = {
    ...binaryVersionFilterParams(binaryVersion),
  };
  if (rangeDays !== undefined) {
    const to = new Date();
    params.from = new Date(
      to.getTime() - rangeDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    params.to = to.toISOString();
  }
  return authenticatedRequest<DeploymentTimeseriesWireResponse>({
    method: "GET",
    path: `/metrics/deployments/${encodeURIComponent(deploymentId)}/timeseries${searchString(
      params,
    )}`,
    signal,
  }).then(fromDeploymentTimeseriesWire);
}

export function useReleaseMetrics(releaseId: string) {
  return useQuery({
    queryKey: metricsKeys.release(releaseId),
    queryFn: ({ signal }) =>
      authenticatedRequest<ReleaseMetricsWireResponse>({
        method: "GET",
        path: `/metrics/releases/${encodeURIComponent(releaseId)}`,
        signal,
      }).then(fromReleaseMetricsWireResponse),
  });
}

/** Raw events per keyset page; the deep list, so it pages in smaller bites. */
const FAILURE_EVENT_PAGE_SIZE = 25;

/** Which resource a failure drill-down is scoped to. */
export interface FailureScope {
  id: string;
  kind: "deployment" | "release";
}

/** The set of failure codes is bounded, so one page covers every code. */
export function useFailureCodes(scope: FailureScope, reason: string | null) {
  const base = scope.kind === "deployment" ? "deployments" : "releases";

  return useQuery({
    enabled: reason !== null,
    queryKey: metricsKeys.failureCodes(scope.kind, scope.id, reason ?? ""),
    queryFn: ({ signal }) =>
      authenticatedRequest<FailureCodesWireResponse>({
        method: "GET",
        path: `/metrics/${base}/${encodeURIComponent(scope.id)}/failures${searchString(
          { reason: reason ?? "" },
        )}`,
        signal,
      }).then(fromFailureCodesWire),
  });
}

/**
 * The distribution covers the entire bucket, independent of pagination. Omit code for
 * failures without one.
 */
export function useFailureDistribution(
  scope: FailureScope,
  reason: string,
  code: string | null,
) {
  const base = scope.kind === "deployment" ? "deployments" : "releases";

  return useQuery({
    queryKey: metricsKeys.failureDistribution(
      scope.kind,
      scope.id,
      reason,
      code,
    ),
    queryFn: ({ signal }) =>
      authenticatedRequest<FailureDistributionWireResponse>({
        method: "GET",
        path: `/metrics/${base}/${encodeURIComponent(scope.id)}/failures/distribution${searchString(
          { code: code ?? undefined, reason },
        )}`,
        signal,
      }).then(fromFailureDistributionWire),
  });
}

/** Use a cursor so new events cannot shift page boundaries while the feed is open. */
export function useFailureEvents(
  scope: FailureScope,
  reason: string,
  code: string | null,
) {
  const base = scope.kind === "deployment" ? "deployments" : "releases";

  return useInfiniteQuery({
    queryKey: metricsKeys.failureEvents(scope.kind, scope.id, reason, code),
    queryFn: ({ pageParam, signal }) =>
      authenticatedRequest<FailureEventsWireResponse>({
        method: "GET",
        path: `/metrics/${base}/${encodeURIComponent(scope.id)}/failures/events${searchString(
          {
            code: code ?? undefined,
            cursor: pageParam ?? undefined,
            limit: FAILURE_EVENT_PAGE_SIZE,
            reason,
          },
        )}`,
        signal,
      }).then(fromFailureEventsWire),
    initialPageParam: null as string | null,
    getNextPageParam: nextEventCursor,
  });
}

/** The server's own cursor, or undefined once it stops issuing one. */
function nextEventCursor(lastPage: FailureEventPage): string | undefined {
  return lastPage.nextCursor ?? undefined;
}

/**
 * A 501 is this server saying it does not offer the figure at all. A 404 with no
 * problem type is a server older than the route; the route's own not-found has
 * one.
 */
export function isMonthlyActiveDevicesUnavailable(error: unknown): boolean {
  return (
    error instanceof HttpProblemError &&
    (error.status === 501 || (error.status === 404 && error.typeSuffix === null))
  );
}

/**
 * `GET /v1/metrics/deployments/:deploymentId/monthly-active-devices`
 * (`release.view`) — estimated active devices per UTC calendar month, newest
 * first. A server without the figure hides the section; see
 * `isMonthlyActiveDevicesUnavailable`. Coverage logic lives in
 * model/monthlyActiveDevices.ts.
 */
export function useMonthlyActiveDevices(deploymentId: string) {
  return useQuery({
    queryKey: metricsKeys.monthlyActiveDevices(deploymentId),
    queryFn: ({ signal }) =>
      authenticatedRequest<MonthlyActiveDevicesWire>({
        method: "GET",
        path: `/metrics/deployments/${encodeURIComponent(deploymentId)}/monthly-active-devices`,
        signal,
      }).then(fromMonthlyActiveDevicesWire),
  });
}

/** Serializes defined params only; returns "" when nothing is set. */
function searchString(
  params: Record<string, string | number | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      search.set(key, String(value));
    }
  }
  const text = search.toString();
  return text.length === 0 ? "" : `?${text}`;
}

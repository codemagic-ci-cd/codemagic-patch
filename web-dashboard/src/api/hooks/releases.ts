// TanStack Query bindings for the release lifecycle endpoints.
// Conventions as established in teams.ts. Release envelopes carry more
// than one meaningful field (`{ release, job }`, `{ releases, pagination }`),
// so they are returned as-is per that convention — job-terminal logic lives
// in model/release.ts.
// List design: `useInfiniteQuery` over offset pages — the offset IS the
// pageParam, so the "Load more" table calls fetchNextPage()
// and invalidation refetches every loaded page in order.
// Lifecycle mutations are NOT optimistic (the worker job is asynchronous —
// the UI reconciles via refetch/poll, optimistic vs async); they
// invalidate the affected deployment's list + the release detail key.

import {
  artifactToReleaseForm,
  releaseFormPoliciesFromUploadPolicy,
  type Artifact,
  type ReleaseSafetyPolicy,
  type UploadPolicy,
} from "@codemagic/patch-shared";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";

import {
  binaryVersionFilterParams,
  binaryVersionFilterValue,
  type BinaryVersionFilter,
} from "../../model/binaryVersionFilter";
import {
  isTerminalJobStatus,
  releaseStatusNeedsHistoryPoll,
} from "../../model/release";
import {
  authenticatedMultipartRequest,
  authenticatedRequest,
  createIdempotencyKey,
} from "../client";
import type {
  DeploymentRollbackBody,
  ReleasePatchBody,
  ReleasePromoteBody,
  ReleasesListResponse,
  ReleasePatchResponse,
} from "../types";
import {
  fromReleaseLifecycleWireResponse,
  fromReleasePatchWireResponse,
  fromReleaseReadWireResponse,
  fromReleasesListWireResponse,
  type ReleaseLifecycleWireResponse,
  type ReleasePatchWireResponse,
  type ReleaseReadWireResponse,
  type ReleasesListWireResponse,
} from "../wire";

/** Server default page size (`limit` accepts 1–100). */
export const RELEASE_LIST_PAGE_SIZE = 50;
/** Job-panel / history-table poll cadence (a few seconds). */
export const RELEASE_POLL_INTERVAL_MS = 3_000;
/**
 * Only the newest few history rows decide whether the list keeps polling —
 * older releases are unlikely to leave `uploaded` / `processing`.
 */
export const RELEASE_HISTORY_POLL_HEAD = 6;

export interface ReleaseListParams {
  /** `binaryVersionFilterValue` of the filter, or null for every release. */
  binaryVersion: string | null;
  includeMetrics: boolean;
  limit: number;
}

/** Query keys for the releases domain, lists scoped by owning deployment. */
export const releaseKeys = {
  all: ["releases"] as const,
  /** Prefix over every deployment's history — fallback invalidation target. */
  lists: () => [...releaseKeys.all, "list"] as const,
  /** Prefix over every page-size/include variant of one deployment's history. */
  deploymentList: (deploymentId: string) =>
    [...releaseKeys.lists(), deploymentId] as const,
  list: (deploymentId: string, params: ReleaseListParams) =>
    [...releaseKeys.deploymentList(deploymentId), params] as const,
  detail: (releaseId: string) => [...releaseKeys.all, "detail", releaseId] as const,
};

/** Query keys for the binary version registry, co-located to keep invalidation acyclic. */
export const binaryVersionKeys = {
  all: ["binary-versions"] as const,
  list: (deploymentId: string) =>
    [...binaryVersionKeys.all, "list", deploymentId] as const,
};

export interface UseReleasesOptions {
  /** Page size, 1–100 (server default 50). */
  limit?: number;
  /** Append `include=metrics` so rows carry counters (default true — the history table needs them). */
  includeMetrics?: boolean;
  /** Only releases whose explicit or resolved targets match (default: all). */
  binaryVersion?: BinaryVersionFilter | null;
  /**
   * Auto-poll (~3s) while any of the newest
   * {@link RELEASE_HISTORY_POLL_HEAD} rows is still `uploaded` /
   * `processing` (deployment history waiting for Published).
   */
  poll?: boolean;
}

/**
 * `GET /v1/deployments/:deploymentId/releases?include=metrics&limit&offset`
 * (plus `binary_version` / `binary_version_prefix` when filtered)
 * (`release.view`) → pages of `{ releases: [{ release, job, metrics? }],
 * pagination }`.
 *
 * Infinite query: `offset` is managed internally as the pageParam (starts at
 * 0, advances by the rows actually received); render `data.pages` flattened
 * and wire "Load more" to `fetchNextPage()`/`hasNextPage`.
 */
export function useReleases(
  deploymentId: string,
  {
    limit = RELEASE_LIST_PAGE_SIZE,
    includeMetrics = true,
    binaryVersion = null,
    poll = false,
  }: UseReleasesOptions = {},
) {
  return useInfiniteQuery({
    queryKey: releaseKeys.list(deploymentId, {
      binaryVersion:
        binaryVersion === null ? null : binaryVersionFilterValue(binaryVersion),
      includeMetrics,
      limit,
    }),
    queryFn: ({ pageParam, signal }) =>
      authenticatedRequest<ReleasesListWireResponse>({
        method: "GET",
        path: `/deployments/${encodeURIComponent(deploymentId)}/releases${searchString(
          {
            ...binaryVersionFilterParams(binaryVersion),
            include: includeMetrics ? "metrics" : undefined,
            limit,
            offset: pageParam,
          },
        )}`,
        signal,
      }).then(fromReleasesListWireResponse),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
    refetchInterval: poll
      ? (query) => {
          // Stop on error so a persistent 403/5xx does not bypass the
          // queryClient retry budget; Retry restarts the fetch.
          if (query.state.error != null) {
            return false;
          }
          const pages = query.state.data?.pages;
          if (pages === undefined) {
            return RELEASE_POLL_INTERVAL_MS;
          }
          return releaseHistoryNeedsPoll(pages)
            ? RELEASE_POLL_INTERVAL_MS
            : false;
        }
      : false,
  });
}

/** True when the newest history head still has an unsettled release status. */
export function releaseHistoryNeedsPoll(
  pages: readonly ReleasesListResponse[],
): boolean {
  const head: ReleasesListResponse["releases"] = [];
  for (const page of pages) {
    for (const entry of page.releases) {
      head.push(entry);
      if (head.length >= RELEASE_HISTORY_POLL_HEAD) {
        break;
      }
    }
    if (head.length >= RELEASE_HISTORY_POLL_HEAD) {
      break;
    }
  }
  return head.some((entry) =>
    releaseStatusNeedsHistoryPoll(entry.release.status),
  );
}

/** Next offset = rows loaded so far; undefined (no further page) once `total` is reached. */
function nextOffset(lastPage: ReleasesListResponse): number | undefined {
  const loaded = lastPage.pagination.offset + lastPage.releases.length;
  return lastPage.releases.length > 0 && loaded < lastPage.pagination.total
    ? loaded
    : undefined;
}

export interface UseReleaseOptions {
  /**
   * Auto-poll (~3s) until the worker job is terminal — `succeeded`, `failed`,
   * and `dead_letter` ARE terminal (model/release.ts), so polling always
   * stops; a job-less release stops immediately.
   */
  poll?: boolean;
}

/** `GET /v1/releases/:releaseId` (`release.view`) → `{ release, job }`. */
export function useRelease(
  releaseId: string,
  { poll = false }: UseReleaseOptions = {},
) {
  return useQuery({
    queryKey: releaseKeys.detail(releaseId),
    queryFn: ({ signal }) =>
      authenticatedRequest<ReleaseReadWireResponse>({
        method: "GET",
        path: `/releases/${encodeURIComponent(releaseId)}`,
        signal,
      }).then(fromReleaseReadWireResponse),
    refetchInterval: poll
      ? (query) => {
          if (query.state.error != null) {
            return false;
          }
          const data = query.state.data;
          if (data === undefined) {
            return RELEASE_POLL_INTERVAL_MS;
          }
          if (data.job === null || isTerminalJobStatus(data.job.status)) {
            return false;
          }
          return RELEASE_POLL_INTERVAL_MS;
        }
      : false,
  });
}

/** Metadata patch — `status` is excluded at the type level (the status action owns it). */
export type ReleaseMetadataPatch = Omit<ReleasePatchBody, "status">;

export interface PatchReleaseMetadataVariables {
  releaseId: string;
  body: ReleaseMetadataPatch;
}

/**
 * `PATCH /v1/releases/:releaseId` with metadata fields only
 * (`release.deploy`: `rollout_percentage` increase-only / `is_mandatory` /
 * `release_notes` / `target_binary_version` — never combined with `status`).
 * Resolves `undefined` when the server answers 204 (empty/no-op patch).
 */
export function usePatchReleaseMetadata() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ releaseId, body }: PatchReleaseMetadataVariables) =>
      authenticatedRequest<ReleasePatchWireResponse | undefined>({
        method: "PATCH",
        path: `/releases/${encodeURIComponent(releaseId)}`,
        body: body satisfies ReleasePatchBody,
      }).then((response) =>
        response === undefined ? undefined : fromReleasePatchWireResponse(response),
      ),
    onSuccess: (data, { releaseId }) =>
      invalidatePatchedRelease(queryClient, releaseId, data),
  });
}

export interface PatchReleaseStatusVariables {
  releaseId: string;
  /** Sent ALONE — combining it with edits → 400 `status-transition-conflict`. */
  status: "disabled" | "published";
}

/** `PATCH /v1/releases/:releaseId { status }` — the dedicated disable/enable action (`release.deploy`). */
export function usePatchReleaseStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ releaseId, status }: PatchReleaseStatusVariables) =>
      authenticatedRequest<ReleasePatchWireResponse | undefined>({
        method: "PATCH",
        path: `/releases/${encodeURIComponent(releaseId)}`,
        body: { status } satisfies ReleasePatchBody,
      }).then((response) =>
        response === undefined ? undefined : fromReleasePatchWireResponse(response),
      ),
    onSuccess: (data, { releaseId }) =>
      invalidatePatchedRelease(queryClient, releaseId, data),
  });
}

export interface CreateReleaseFromArtifactVariables {
  deploymentId: string;
  /** Parsed `.cmpatch` (descriptor + verbatim bundle + optional sourcemap). */
  artifact: Artifact;
  /** Upload policy, seeded from the artifact's defaults and edited in the form. */
  policy: UploadPolicy;
  safetyPolicy: ReleaseSafetyPolicy;
}

/**
 * `POST /v1/deployments/:deploymentId/releases` as multipart (`release.deploy`),
 * uploading a parsed `.cmpatch` artifact: the bundle (and any signature) go up
 * verbatim via {@link artifactToReleaseForm} — the same body the CLI sends, so
 * the server/worker pipeline is untouched. Returns 201 `{ release, job }`.
 */
export function useCreateReleaseFromArtifact() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      deploymentId,
      artifact,
      policy,
      safetyPolicy,
    }: CreateReleaseFromArtifactVariables) => {
      const { uploadSettings } = releaseFormPoliciesFromUploadPolicy(policy);
      return authenticatedMultipartRequest<ReleaseLifecycleWireResponse>({
        method: "POST",
        path: `/deployments/${encodeURIComponent(deploymentId)}/releases`,
        body: artifactToReleaseForm(artifact, uploadSettings, safetyPolicy),
        idempotencyKey: createIdempotencyKey(),
      }).then(fromReleaseLifecycleWireResponse);
    },
    onSuccess: async (_data, { deploymentId }) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: releaseKeys.deploymentList(deploymentId),
        }),
        queryClient.invalidateQueries({
          queryKey: binaryVersionKeys.list(deploymentId),
        }),
      ]);
    },
  });
}

export interface PromoteReleaseVariables {
  releaseId: string;
  /**
   * Must carry `destination_deployment_id`; after a 409 `duplicate-release`
   * the UI resubmits the same body plus `no_duplicate_release_error: true`
   * (Promote anyway).
   */
  body: ReleasePromoteBody;
}

/**
 * `POST /v1/releases/:releaseId/promote` (`release.view` on source +
 * `release.deploy` on destination) → 201 `{ release, job, warnings? }`.
 */
export function usePromoteRelease() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ releaseId, body }: PromoteReleaseVariables) =>
      authenticatedRequest<ReleaseLifecycleWireResponse>({
        method: "POST",
        path: `/releases/${encodeURIComponent(releaseId)}/promote`,
        body,
        idempotencyKey: createIdempotencyKey(),
      }).then(fromReleaseLifecycleWireResponse),
    onSuccess: async (_data, { body }) => {
      // The new release lands in the DESTINATION deployment's history.
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: releaseKeys.deploymentList(body.destination_deployment_id),
        }),
        queryClient.invalidateQueries({
          queryKey: binaryVersionKeys.list(body.destination_deployment_id),
        }),
      ]);
    },
  });
}

interface RollbackPreviewWire {
  eligible: boolean;
  reason?: string;
  problem?: { detail?: string; title?: string };
  candidates?: { labels: string[]; offset: number; has_more: boolean };
  target?: {
    id: string;
    release_label: string;
    target_binary_version: string;
    target_package_hash: string;
    is_mandatory: boolean;
    release_notes: string | null;
    fingerprint: string | null;
    rollout_percentage: number;
  };
}

export function useRollbackPreview(
  deploymentId: string,
  label: string | null,
  offset?: number,
  enabled = true,
) {
  return useQuery({
    queryKey: ["rollback-preview", deploymentId, label, offset],
    staleTime: 0,
    gcTime: 0,
    enabled,
    retry: false,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      if (label !== null) params.set("target_release_label", label);
      if (offset !== undefined) {
        params.set("limit", String(RELEASE_LIST_PAGE_SIZE));
        params.set("offset", String(offset));
      }
      return authenticatedRequest<RollbackPreviewWire>({
        method: "GET",
        path: `/deployments/${encodeURIComponent(deploymentId)}/rollback-preview?${params}`,
        signal,
      });
    },
  });
}

export interface RollbackDeploymentVariables {
  expectedTargetReleaseId: string;
  deploymentId: string;
  /** Omit to select the predecessor with the same explicit target binary version. */
  targetReleaseLabel?: string;
}

/** `POST /v1/deployments/:deploymentId/rollback` (`release.deploy`) → 201 `{ release, job }`. */
export function useRollbackDeployment() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ deploymentId, targetReleaseLabel, expectedTargetReleaseId }: RollbackDeploymentVariables) => {
      const body: DeploymentRollbackBody = {
        expected_target_release_id: expectedTargetReleaseId,
        ...(targetReleaseLabel === undefined ? {} : { target_release_label: targetReleaseLabel }),
      };
      return authenticatedRequest<ReleaseLifecycleWireResponse>({
        method: "POST",
        path: `/deployments/${encodeURIComponent(deploymentId)}/rollback`,
        body,
        idempotencyKey: createIdempotencyKey(),
      }).then(fromReleaseLifecycleWireResponse);
    },
    onSuccess: async (_data, { deploymentId }) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: releaseKeys.deploymentList(deploymentId),
        }),
        queryClient.invalidateQueries({
          queryKey: binaryVersionKeys.list(deploymentId),
        }),
      ]);
    },
  });
}

/**
 * Shared PATCH invalidation: the detail key always; the list scoped to the
 * release's deployment when the response body is present, falling back to
 * every release list on a 204 (no body → deployment unknown from variables).
 */
function invalidatePatchedRelease(
  queryClient: QueryClient,
  releaseId: string,
  data: ReleasePatchResponse | undefined,
): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey:
        data !== undefined
          ? releaseKeys.deploymentList(data.release.deploymentId)
          : releaseKeys.lists(),
    }),
    queryClient.invalidateQueries({
      queryKey:
        data !== undefined
          ? binaryVersionKeys.list(data.release.deploymentId)
          : binaryVersionKeys.all,
    }),
    queryClient.invalidateQueries({ queryKey: releaseKeys.detail(releaseId) }),
  ]);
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

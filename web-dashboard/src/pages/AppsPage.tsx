// App list screen. Data-backed columns
// only: the App DTO carries no deployment count / per-app metrics, so the
// "Deployments", "Active users" and "30-day success" columns are omitted —
// columns are App (name → detail link, with the app's framework underneath),
// Platform ("—" when not set), Code signing (`.pin.sign` / `.chip outline`),
// and Created. The Platform filter (`?platform=`) narrows the list the page
// already holds — no server query: the list is fetched whole, and "Not set"
// has no server filter. "Create app" is gated `app.create`: denied roles see the button
// DISABLED inside the `.tip` wrapper with a "Requires admin" tooltip
// (RBAC matrix convention "Disabled = greyed with tooltip" — never hidden).
// The create modal posts via useCreateApp (the Idempotency-Key is minted in
// the hook), maps `409 app-conflict` to an inline name error (error catalog:
// "already exists."), and on success toasts + switches to a success step that
// surfaces the auto-created deployment keys plus the public SDK URLs so the
// developer can wire the client before the CLI is useful.

import { useId, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";

import { useApps, useCreateApp } from "../api/hooks/apps";
import { useSdkConfig } from "../api/hooks/sdkConfig";
import { classifyProblem, HttpProblemError } from "../api/problem";
import { Modal } from "../components/overlay/Modal";
import { useToast } from "../components/overlay/ToastProvider";
import { Copyable } from "../components/ui/Copyable";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorState } from "../components/ui/ErrorState";
import { Skeleton } from "../components/ui/Skeleton";
import { PageHeader } from "../components/ui/PageHeader";
import { TeamAccessErrorNotice } from "../rbac/TeamAccessErrorNotice";
import { useTeamRole } from "../rbac/useTeamRole";
import { apiServerUrl } from "../lib/cliSnippet";
import { formatDate } from "../model/format";
import {
  APP_PLATFORMS,
  filterAppsByPlatform,
  isAppPlatform,
  parseAppPlatformFilter,
  platformLabel,
  type AppPlatform,
  type AppPlatformFilter,
} from "../model/platform";
import { FILTER_SELECT } from "../components/ui/BinaryVersionSelect";
import {
  connectGuideUrl,
  DEFAULT_FRAMEWORK,
  frameworkLabel,
  KNOWN_FRAMEWORKS,
  sdkConfigKeyNames,
} from "../model/framework";
import type { App } from "../model/app";
import type { Deployment } from "../model/deployment";
import type { FormEvent } from "react";
import { buttonVariants } from "../components/ui/Button";
import { CALLOUT, CALLOUT_TONE } from "../components/ui/callout";
import { CELL_MAIN, CELL_SUB } from "../components/ui/cell";
import { CHIP } from "../components/ui/chip";
import { PIN, PIN_TONE } from "../components/ui/pin";
import {
  FIELD,
  FIELD_ERR,
  FIELD_HINT,
  FIELD_LABEL,
  INPUT,
  INPUT_STATE,
  SELECT_EXTRA,
  TOGGLE,
  TOGGLE_INPUT,
  TOGGLE_TRACK,
} from "../components/ui/form";
import { TBL, TBL_TD, TBL_TH, TBL_TR, TBL_WRAP } from "../components/ui/table";
import { clickableRowProps } from "../components/ui/clickableRow";
import { AppsEmptyOnboarding } from "./AppsEmptyOnboarding";

export function AppsPage() {
  // :teamId is always bound on this route (router.tsx nests the page under
  // teams/:teamId); the assertion keeps the hooks below string-typed.
  const teamId = useParams().teamId as string;
  const [searchParams, setSearchParams] = useSearchParams();
  const appsQuery = useApps(teamId);
  const { can, isLoading: roleLoading, resolved } = useTeamRole(teamId);
  const [createOpen, setCreateOpen] = useState(false);

  const canCreate = !roleLoading && can("app.create");
  // While the role still resolves the button is plain-disabled (no tooltip)
  // so the loading window never flashes "Requires admin" at admins/owners.
  // A failed access read is not a denial either: no tooltip then (the notice
  // under the header says why).
  const showDeniedTip = resolved && !canCreate;

  // `?new=1` lets the command palette open this dialog from any route. The
  // param IS the open state (derived, not an effect), so a refresh keeps the
  // dialog and closing strips it with a REPLACE navigation.
  const createRequestedByUrl = searchParams.get("new") === "1";
  // Dev-only: force the zero-apps empty panel so it can be reviewed without
  // deleting apps. Production builds ignore the param.
  const forceEmptyOnboarding =
    import.meta.env.DEV && searchParams.get("empty") === "1";
  const platformFilter = parseAppPlatformFilter(searchParams.get("platform"));

  const setPlatformFilter = (filter: AppPlatformFilter) => {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (filter === "all") {
          next.delete("platform");
        } else {
          next.set("platform", filter);
        }
        return next;
      },
      { replace: true },
    );
  };
  const createModalOpen = createOpen || (createRequestedByUrl && canCreate);

  const openCreate = () => {
    setCreateOpen(true);
  };

  const closeCreate = () => {
    setCreateOpen(false);
    if (createRequestedByUrl) {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete("new");
          return next;
        },
        { replace: true },
      );
    }
  };

  return (
    <>
      <PageHeader
        title="Apps"
        actions={
          showDeniedTip ? (
            // RBAC "Disabled" convention: rendered greyed (never hidden) with
            // the `.tip` hover tooltip; `.btn[disabled]` removes
            // pointer events, so the wrapper owns the hover. The sr-only
            // suffix carries the reason to screen readers.
            <span className="tip" data-tip="Requires admin">
              <button type="button" className={buttonVariants({ intent: "primary" })} disabled>
                <PlusIcon /> Create app
                <span className="sr-only"> — requires admin</span>
              </button>
            </span>
          ) : (
            <button
              type="button"
              className={buttonVariants({ intent: "primary" })}
              disabled={!canCreate}
              onClick={openCreate}
            >
              <PlusIcon /> Create app
            </button>
          )
        }
      />
      <TeamAccessErrorNotice teamId={teamId} />

      {appsQuery.isPending ? (
        <div
          className="rounded-lg border border-border bg-surface shadow-sm"
          role="status"
          aria-label="Loading apps"
        >
          <AppTableSkeleton />
        </div>
      ) : appsQuery.isError ? (
        <div className="rounded-lg border border-border bg-surface p-[22px] shadow-sm">
          <ErrorState
            error={appsQuery.error}
            onRetry={() => {
              void appsQuery.refetch();
            }}
          />
        </div>
      ) : appsQuery.data.length === 0 || forceEmptyOnboarding ? (
        <div className="rounded-lg border border-border bg-surface p-[22px] shadow-sm">
          <AppsEmptyOnboarding
            canCreate={canCreate}
            onCreate={openCreate}
            createIcon={<PlusIcon />}
          />
        </div>
      ) : (
        <>
          <div className="mb-[14px] flex items-center">
            <PlatformFilterSelect
              value={platformFilter}
              onChange={setPlatformFilter}
            />
          </div>
          <FilteredAppTable
            teamId={teamId}
            apps={appsQuery.data}
            filter={platformFilter}
            onShowAll={() => setPlatformFilter("all")}
          />
        </>
      )}

      {createModalOpen ? (
        <CreateAppModal teamId={teamId} onClose={closeCreate} />
      ) : null}
    </>
  );
}

// --- AppTable ---------------------------------------------------------------

function PlatformFilterSelect({
  value,
  onChange,
}: {
  value: AppPlatformFilter;
  onChange: (filter: AppPlatformFilter) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-[12px] font-semibold text-fg-2">
      Platform
      <select
        className={FILTER_SELECT}
        value={value}
        onChange={(event) => {
          onChange(parseAppPlatformFilter(event.target.value));
        }}
      >
        <option value="all">All platforms</option>
        {APP_PLATFORMS.map((platform) => (
          <option key={platform} value={platform}>
            {platformLabel(platform)}
          </option>
        ))}
        <option value="none">Not set</option>
      </select>
    </label>
  );
}

function FilteredAppTable({
  teamId,
  apps,
  filter,
  onShowAll,
}: {
  teamId: string;
  apps: App[];
  filter: AppPlatformFilter;
  onShowAll: () => void;
}) {
  const shown = filterAppsByPlatform(apps, filter);
  if (shown.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-surface p-[22px] shadow-sm">
        <EmptyState
          icon={<PackageIcon />}
          title="No apps for this platform"
          description={
            filter === "none"
              ? "Every app in this team has a platform set."
              : "No app in this team is set to this platform."
          }
          action={
            <button
              type="button"
              className={buttonVariants({ intent: "subtle" })}
              onClick={onShowAll}
            >
              Show all platforms
            </button>
          }
        />
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-border bg-surface shadow-sm">
      <AppTable teamId={teamId} apps={shown} />
    </div>
  );
}

function AppTable({ teamId, apps }: { teamId: string; apps: App[] }) {
  const navigate = useNavigate();
  return (
    <div className={TBL_WRAP}>
      <table className={TBL}>
        <thead>
          <tr>
            <th className={TBL_TH}>App</th>
            <th className={TBL_TH}>Platform</th>
            <th className={TBL_TH}>Code signing</th>
            <th className={`${TBL_TH} text-right`}>Created</th>
          </tr>
        </thead>
        <tbody>
          {apps.map((app) => {
            const detailPath = `/teams/${teamId}/apps/${app.id}`;
            return (
              <tr
                key={app.id}
                {...clickableRowProps(TBL_TR, () => {
                  void navigate(detailPath);
                })}
              >
                <td className={TBL_TD}>
                  <div className={CELL_MAIN}>
                    <Link to={detailPath}>{app.name}</Link>
                  </div>
                  <div className={CELL_SUB}>
                    {frameworkLabel(app.framework)}
                  </div>
                </td>
                <td className={TBL_TD}>
                  {app.platform === null ? "—" : platformLabel(app.platform)}
                </td>
                <td className={TBL_TD}>
                  {app.requireCodeSigning ? (
                    <span className={`${PIN} ${PIN_TONE.sign}`}>
                      <ShieldIcon /> Signed
                    </span>
                  ) : (
                    <span className={`${CHIP} border-border bg-transparent text-fg-2`}>
                      Off
                    </span>
                  )}
                </td>
                <td className={`${TBL_TD} text-right`}>
                  {formatDate(app.createdAt)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const SKELETON_ROW_COUNT = 5;

function AppTableSkeleton() {
  return (
    <div className={TBL_WRAP} aria-hidden="true">
      <table className={TBL}>
        <thead>
          <tr>
            <th className={TBL_TH}>App</th>
            <th className={TBL_TH}>Platform</th>
            <th className={TBL_TH}>Code signing</th>
            <th className={`${TBL_TH} text-right`}>Created</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: SKELETON_ROW_COUNT }, (_, index) => (
            <tr key={index} className={TBL_TR}>
              <td className={TBL_TD}>
                <Skeleton width={150} height={13} />
                <div className="mt-0.5">
                  <Skeleton width={90} height={12} />
                </div>
              </td>
              <td className={TBL_TD}>
                <Skeleton width={56} height={13} />
              </td>
              <td className={TBL_TD}>
                <Skeleton width={64} height={20} />
              </td>
              <td className={`${TBL_TD} text-right`}>
                <Skeleton width={90} height={13} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// --- Create app modal --------------------------------------------------------

interface CreateAppModalProps {
  teamId: string;
  onClose: () => void;
}

interface CreatedResult {
  app: App;
  deployments: Deployment[];
}

function CreateAppModal({ teamId, onClose }: CreateAppModalProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const createApp = useCreateApp();
  const formId = useId();
  const nameErrorId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState("");
  const [framework, setFramework] = useState<string>(DEFAULT_FRAMEWORK);
  const [platform, setPlatform] = useState<AppPlatform | null>(null);
  const [requireCodeSigning, setRequireCodeSigning] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedResult | null>(null);

  const pending = createApp.isPending;

  // Mirrors ConfirmDialog's busy contract: an in-flight create (idempotent,
  // key minted in the hook and reused across its retries) can't be dismissed,
  // otherwise the success step — the only surface showing the new deployment
  // keys — would be lost.
  const handleClose = () => {
    if (pending) {
      return;
    }
    onClose();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) {
      return;
    }
    setSubmitError(null);
    const trimmed = name.trim();
    if (trimmed === "") {
      setNameError("App name is required.");
      nameInputRef.current?.focus();
      return;
    }
    setNameError(null);
    createApp.mutate(
      {
        framework,
        name: trimmed,
        team_id: teamId,
        ...(platform !== null ? { platform } : {}),
        ...(requireCodeSigning ? { require_code_signing: true } : {}),
      },
      {
        onSuccess: ({ app, deployments }) => {
          toast.success(`App "${app.name}" created`, {
            description:
              "Staging and Production deployments were created automatically.",
          });
          setCreated({ app, deployments });
        },
        onError: (error) => {
          if (error instanceof HttpProblemError) {
            const behavior = classifyProblem(error);
            if (behavior === "name-conflict") {
              // 409 app-conflict → inline on the name field (error catalog).
              setNameError("An app with this name already exists in this team.");
              nameInputRef.current?.focus();
              return;
            }
            if (behavior === "validation-error") {
              const nameFieldError = error.errors?.find(
                (fieldError) => fieldError.field === "name",
              );
              setNameError(
                nameFieldError?.message ??
                  error.detail ??
                  "The request failed validation.",
              );
              nameInputRef.current?.focus();
              return;
            }
            if (behavior === "forbidden") {
              setSubmitError(
                "Your role doesn't allow creating apps — requires admin.",
              );
              return;
            }
            setSubmitError(
              error.detail ?? error.title ?? "The app couldn't be created.",
            );
            return;
          }
          setSubmitError(
            "Network error — check your connection and try again.",
          );
        },
      },
    );
  };

  if (created !== null) {
    // Success step: surface deployment keys + SDK URLs before leaving —
    // the toast already announced the creation. CLI publish comes later,
    // once the client is wired and reinstalled.
    return (
      <AppCreatedSuccess
        framework={created.app.framework}
        deployments={created.deployments}
        onClose={onClose}
        onGoToApp={() => {
          onClose();
          void navigate(`/teams/${teamId}/apps/${created.app.id}`);
        }}
      />
    );
  }

  return (
    <Modal
      open
      onClose={handleClose}
      title="Create app"
      description="Staging and Production deployments are created automatically."
      initialFocusRef={nameInputRef}
      footer={
        <>
          <button
            type="button"
            className={buttonVariants({ intent: "subtle" })}
            onClick={handleClose}
            disabled={pending}
          >
            Cancel
          </button>
          <button
            type="submit"
            form={formId}
            className={buttonVariants({ intent: "primary" })}
            disabled={pending}
            aria-busy={pending || undefined}
          >
            {pending ? <span className="spinner sm" aria-hidden="true" /> : null}
            Create app
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit}>
        <label className={FIELD}>
          <span className={FIELD_LABEL}>App name</span>
          <input
            ref={nameInputRef}
            className={`${INPUT} ${INPUT_STATE.normal}`}
            placeholder="e.g. harbor-android"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (nameError !== null) {
                setNameError(null);
              }
            }}
            disabled={pending}
            aria-invalid={nameError !== null || undefined}
            aria-describedby={nameError !== null ? nameErrorId : undefined}
          />
          {nameError !== null ? (
            <span className={FIELD_ERR} id={nameErrorId} role="alert">
              {nameError}
            </span>
          ) : (
            <span className={FIELD_HINT}>
              Use a unique name per platform, e.g. <code>my-app-android</code> /{" "}
              <code>my-app-ios</code>.
            </span>
          )}
        </label>
        <label className={FIELD}>
          <span className={FIELD_LABEL}>Framework</span>
          {/* `select` class kept for the data-URI chevron (form.ts contract). */}
          <select
            className={`${INPUT} ${INPUT_STATE.normal} ${SELECT_EXTRA} select`}
            value={framework}
            onChange={(event) => {
              setFramework(event.target.value);
            }}
            disabled={pending}
            aria-label="Framework"
          >
            {KNOWN_FRAMEWORKS.map((value) => (
              <option key={value} value={value}>
                {frameworkLabel(value)}
              </option>
            ))}
          </select>
          <span className={FIELD_HINT}>
            Controls CLI snippets and connect links.
          </span>
        </label>
        <label className={FIELD}>
          <span className={FIELD_LABEL}>Platform</span>
          <select
            className={`${INPUT} ${INPUT_STATE.normal} ${SELECT_EXTRA} select`}
            value={platform ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              setPlatform(isAppPlatform(value) ? value : null);
            }}
            disabled={pending}
            aria-label="Platform"
          >
            <option value="">Not set</option>
            {APP_PLATFORMS.map((value) => (
              <option key={value} value={value}>
                {platformLabel(value)}
              </option>
            ))}
          </select>
          <span className={FIELD_HINT}>
            Optional. When set, the CLI takes the platform from the app and
            releases for the other platform are rejected.
          </span>
        </label>
        <label className={`${TOGGLE} mt-1 mb-1.5`}>
          <input
            type="checkbox"
            className={TOGGLE_INPUT}
            checked={requireCodeSigning}
            onChange={(event) => {
              setRequireCodeSigning(event.target.checked);
            }}
            disabled={pending}
          />
          <span className={TOGGLE_TRACK} /> Require code signing
        </label>
        <div className={`${CALLOUT} ${CALLOUT_TONE.warn} mt-2.5`}>
          <AlertIcon />
          <div>
            When code signing is on, unsigned releases are{" "}
            <b>rejected at publish time</b>. Configure your signing key in CI
            before enabling.
          </div>
        </div>
        {submitError !== null ? (
          <div
            className={`${CALLOUT} ${CALLOUT_TONE.danger} mt-2.5`}
            role="alert"
          >
            <AlertIcon />
            <div>{submitError}</div>
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

// --- Presentation helpers ----------------------------------------------------

function AppCreatedSuccess({
  framework,
  deployments,
  onClose,
  onGoToApp,
}: {
  framework: string;
  deployments: Deployment[];
  onClose: () => void;
  onGoToApp: () => void;
}) {
  const sdkConfigQuery = useSdkConfig();
  const apiUrl = apiServerUrl(sdkConfigQuery.data?.apiUrl);
  const downloadBaseUrl = sdkConfigQuery.data?.downloadBaseUrl;
  // Each SDK spells these two values its own way; show the names the
  // developer will actually type into their config.
  const keyNames = sdkConfigKeyNames(framework);
  const guideUrl = connectGuideUrl(framework);

  return (
    <Modal
      open
      onClose={onClose}
      title="App created"
      description="Wire these into the SDK, then rebuild and reinstall."
      footer={
        <>
          <button type="button" className={buttonVariants({ intent: "subtle" })} onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className={buttonVariants({ intent: "primary" })}
            onClick={onGoToApp}
          >
            Go to app
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {deployments.map((deployment) => (
          <div
            key={deployment.id}
            className="flex min-w-0 flex-col gap-1.5"
          >
            <span className="shrink-0 text-[13.5px] font-semibold text-fg-2">
              {deployment.name}
            </span>
            <Copyable
              value={deployment.deploymentKey}
              ariaLabel={`Copy ${deployment.name} deployment key`}
            />
          </div>
        ))}
        <p className="m-0 mb-2 text-[12.5px] leading-snug text-fg-3">
          Deployment keys are SDK config values, not secrets.
        </p>
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="break-all font-mono text-[12.5px] font-semibold text-fg-2">
            {keyNames.apiUrl}
          </span>
          <Copyable
            value={apiUrl}
            ariaLabel={`Copy ${keyNames.apiUrl}`}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="break-all font-mono text-[12.5px] font-semibold text-fg-2">
            {keyNames.downloadBaseUrl}
          </span>
          {sdkConfigQuery.isPending ? (
            <Skeleton width={160} variant="text" />
          ) : sdkConfigQuery.isError || downloadBaseUrl === undefined ? (
            <span className="text-[12.5px] font-medium text-fg-3">
              Unavailable
            </span>
          ) : (
            <Copyable
              value={downloadBaseUrl}
              ariaLabel={`Copy ${keyNames.downloadBaseUrl}`}
            />
          )}
        </div>
        {guideUrl === null ? null : (
          <p className="m-0 text-[12.5px] leading-snug text-fg-3">
            <a
              className="font-semibold text-blue hover:underline"
              href={guideUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Connect your {frameworkLabel(framework)} app
            </a>
          </p>
        )}
      </div>
    </Modal>
  );
}

// --- Icons (paths mirror the shared icon set) --------------------------------

function PlusIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
      aria-hidden="true"
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function PackageIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M16.5 9.4 7.5 4.21M21 8l-9-5-9 5 9 5 9-5z" />
      <path d="M3 8v8l9 5 9-5V8" />
      <path d="m12 13 0 8" />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 2 4 5v6c0 5 3.4 8.5 8 10 4.6-1.5 8-5 8-10V5l-8-3z" />
      <polyline points="9 11.5 11.5 14 15 9.5" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12" y2="17" />
    </svg>
  );
}

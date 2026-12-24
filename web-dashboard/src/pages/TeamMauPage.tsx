import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { useTeamMau } from "../api/hooks/teamMau";
import { Button } from "../components/ui/Button";
import { CARD, CARD_HEAD, CARD_PAD } from "../components/ui/card";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorState } from "../components/ui/ErrorState";
import { PageHeader } from "../components/ui/PageHeader";
import { Skeleton } from "../components/ui/Skeleton";
import { TimeseriesChart } from "../components/ui/TimeseriesChart";
import { formatCount } from "../model/format";
import {
  formatUtcWeekRange,
  teamUsageCsv,
  teamUsageSummary,
  viewTeamUsage,
  weeklySignups,
  type TeamUsage,
  type TeamUsageOrder,
  type TeamUsageReport,
} from "../model/teamUsage";
import type { ChartBucket } from "../model/timeseries";

const INPUT_STYLE =
  "rounded-control border border-border-strong bg-surface px-3 py-2 text-fg";
const LABEL_STYLE = "flex flex-wrap items-center gap-2 text-sm text-fg-2";
const CELL_STYLE = "break-words px-2 py-2 align-middle sm:px-4 sm:py-3";
const NARROW_HIDE = "max-shell:hidden";
const METRIC_CELL =
  "tip flex h-full min-w-0 flex-col justify-center rounded-lg border border-border py-3 pl-[22px] pr-4";
const CHART_WELL =
  "flex h-full min-h-[220px] min-w-0 flex-col rounded-lg border border-border px-4 py-3";
const OVERVIEW_BODY =
  "grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] items-stretch gap-5 [display:grid] p-5 max-cols:grid-cols-[1fr]";
const METRIC_TOP = "text-[14px] font-semibold text-fg-2";
const METRIC_VAL =
  "mt-1.5 text-[32px] font-semibold leading-none tracking-[-.03em] tabular-nums";
const MAU_ACCURACY_TIP =
  "Accurate to within 1 or 2%.";
const TIP_MARGIN_PX = 8;

export function TeamMauPage() {
  const currentMonth = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const [search, setSearch] = useState("");
  const [minActiveDevices, setMinActiveDevices] = useState("");
  const [order, setOrder] = useState<TeamUsageOrder>("devices-desc");
  const report = useTeamMau(month);
  const unmeasured =
    report.data !== undefined &&
    (report.data.first_day === null || report.data.data_through === null);
  const teams = report.data
    ? viewTeamUsage(report.data.teams, {
        search,
        minActiveDevices:
          minActiveDevices === "" ? null : Number(minActiveDevices),
        order,
      })
    : [];

  return (
    <div className="mx-auto w-full max-w-[var(--maxw)]">
      <PageHeader
        title="Team usage"
        description="Monthly active OTA devices for each team, summed across its apps."
      />
      <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className={LABEL_STYLE}>
          UTC month
          <input
            type="month"
            className={INPUT_STYLE}
            value={month}
            max={currentMonth}
            onChange={(event) => {
              if (event.target.value && event.target.validity.valid) {
                setMonth(event.target.value);
              }
            }}
          />
        </label>
        <label className={LABEL_STYLE}>
          Search
          <input
            type="search"
            className={INPUT_STYLE}
            placeholder="Team ID, name or owner"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className={LABEL_STYLE}>
          At least
          <input
            type="number"
            min={0}
            className={`${INPUT_STYLE} w-32`}
            placeholder="100000"
            value={minActiveDevices}
            onChange={(event) => {
              if (event.target.validity.valid) {
                setMinActiveDevices(event.target.value);
              }
            }}
          />
          MAU
        </label>
        <label className={LABEL_STYLE}>
          Sort
          <select
            className={INPUT_STYLE}
            value={order}
            onChange={(event) =>
              setOrder(event.target.value as TeamUsageOrder)
            }
          >
            <option value="devices-desc">MAU, highest first</option>
            <option value="devices-asc">MAU, lowest first</option>
            <option value="name">Team name</option>
          </select>
        </label>
      </div>
      {report.isPending ? (
        <div role="status" aria-label="Loading team usage">
          <Skeleton height={180} />
        </div>
      ) : report.isError ? (
        <div className={`${CARD} ${CARD_PAD}`}>
          <ErrorState
            error={report.error}
            onRetry={() => void report.refetch()}
          />
        </div>
      ) : (
        <>
          <TeamUsageOverview month={month} report={report.data} />
          {report.data.teams.length === 0 ? (
            <div className={CARD}>
              <EmptyState title="No active teams" />
            </div>
          ) : (
            <div className={CARD}>
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <p className="text-sm text-fg-2">
                  {unmeasured
                    ? "No measurement is available for this month. "
                    : null}
                  Showing {teams.length} of {report.data.teams.length} teams.
                  Total MAU ={" "}
                  <span className="font-semibold tabular-nums text-fg">
                    {formatDevices(
                      teamUsageSummary(report.data.teams, month).totalMau,
                    )}
                  </span>
                </p>
                <Button
                  intent="ghost"
                  size="sm"
                  disabled={teams.length === 0}
                  onClick={() => downloadCsv(teams, month)}
                >
                  Download CSV
                </Button>
              </div>
              {teams.length === 0 ? (
                <EmptyState title="No teams match these filters" />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead className="border-y border-border bg-surface-2 text-fg-2">
                      <tr>
                        <th className={CELL_STYLE} scope="col">
                          Team ID
                        </th>
                        <th className={CELL_STYLE} scope="col">
                          Team
                        </th>
                        <th
                          className={`${CELL_STYLE} ${NARROW_HIDE}`}
                          scope="col"
                        >
                          Owners
                        </th>
                        <th
                          className={`${CELL_STYLE} text-right`}
                          scope="col"
                        >
                          <span className="inline-flex items-center justify-end gap-1">
                            MAU
                            <MauAccuracyTip />
                          </span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {teams.map((team) => (
                        <tr key={team.team_id}>
                          <td
                            className={`${CELL_STYLE} font-mono text-fg-2`}
                          >
                            {team.team_id}
                          </td>
                          <th
                            className={`${CELL_STYLE} font-semibold text-fg`}
                            scope="row"
                          >
                            {team.team_name}
                          </th>
                          <td
                            className={`${CELL_STYLE} ${NARROW_HIDE} text-fg-2`}
                          >
                            {team.owner_emails.join(", ") || "—"}
                          </td>
                          <td
                            className={`${CELL_STYLE} text-right tabular-nums`}
                          >
                            {formatDevices(team.active_devices)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function TeamUsageOverview({
  month,
  report,
}: {
  month: string;
  report: TeamUsageReport;
}) {
  const summary = teamUsageSummary(report.teams, month);
  const weeks = useMemo(() => weeklySignups(report.teams), [report.teams]);
  const buckets = useMemo<ChartBucket[]>(
    () =>
      weeks.map((week) => ({
        heading: formatUtcWeekRange(week.weekStart),
        key: week.weekStart,
        label: new Date(week.weekStart).toLocaleDateString("en-US", {
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        }),
        ...(week.partial ? { partialNote: "partial week" } : {}),
      })),
    [weeks],
  );

  return (
    <div className={`${CARD} mb-[18px]`}>
      <div className={CARD_HEAD}>
        <h3>Teams</h3>
      </div>
      <div className={OVERVIEW_BODY}>
        <div className="h-full min-w-0 grid-cols-2 grid-rows-2 gap-3 [display:grid]">
          <Metric
            label="Total"
            tip="Active teams"
            value={formatCount(summary.total)}
          />
          <Metric
            label="New"
            tip="Teams created in the selected UTC month"
            value={formatCount(summary.newTeams)}
          />
          <Metric
            label="Active"
            tip="Teams that have shipped at least one release"
            value={formatCount(summary.active)}
          />
          <Metric
            label="New Active"
            tip="Teams created in the selected UTC month that have shipped at least one release"
            value={formatCount(summary.newActive)}
          />
        </div>
        <div className={CHART_WELL}>
          <TimeseriesChart
            ariaLabel="New team signups per week"
            bucketHeading="Week"
            buckets={buckets}
            emptyMessage="No team signups yet. The chart fills in once a team is created."
            fill
            rows={[
              {
                color: "var(--color-chart-total)",
                key: "signups",
                label: "New signups",
                values: weeks.map((week) => week.count),
              },
            ]}
            showLegend={false}
          />
        </div>
      </div>
    </div>
  );
}

function Metric({
  label,
  tip,
  value,
}: {
  label: string;
  tip: string;
  value: ReactNode;
}) {
  return (
    <div className={METRIC_CELL} data-tip={tip}>
      <div className={METRIC_TOP}>{label}</div>
      <div className={METRIC_VAL}>{value}</div>
    </div>
  );
}

function MauAccuracyTip() {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [tipPos, setTipPos] = useState<{ left: number; top: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    if (!open || buttonRef.current === null || tipRef.current === null) {
      return;
    }
    const button = buttonRef.current.getBoundingClientRect();
    const tip = tipRef.current.getBoundingClientRect();
    let left = button.right - tip.width;
    left = Math.max(
      TIP_MARGIN_PX,
      Math.min(left, window.innerWidth - tip.width - TIP_MARGIN_PX),
    );
    let top = button.bottom + TIP_MARGIN_PX;
    if (top + tip.height > window.innerHeight - TIP_MARGIN_PX) {
      top = button.top - tip.height - TIP_MARGIN_PX;
    }
    setTipPos({ left, top });
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="inline-flex text-fg-3 hover:text-fg-2 [&_svg]:block [&_svg]:size-[14px]"
        aria-label={MAU_ACCURACY_TIP}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => {
          setOpen(false);
          setTipPos(null);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          setTipPos(null);
        }}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <line x1="12" y1="11" x2="12" y2="16" />
          <line x1="12" y1="8" x2="12" y2="8" />
        </svg>
      </button>
      {open
        ? createPortal(
            <div
              ref={tipRef}
              className="hover-tip"
              role="tooltip"
              style={
                tipPos === null
                  ? { left: 0, top: 0, visibility: "hidden" }
                  : { left: tipPos.left, top: tipPos.top }
              }
            >
              {MAU_ACCURACY_TIP}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function formatDevices(value: number | null): string {
  return value === null ? "Unavailable" : value.toLocaleString();
}

function downloadCsv(teams: readonly TeamUsage[], month: string): void {
  // The byte order mark makes Excel read the file as UTF-8, so non-ASCII team
  // names survive.
  const url = URL.createObjectURL(
    new Blob(["\uFEFF", teamUsageCsv(teams)], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `patch-team-usage-${month}.csv`;
  link.click();
  // Revoked after the click has started the download, not during it.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

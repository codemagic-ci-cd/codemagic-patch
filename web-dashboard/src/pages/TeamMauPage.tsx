import { useState } from "react";

import { useTeamMau } from "../api/hooks/teamMau";
import { CARD, CARD_PAD } from "../components/ui/card";
import { EmptyState } from "../components/ui/EmptyState";
import { ErrorState } from "../components/ui/ErrorState";
import { PageHeader } from "../components/ui/PageHeader";
import { Skeleton } from "../components/ui/Skeleton";

const INPUT_STYLE =
  "rounded-control border border-border-strong bg-surface px-3 py-2 text-fg";
const CELL_STYLE = "break-words px-2 py-2 align-middle sm:px-4 sm:py-3";

export function TeamMauPage() {
  const currentMonth = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(() => {
    const now = new Date();
    now.setUTCDate(1);
    now.setUTCMonth(now.getUTCMonth() - 1);
    return now.toISOString().slice(0, 7);
  });
  const report = useTeamMau(month);
  const coverage =
    report.data?.first_day && report.data.data_through
      ? `Measured ${report.data.first_day} through ${report.data.data_through} UTC.`
      : "No measurement is available for this month.";

  return (
    <div className="mx-auto w-full max-w-[var(--maxw)]">
      <PageHeader
        title="Team usage"
        description="Monthly active OTA devices for each team, summed across its apps."
      />
      <label className="mb-4 flex flex-wrap items-center gap-2 text-sm text-fg-2">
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
      ) : report.data.teams.length === 0 ? (
        <div className={CARD}>
          <EmptyState title="No active teams" />
        </div>
      ) : (
        <div className={CARD}>
          <p className="px-4 py-3 text-sm text-fg-2">{coverage}</p>
          <div className="overflow-x-auto">
            <table className="w-full table-fixed text-left text-xs sm:table-auto sm:text-sm">
              <thead className="border-y border-border bg-surface-2 text-fg-2">
                <tr>
                  <th className={CELL_STYLE} scope="col">
                    Team
                  </th>
                  <th className={CELL_STYLE} scope="col">
                    Estimated MAU
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {report.data.teams.map((team) => (
                  <tr key={team.team_id}>
                    <th
                      className={`${CELL_STYLE} font-semibold text-fg`}
                      scope="row"
                    >
                      {team.team_name}
                    </th>
                    <td className={`${CELL_STYLE} tabular-nums`}>
                      {team.active_devices === null
                        ? "Unavailable"
                        : `≈${team.active_devices.toLocaleString()}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

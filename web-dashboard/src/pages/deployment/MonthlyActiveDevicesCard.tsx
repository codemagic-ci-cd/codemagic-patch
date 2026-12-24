// Hide monthly estimates when the server returns 501.

import { useState } from "react";

import {
  isMonthlyActiveDevicesUnavailable,
  useMonthlyActiveDevices,
} from "../../api/hooks/metrics";
import { formatCount } from "../../model/format";
import {
  monthlyActiveDevicesChart,
  type MonthlyActiveDevices,
} from "../../model/monthlyActiveDevices";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorState } from "../../components/ui/ErrorState";
import { Skeleton } from "../../components/ui/Skeleton";
import { TimeseriesChart } from "../../components/ui/TimeseriesChart";

export function MonthlyActiveDevicesCard({
  deploymentId,
}: {
  deploymentId: string;
}) {
  const query = useMonthlyActiveDevices(deploymentId);
  // A retry goes back through pending, but by then this server has shown it
  // offers the figure, so the section stays.
  const [retried, setRetried] = useState(false);

  // Nothing while first pending, so a server without the figure never shows a
  // section that vanishes one round trip later.
  if (
    (query.isPending && !retried) ||
    (query.isError && isMonthlyActiveDevicesUnavailable(query.error))
  ) {
    return null;
  }

  return (
    <div
      data-monthly-devices
      className="flex h-full min-w-0 flex-col rounded-lg border border-border px-4 py-3"
    >
      <div className="mb-2 text-[15px] font-semibold text-fg">
        Monthly active devices
      </div>
      {query.isPending ? (
        <div
          className="min-h-0 flex-1"
          role="status"
          aria-label="Loading monthly active devices"
        >
          <Skeleton className="h-full min-h-[140px]" />
        </div>
      ) : query.isError ? (
        <ErrorState
          error={query.error}
          onRetry={() => {
            setRetried(true);
            void query.refetch();
          }}
        />
      ) : query.data.months.length === 0 ? (
        <EmptyState title="No monthly figures yet" description="Updated daily." />
      ) : (
        <MonthlyFigures data={query.data} />
      )}
    </div>
  );
}

function formatEstimate(value: number): string {
  return `≈${formatCount(value)}`;
}

/** A line needs two months; the first counted month is stated in words. */
function MonthlyFigures({ data }: { data: MonthlyActiveDevices }) {
  const { buckets, values } = monthlyActiveDevicesChart(data);

  if (buckets.length === 1) {
    return (
      <p className="text-[13px] text-fg-2">
        <span className="mono text-fg">{formatEstimate(values[0])}</span> in{" "}
        {buckets[0].label}
        {buckets[0].partialNote ? `, ${buckets[0].partialNote}` : null}
      </p>
    );
  }

  return (
    <div className="min-h-[168px] flex-1">
      <TimeseriesChart
        ariaLabel="Estimated active devices per UTC month"
        bucketHeading="Month"
        buckets={buckets}
        emptyMessage="No active devices in these months."
        fill
        formatValue={formatEstimate}
        rows={[
          {
            color: "var(--color-chart-1)",
            key: "active-devices",
            label: "Active devices",
            values,
          },
        ]}
        showLegend={false}
      />
    </div>
  );
}

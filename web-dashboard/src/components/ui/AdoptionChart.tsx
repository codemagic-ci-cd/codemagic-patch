// The total counts distinct devices. Summing releases would count devices that switched
// versions twice.

import { useMemo } from "react";

import {
  dayBucketStarts,
  dayChartBuckets,
  timeseriesSeriesLabel,
  zeroFillPoints,
} from "../../model/timeseries";
import type { DeploymentTimeseries } from "../../model/timeseries";
import { CHIP, CHIP_TONE } from "./chip";
import { TimeseriesChart } from "./TimeseriesChart";

const SERIES_COLORS = [
  "var(--color-chart-1)",
  "var(--color-chart-2)",
  "var(--color-chart-3)",
  "var(--color-chart-4)",
] as const;
const TOTAL_COLOR = "var(--color-chart-total)";
const MAX_DRAWN_SERIES = SERIES_COLORS.length;

export function AdoptionChart({
  timeseries,
  fill = false,
}: {
  timeseries: DeploymentTimeseries;
  /** Stretch the plot to the parent. Used by the deployment overview card. */
  fill?: boolean;
}) {
  const buckets = useMemo(
    () => dayBucketStarts(timeseries.from, timeseries.to),
    [timeseries.from, timeseries.to],
  );
  const chartBuckets = useMemo(
    () => dayChartBuckets(timeseries.from, timeseries.to),
    [timeseries.from, timeseries.to],
  );

  const rows = useMemo(
    () => {
      const drawn = timeseries.series.slice(0, MAX_DRAWN_SERIES);
      return [
        {
          color: TOTAL_COLOR,
          key: "total",
          label: "Total",
          values: zeroFillPoints(buckets, timeseries.totals).map(
            (point) => point.activeDevices,
          ),
        },
        ...drawn.map((entry, index) => ({
          color: SERIES_COLORS[index],
          key: entry.targetPackageHash ?? `release:${entry.releaseId ?? "none"}`,
          label: timeseriesSeriesLabel(entry),
          values: zeroFillPoints(buckets, entry.points).map(
            (point) => point.activeDevices,
          ),
        })),
      ];
    },
    [buckets, timeseries.series, timeseries.totals],
  );

  const undrawnCount = timeseries.series.length - MAX_DRAWN_SERIES;

  return (
    <TimeseriesChart
      ariaLabel="Active devices per day, per release"
      bucketHeading="Day"
      buckets={chartBuckets}
      emptyMessage="No active-device reports in this range yet. The chart fills in once devices run releases from this deployment."
      fill={fill}
      legendExtra={
        <>
          {undrawnCount > 0 ? (
            <span className={`${CHIP} ${CHIP_TONE.neutral}`}>
              +{undrawnCount} quieter series in Total only
            </span>
          ) : null}
          {timeseries.seriesTruncated ? (
            <span className={`${CHIP} ${CHIP_TONE.neutral}`}>top 50 series</span>
          ) : null}
        </>
      }
      rows={rows}
    />
  );
}

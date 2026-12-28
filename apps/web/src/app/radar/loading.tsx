const RADAR_KPI_IDS = ["k1", "k2", "k3", "k4", "k5"] as const;
const RADAR_LEDGER_ROW_IDS = ["r1", "r2", "r3", "r4", "r5", "r6"] as const;
const RADAR_ENTITY_IDS = ["e1", "e2", "e3", "e4"] as const;

export default function RadarLoading() {
  return (
    <div className="space-y-5 animate-pulse" aria-busy="true" aria-label="Loading Alt-Data Radar">
      {/* Compact header */}
      <div className="flex flex-col gap-1.5 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="h-5 w-24 rounded-full bg-muted" />
            <div className="h-3 w-52 rounded bg-muted" />
          </div>
          <div className="h-7 w-80 max-w-full rounded-md bg-muted" />
        </div>
        <div className="h-3 w-full max-w-md rounded bg-muted" />
      </div>

      {/* Toolbar */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between sm:px-4">
        <div className="flex items-center gap-2">
          <div className="h-3 w-12 rounded bg-muted" />
          <div className="h-9 w-32 rounded-md bg-muted" />
          <div className="h-9 w-48 rounded-md bg-muted" />
        </div>
        <div className="flex items-center gap-3">
          <div className="h-3 w-40 rounded bg-muted" />
          <div className="h-9 w-24 rounded-md bg-muted" />
        </div>
      </div>

      {/* 5 KPI signal cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
        {RADAR_KPI_IDS.map((id) => (
          <div key={id} className="space-y-3 rounded-lg border border-border bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="h-3 w-20 rounded bg-muted" />
              <div className="h-5 w-14 rounded-full bg-muted" />
            </div>
            <div className="space-y-2">
              <div className="h-7 w-20 rounded bg-muted" />
              <div className="h-3 w-28 rounded bg-muted" />
            </div>
            <div className="space-y-1.5 border-t border-border pt-2.5">
              <div className="h-3 w-full rounded bg-muted" />
              <div className="h-3 w-3/4 rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>

      {/* Full-width chart */}
      <div className="space-y-4 rounded-lg border border-border bg-card p-5">
        <div className="space-y-2">
          <div className="h-4 w-64 rounded bg-muted" />
          <div className="h-3 w-80 max-w-full rounded bg-muted" />
        </div>
        <div className="h-72 rounded-md bg-muted/60" />
      </div>

      {/* 2/1 bottom row: evidence ledger + tracked entities */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4 rounded-lg border border-border bg-card p-5 lg:col-span-2">
          <div className="flex items-center gap-2">
            <div className="h-4 w-44 rounded bg-muted" />
            <div className="h-4 w-8 rounded-full bg-muted" />
          </div>
          <div className="h-3 w-64 max-w-full rounded bg-muted" />
          <div className="space-y-2.5 pt-2">
            {RADAR_LEDGER_ROW_IDS.map((id) => (
              <div key={id} className="flex items-center justify-between gap-4">
                <div className="h-3 w-20 rounded bg-muted" />
                <div className="h-3 flex-1 rounded bg-muted" />
                <div className="h-3 w-16 rounded bg-muted" />
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-4 rounded-lg border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <div className="h-4 w-40 rounded bg-muted" />
            <div className="h-4 w-8 rounded-full bg-muted" />
          </div>
          <div className="h-3 w-48 max-w-full rounded bg-muted" />
          <div className="space-y-3 pt-2">
            {RADAR_ENTITY_IDS.map((id) => (
              <div key={id} className="flex items-center justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="h-3.5 w-32 rounded bg-muted" />
                  <div className="h-3 w-24 rounded bg-muted" />
                </div>
                <div className="h-5 w-14 rounded-full bg-muted" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

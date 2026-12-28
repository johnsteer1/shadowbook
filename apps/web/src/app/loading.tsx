const KPI_SKELETON_IDS = ["k1", "k2", "k3", "k4"] as const;
const TWIN_SKELETON_IDS = ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"] as const;

export default function HomeLoading() {
  return (
    <div
      className="space-y-5 animate-pulse"
      aria-busy="true"
      aria-label="Loading Deal Digital Twins"
    >
      {/* Compact header skeleton */}
      <div className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center gap-2">
            <div className="h-7 w-56 rounded bg-muted" />
            <div className="h-5 w-36 rounded-md bg-muted" />
          </div>
          <div className="h-4 w-full max-w-xl rounded bg-muted" />
        </div>
        <div className="h-9 w-44 shrink-0 rounded-md bg-muted" />
      </div>

      {/* KPI strip skeleton */}
      <div className="space-y-2">
        <div className="h-3.5 w-32 rounded bg-muted" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {KPI_SKELETON_IDS.map((id) => (
            <div key={id} className="space-y-2 rounded-lg border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="h-3.5 w-24 rounded bg-muted" />
                <div className="h-4 w-4 rounded bg-muted" />
              </div>
              <div className="h-7 w-12 rounded bg-muted" />
              <div className="h-3 w-32 rounded bg-muted" />
            </div>
          ))}
        </div>
      </div>

      {/* Filter / sort toolbar skeleton */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="h-7 w-16 rounded-full bg-muted" />
          <div className="h-7 w-24 rounded-full bg-muted" />
          <div className="h-7 w-20 rounded-full bg-muted" />
          <div className="h-7 w-24 rounded-full bg-muted" />
        </div>
        <div className="flex items-center gap-2">
          <div className="h-8 w-56 rounded-md bg-muted" />
          <div className="h-8 w-40 rounded-md bg-muted" />
        </div>
      </div>

      {/* Card grid skeleton */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {TWIN_SKELETON_IDS.map((id) => (
          <div key={id} className="space-y-4 rounded-lg border border-border bg-card p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="h-5 w-24 rounded-md bg-muted" />
              <div className="h-5 w-20 rounded-md bg-muted" />
            </div>
            <div className="space-y-2">
              <div className="h-5 w-3/4 rounded bg-muted" />
              <div className="h-3.5 w-1/2 rounded bg-muted" />
            </div>
            <div className="space-y-1.5">
              <div className="h-3.5 w-full rounded bg-muted" />
              <div className="h-3.5 w-5/6 rounded bg-muted" />
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
              <div className="h-3.5 w-32 rounded bg-muted" />
              <div className="h-3.5 w-20 rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const RECENT_SKELETON_IDS = ["r1", "r2", "r3", "r4", "r5"] as const;

export default function ScreenerLoading() {
  return (
    <div
      className="space-y-4 animate-pulse"
      aria-busy="true"
      aria-label="Loading Red-Team Screener"
    >
      {/* Compact single-row header skeleton */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2.5">
        <div className="flex items-center gap-2.5">
          <div className="h-6 w-64 rounded-md bg-muted" />
          <div className="h-5 w-40 rounded-md bg-muted" />
        </div>
        <div className="h-4 w-72 max-w-full rounded bg-muted" />
      </div>

      {/* Collapsed composer command-bar skeleton (~52px) */}
      <div className="flex min-h-[52px] items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="h-5 w-48 rounded bg-muted" />
          <div className="h-6 w-28 rounded-md bg-muted" />
          <div className="h-6 w-32 rounded-md bg-muted" />
          <div className="h-6 w-36 rounded-md bg-muted" />
        </div>
        <div className="h-8 w-28 rounded-md bg-muted" />
      </div>

      {/* Asymmetric master-detail workspace skeleton */}
      <div className="grid items-start gap-5 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[300px_minmax(0,1fr)]">
        {/* Left rail: recent public screens skeleton */}
        <div className="rounded-lg border border-border bg-card shadow-xs">
          <div className="flex items-center justify-between px-3.5 py-3">
            <div className="h-5 w-44 rounded bg-muted" />
            <div className="h-7 w-7 rounded-md bg-muted" />
          </div>
          <div className="space-y-1.5 border-t border-border p-2.5">
            {RECENT_SKELETON_IDS.map((id) => (
              <div
                key={id}
                className="h-[64px] w-full rounded-md border border-border bg-muted/40"
              />
            ))}
          </div>
        </div>

        {/* Main canvas: executive report + primary analytical grid skeleton */}
        <div className="min-w-0 space-y-4">
          <div className="space-y-3.5 rounded-lg border border-l-4 border-l-muted border-border bg-card p-4 shadow-xs">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2">
                <div className="h-4 w-40 rounded bg-muted" />
                <div className="h-7 w-72 max-w-full rounded bg-muted" />
              </div>
              <div className="flex items-center gap-2">
                <div className="h-6 w-20 rounded-md bg-muted" />
                <div className="h-8 w-32 rounded-md bg-muted" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="h-16 rounded-md bg-muted" />
              <div className="h-16 rounded-md bg-muted" />
              <div className="h-16 rounded-md bg-muted" />
              <div className="h-16 rounded-md bg-muted" />
            </div>
            <div className="space-y-2 rounded-md border border-border/70 bg-muted/25 p-3">
              <div className="h-3 w-32 rounded bg-muted" />
              <div className="h-4 w-full rounded bg-muted" />
              <div className="h-4 w-11/12 rounded bg-muted" />
              <div className="h-4 w-4/5 rounded bg-muted" />
            </div>
          </div>

          <div className="grid items-start gap-4 2xl:grid-cols-2">
            <div className="rounded-lg border border-border bg-card shadow-xs">
              <div className="flex items-center justify-between px-4 py-3">
                <div className="h-5 w-40 rounded bg-muted" />
                <div className="h-4 w-4 rounded bg-muted" />
              </div>
              <div className="space-y-2.5 border-t border-border p-3.5">
                <div className="h-20 w-full rounded-md bg-muted/50" />
                <div className="h-20 w-full rounded-md bg-muted/50" />
                <div className="h-20 w-full rounded-md bg-muted/50" />
              </div>
            </div>

            <div className="rounded-lg border border-border bg-card shadow-xs">
              <div className="flex items-center justify-between px-4 py-3">
                <div className="h-5 w-56 rounded bg-muted" />
                <div className="h-4 w-4 rounded bg-muted" />
              </div>
              <div className="space-y-2.5 border-t border-border p-3.5">
                <div className="h-20 w-full rounded-md bg-muted/50" />
                <div className="h-20 w-full rounded-md bg-muted/50" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

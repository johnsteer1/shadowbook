const HYPOTHESIS_SKELETON_IDS = ["h1", "h2", "h3", "h4"] as const;
const EVENT_SKELETON_IDS = ["e1", "e2", "e3"] as const;

export default function PermalinkBriefLoading() {
  return (
    <div
      className="mx-auto max-w-5xl space-y-5 animate-pulse"
      aria-busy="true"
      aria-label="Loading Executive Brief"
    >
      {/* Action Bar Skeleton */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <div className="h-4 w-32 rounded bg-muted" />
          <div className="h-4 w-px bg-border" />
          <div className="h-5 w-28 rounded-full bg-muted" />
        </div>
        <div className="flex items-center gap-2">
          <div className="h-8 w-32 rounded-md bg-muted" />
          <div className="h-8 w-32 rounded-md bg-muted" />
        </div>
      </div>

      {/* Masthead Skeleton */}
      <div className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-6">
        <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
          <div className="h-3.5 w-64 max-w-full rounded bg-muted" />
          <div className="h-3.5 w-36 rounded bg-muted" />
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <div className="h-5 w-24 rounded-full bg-muted" />
            <div className="h-5 w-20 rounded-full bg-muted" />
          </div>
          <div className="h-8 w-2/3 max-w-md rounded-md bg-muted" />
          <div className="h-4 w-full max-w-xl rounded bg-muted" />
        </div>
        <div className="grid grid-cols-2 gap-4 border-t border-border pt-4 sm:grid-cols-4">
          {["k1", "k2", "k3", "k4"].map((id) => (
            <div key={id} className="space-y-2">
              <div className="h-3 w-24 rounded bg-muted" />
              <div className="h-6 w-16 rounded bg-muted" />
            </div>
          ))}
        </div>
      </div>

      {/* Executive Thesis Skeleton */}
      <div className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-6">
        <div className="h-3.5 w-72 max-w-full rounded bg-muted" />
        <div className="space-y-2">
          <div className="h-3.5 w-full rounded bg-muted" />
          <div className="h-3.5 w-11/12 rounded bg-muted" />
          <div className="h-3.5 w-4/5 rounded bg-muted" />
        </div>
        <div className="space-y-2 border-t border-border pt-4">
          <div className="h-3.5 w-full rounded bg-muted" />
          <div className="h-3.5 w-10/12 rounded bg-muted" />
        </div>
      </div>

      {/* Hypotheses Table Skeleton */}
      <div className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-6">
        <div className="space-y-1.5">
          <div className="h-3.5 w-64 max-w-full rounded bg-muted" />
          <div className="h-3 w-80 max-w-full rounded bg-muted" />
        </div>
        <div className="space-y-3 border-t border-border pt-3">
          {HYPOTHESIS_SKELETON_IDS.map((id) => (
            <div key={id} className="flex items-start justify-between gap-4">
              <div className="flex-1 space-y-1.5">
                <div className="h-3.5 w-1/2 rounded bg-muted" />
                <div className="h-3 w-4/5 rounded bg-muted" />
              </div>
              <div className="flex shrink-0 items-center gap-4">
                <div className="h-3.5 w-12 rounded bg-muted" />
                <div className="h-3.5 w-12 rounded bg-muted" />
                <div className="h-5 w-20 rounded-full bg-muted" />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Key Events Skeleton */}
      <div className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-6">
        <div className="h-3.5 w-56 rounded bg-muted" />
        <div className="space-y-4">
          {EVENT_SKELETON_IDS.map((id) => (
            <div key={id} className="space-y-2 rounded-md border border-border bg-muted/15 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="h-5 w-20 rounded-full bg-muted" />
                <div className="h-3 w-32 rounded bg-muted" />
              </div>
              <div className="h-4 w-3/4 rounded bg-muted" />
              <div className="space-y-1.5">
                <div className="h-3 w-full rounded bg-muted" />
                <div className="h-3 w-5/6 rounded bg-muted" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

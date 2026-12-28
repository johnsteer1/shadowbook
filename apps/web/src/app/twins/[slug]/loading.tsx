export default function TwinDetailLoading() {
  return (
    <div
      className="space-y-4 animate-pulse"
      aria-busy="true"
      aria-label="Loading Deal Digital Twin"
    >
      {/* Compact Header */}
      <div className="space-y-3 border-b border-border pb-4">
        <div className="flex items-center gap-2">
          <div className="h-4 w-20 rounded bg-muted" />
          <div className="h-5 w-24 rounded-full bg-muted" />
          <div className="h-5 w-28 rounded-full bg-muted" />
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-2">
            <div className="h-7 w-80 max-w-full rounded-md bg-muted" />
            <div className="h-4 w-64 max-w-full rounded bg-muted" />
          </div>
          <div className="flex items-center gap-2">
            <div className="h-9 w-32 rounded-md bg-muted" />
            <div className="h-9 w-40 rounded-md bg-muted" />
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="h-9 flex-1 rounded-md bg-muted" />
          <div className="h-9 w-40 rounded-md bg-muted" />
        </div>
      </div>

      {/* 4-Metric KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="h-[68px] rounded-lg border border-border bg-card" />
        <div className="h-[68px] rounded-lg border border-border bg-card" />
        <div className="h-[68px] rounded-lg border border-border bg-card" />
        <div className="h-[68px] rounded-lg border border-border bg-card" />
      </div>

      {/* Thesis Collapsible */}
      <div className="h-24 rounded-lg border border-border bg-card" />

      {/* 12-column Workspace (7 / 5 split) */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <div className="h-64 rounded-lg border border-border bg-card" />
          <div className="h-72 rounded-lg border border-border bg-card" />
        </div>
        <div className="space-y-4 lg:col-span-5">
          <div className="h-56 rounded-lg border border-border bg-card" />
          <div className="h-64 rounded-lg border border-border bg-card" />
        </div>
      </div>
    </div>
  );
}

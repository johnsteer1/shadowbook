export default function TwinDetailLoading() {
  return (
    <div
      className="space-y-4 animate-pulse"
      aria-busy="true"
      aria-label="Loading Deal Digital Twin"
    >
      {/* Compact Header + Integrated Deep Research Command Bar */}
      <div className="space-y-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="h-4 w-20 rounded bg-muted" />
          <div className="h-5 w-24 rounded-full bg-muted" />
          <div className="h-5 w-28 rounded-full bg-muted" />
        </div>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-2">
            <div className="h-7 w-80 max-w-full rounded-md bg-muted" />
            <div className="h-4 w-64 max-w-full rounded bg-muted" />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="h-9 w-36 rounded-md bg-muted" />
          </div>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="h-9 min-w-0 flex-1 rounded-md bg-muted" />
          <div className="flex shrink-0 items-center gap-2">
            <div className="h-9 w-[92px] rounded-md bg-muted" />
            <div className="h-9 w-[168px] rounded-md bg-muted" />
          </div>
        </div>
      </div>

      {/* 4-Metric KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="h-[68px] rounded-lg border border-border bg-card" />
        <div className="h-[68px] rounded-lg border border-border bg-card" />
        <div className="h-[68px] rounded-lg border border-border bg-card" />
        <div className="h-[68px] rounded-lg border border-border bg-card" />
      </div>

      {/* Collapsed Thesis Bar (1-line preview) */}
      <div className="flex h-[52px] items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 sm:px-5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="h-4 w-4 shrink-0 rounded bg-muted" />
          <div className="h-4 w-56 max-w-full rounded bg-muted" />
          <div className="hidden h-4 min-w-0 flex-1 rounded bg-muted/70 sm:block" />
        </div>
        <div className="h-4 w-4 shrink-0 rounded bg-muted" />
      </div>

      {/* Mobile workspace tabs */}
      <div className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-muted/30 p-1 lg:hidden">
        <div className="h-7 rounded-md bg-muted" />
        <div className="h-7 rounded-md bg-muted" />
        <div className="h-7 rounded-md bg-muted" />
      </div>

      {/* 12-column Workspace (7 / 5 split, natural flow) */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <div className="h-44 rounded-lg border border-border bg-card" />
          <div className="h-44 rounded-lg border border-border bg-card" />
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

import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function EvalsPage() {
  return (
    <div className="space-y-6">
      <div className="space-y-1.5 border-b border-border pb-5">
        <Badge variant="outline">Unit Economics &amp; Calibration</Badge>
        <h1 className="text-2xl font-semibold tracking-tight">
          Live Unit Economics &amp; Eval Console
        </h1>
        <p className="text-sm text-muted-foreground">
          Real-time Parallel API and OpenRouter cost tracking, agent run traces, and human
          calibration metrics.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Eval Console Ready for Phase 1 PR #4</CardTitle>
          <CardDescription>
            Ledger accounting is active in the API. Interactive economics and calibration dashboards
            launch in PR #4.
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}

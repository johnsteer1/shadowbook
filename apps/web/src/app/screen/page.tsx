import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function ScreenerPage() {
  return (
    <div className="space-y-6">
      <div className="space-y-1.5 border-b border-border pb-5">
        <Badge variant="outline">Public Red-Team Screener</Badge>
        <h1 className="text-2xl font-semibold tracking-tight">60-Second Public Deal Screener</h1>
        <p className="text-sm text-muted-foreground">
          Live SSE screening powered by Parallel search &amp; extraction and Pydantic AI.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Screener Module Ready for Phase 1 PR #2</CardTitle>
          <CardDescription>
            The foundation route and SSE proxy are active. Interactive streaming screening launches
            in PR #2.
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}

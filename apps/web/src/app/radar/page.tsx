import { Badge } from "@/components/ui/badge";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function RadarPage() {
  return (
    <div className="space-y-6">
      <div className="space-y-1.5 border-b border-border pb-5">
        <Badge variant="outline">Alt-Data Radar</Badge>
        <h1 className="text-2xl font-semibold tracking-tight">Compounding Public Alt-Data Radar</h1>
        <p className="text-sm text-muted-foreground">
          Five compounding public signal tracks across permits, zoning, SEC filings, hiring
          velocity, and distress indicators.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Alt-Data Radar Module Ready for Phase 1 PR #4</CardTitle>
          <CardDescription>
            Database schema and OpenAPI contracts are active. Interactive signal charts launch in PR
            #4.
          </CardDescription>
        </CardHeader>
      </Card>
    </div>
  );
}

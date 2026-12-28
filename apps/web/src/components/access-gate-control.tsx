"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api/client";
import { Lock, Unlock } from "lucide-react";
import { useEffect, useState } from "react";

export function AccessGateControl() {
  const [unlocked, setUnlocked] = useState(false);
  const [gateConfigured, setGateConfigured] = useState(true);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    apiClient
      .GET("/api/auth/status")
      .then(({ data }) => {
        if (!active || !data) return;
        setUnlocked(data.unlocked);
        setGateConfigured(data.gate_configured);
      })
      .catch(() => {
        // Non-blocking if API is temporarily unavailable during SSR/startup
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleUnlock(event: React.FormEvent) {
    event.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    const { data, error: apiError } = await apiClient.POST("/api/auth/unlock", {
      body: { access_code: code.trim() },
    });
    setBusy(false);
    if (apiError || !data?.unlocked) {
      setError("Invalid access code.");
      return;
    }
    setUnlocked(true);
    setCode("");
    setOpen(false);
  }

  async function handleLock() {
    setBusy(true);
    await apiClient.POST("/api/auth/logout");
    setUnlocked(false);
    setBusy(false);
  }

  if (!gateConfigured) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
        <Unlock className="h-3.5 w-3.5" />
        Open Mode
      </span>
    );
  }

  if (unlocked) {
    return (
      <Button variant="outline" size="sm" onClick={handleLock} disabled={busy}>
        <Unlock className="h-3.5 w-3.5 text-emerald-700" />
        Paid Triggers Unlocked
      </Button>
    );
  }

  return (
    <div className="relative">
      <Button variant="outline" size="sm" onClick={() => setOpen((prev) => !prev)}>
        <Lock className="h-3.5 w-3.5" />
        Unlock Paid Triggers
      </Button>
      {open ? (
        <div className="absolute right-0 top-11 z-50 w-72 rounded-lg border border-border bg-card p-4 shadow-lg">
          <p className="text-xs font-medium text-foreground">Operator Access Code</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Read-only showcase pages are open. Enter the access code to run live screening or deep
            research.
          </p>
          <form onSubmit={handleUnlock} className="mt-3 space-y-2">
            <Input
              type="password"
              placeholder="Access code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="current-password"
            />
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? "Verifying..." : "Unlock"}
              </Button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}

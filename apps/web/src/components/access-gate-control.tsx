"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api/client";
import { Lock, Unlock } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export function AccessGateControl() {
  const [unlocked, setUnlocked] = useState(false);
  const [gateConfigured, setGateConfigured] = useState(true);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const accessChanged = useRef(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }
    function handleMouseDown(event: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handleMouseDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handleMouseDown);
    };
  }, [open]);

  useEffect(() => {
    let active = true;
    apiClient
      .GET("/api/auth/status")
      .then(({ data }) => {
        if (!active || !data || accessChanged.current) return;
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
    try {
      const { data, error: apiError } = await apiClient.POST("/api/auth/unlock", {
        body: { access_code: code.trim() },
      });
      if (apiError || !data?.unlocked) {
        setError("Invalid access code.");
        return;
      }
      accessChanged.current = true;
      setUnlocked(true);
      setCode("");
      setOpen(false);
    } catch {
      setError("Network error while verifying access code. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  async function handleLock() {
    setBusy(true);
    setError(null);
    try {
      const { data, error: apiError } = await apiClient.POST("/api/auth/logout");
      if (apiError || data?.unlocked !== false) {
        setError("Unable to lock session. Please retry.");
        return;
      }
      accessChanged.current = true;
      setUnlocked(false);
    } catch {
      setError("Network error while locking session. Please retry.");
    } finally {
      setBusy(false);
    }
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
      <div className="flex items-center gap-2">
        {error ? <span className="text-xs text-destructive">{error}</span> : null}
        <Button variant="outline" size="sm" onClick={handleLock} disabled={busy}>
          <Unlock className="h-3.5 w-3.5 text-emerald-700" />
          Paid Triggers Unlocked
        </Button>
      </div>
    );
  }

  return (
    <div ref={popoverRef} className="relative">
      <Button variant="outline" size="sm" onClick={() => setOpen((prev) => !prev)}>
        <Lock className="h-3.5 w-3.5" />
        Unlock Paid Triggers
      </Button>
      {open ? (
        <dialog
          open
          aria-label="Operator Access Code"
          className="absolute left-auto right-0 top-11 z-50 m-0 w-72 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg"
        >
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
        </dialog>
      ) : null}
    </div>
  );
}

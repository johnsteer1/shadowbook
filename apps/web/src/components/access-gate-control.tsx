"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api/client";
import { Lock, Unlock } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export function AccessGateControl() {
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [gateConfigured, setGateConfigured] = useState(true);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const accessChanged = useRef(false);
  const wasOpen = useRef(false);
  const restoreFocusRef = useRef(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    }
    function handleMouseDown(event: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        restoreFocusRef.current = false;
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

  // Move focus to the code input on open and restore focus to the trigger on close.
  useEffect(() => {
    if (open) {
      restoreFocusRef.current = true;
      popoverRef.current?.querySelector<HTMLInputElement>("input[type=password]")?.focus();
    } else if (wasOpen.current && restoreFocusRef.current) {
      popoverRef.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  // After an explicit lock, return focus to the unlock trigger.
  useEffect(() => {
    if (statusLoaded && gateConfigured && !unlocked && accessChanged.current) {
      popoverRef.current?.querySelector<HTMLButtonElement>("button[aria-haspopup]")?.focus();
    }
  }, [statusLoaded, gateConfigured, unlocked]);

  useEffect(() => {
    let active = true;
    apiClient
      .GET("/api/auth/status")
      .then(({ data }) => {
        if (!active) return;
        if (data && !accessChanged.current) {
          setUnlocked(data.unlocked);
          setGateConfigured(data.gate_configured);
        }
        setStatusLoaded(true);
      })
      .catch(() => {
        // Non-blocking if API is temporarily unavailable during SSR/startup
        if (active) setStatusLoaded(true);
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

  // Avoid flashing "Unlock Paid Triggers" (and width shifts) before auth status resolves.
  if (!statusLoaded) {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-8 w-28 shrink-0 animate-pulse rounded-md bg-muted sm:w-36"
      />
    );
  }

  if (!gateConfigured) {
    return (
      <span className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-muted px-2.5 text-xs font-medium text-muted-foreground">
        {unlocked ? (
          <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        {unlocked ? "Open Mode" : "Paid Triggers Unavailable"}
      </span>
    );
  }

  if (unlocked) {
    return (
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
        <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 text-xs font-medium text-emerald-800">
          <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sm:hidden">Unlocked</span>
          <span className="hidden sm:inline">Paid Triggers Unlocked</span>
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={handleLock}
          disabled={busy}
          aria-label="Lock paid triggers"
        >
          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
          Lock
        </Button>
        {error ? (
          <span
            role="alert"
            className="max-w-[15rem] basis-full text-right text-[11px] leading-tight text-destructive sm:max-w-[11rem]"
          >
            {error}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div ref={popoverRef} className="relative shrink-0">
      <Button
        variant="outline"
        size="sm"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? "access-gate-dialog" : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Lock className="h-3.5 w-3.5" aria-hidden="true" />
        <span>
          Unlock<span className="sr-only sm:not-sr-only"> Paid Triggers</span>
        </span>
      </Button>
      {open ? (
        <dialog
          id="access-gate-dialog"
          open
          aria-label="Operator Access Code"
          className="absolute left-auto right-0 top-10 z-50 m-0 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg"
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
              aria-label="Operator access code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="current-password"
              disabled={busy}
            />
            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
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

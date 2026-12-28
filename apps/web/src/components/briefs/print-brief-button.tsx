"use client";

import { Button } from "@/components/ui/button";
import { Check, Link2, Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface PrintBriefButtonProps {
  briefId: string;
}

export function PrintBriefButton({ briefId }: PrintBriefButtonProps) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [copying, setCopying] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  function scheduleReset() {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      setCopyState("idle");
    }, 2500);
  }

  async function handleCopyPermalink() {
    setCopying(true);
    try {
      const targetUrl = typeof window !== "undefined" ? window.location.href : `/briefs/${briefId}`;
      if (!navigator.clipboard) {
        setCopyState("error");
        scheduleReset();
        return;
      }
      await navigator.clipboard.writeText(targetUrl);
      setCopyState("copied");
      scheduleReset();
    } catch {
      setCopyState("error");
      scheduleReset();
    } finally {
      setCopying(false);
    }
  }

  function handlePrint() {
    if (typeof window !== "undefined") {
      window.print();
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={copying}
        onClick={() => void handleCopyPermalink()}
      >
        {copyState === "copied" ? (
          <>
            <Check className="h-3.5 w-3.5 text-emerald-700" />
            Permalink Copied
          </>
        ) : copyState === "error" ? (
          <>
            <Link2 className="h-3.5 w-3.5 text-destructive" />
            Copy Failed
          </>
        ) : (
          <>
            <Link2 className="h-3.5 w-3.5" />
            Copy Permalink
          </>
        )}
      </Button>

      <Button type="button" variant="default" size="sm" onClick={handlePrint}>
        <Printer className="h-3.5 w-3.5" />
        Print / Save PDF
      </Button>
    </div>
  );
}

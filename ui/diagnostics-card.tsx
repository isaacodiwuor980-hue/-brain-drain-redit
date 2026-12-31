import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { collectDeviceDiagnostics } from "@/lib/device-diagnostics";
import { formatBytes, formatDiagnostics, type DiagnosticsReport } from "@/lib/diagnostics";

/**
 * Settings → Advanced → Diagnostics.
 *
 * It reports what this browser actually holds for the signed-in account: the build
 * tag the page was served with, storage use where the browser exposes it, and per
 * store record counts. Anything the device cannot report is listed as unavailable
 * instead of being shown as a zero, and nothing is uploaded.
 */
export function DiagnosticsCard({ ownerId }: { ownerId: string | null }) {
  const { toast } = useToast();
  const [report, setReport] = useState<DiagnosticsReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      setReport(await collectDeviceDiagnostics(ownerId));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Diagnostics could not be read.");
    } finally {
      setBusy(false);
    }
  }, [ownerId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const next = await collectDeviceDiagnostics(ownerId);
        if (active) setReport(next);
      } catch (caught) {
        if (active)
          setError(caught instanceof Error ? caught.message : "Diagnostics could not be read.");
      }
    })();
    return () => {
      active = false;
    };
  }, [ownerId]);

  const copy = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(formatDiagnostics(report));
      toast({
        title: "Diagnostics copied",
        description: "Plain text, read from this browser only.",
      });
    } catch {
      toast({
        title: "Couldn't copy diagnostics",
        description: "This browser blocked clipboard access. The report is shown here instead.",
        variant: "destructive",
      });
    }
  };

  return (
    <div className="rounded-xl border border-border/60 bg-muted/10 p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">Diagnostics</h3>
          <p className="text-xs text-muted-foreground">
            Read from this device for the active account. Nothing is uploaded.
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refresh()}
            disabled={busy}
            aria-label="Refresh diagnostics"
          >
            {busy ? "Reading…" : "Refresh"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void copy()}
            disabled={!report}
            aria-label="Copy diagnostics report"
          >
            Copy report
          </Button>
        </div>
      </div>

      {error && <p className="text-xs text-destructive">{error}</p>}

      {report && (
        <dl className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
          <div className="flex justify-between gap-2 sm:col-span-2">
            <dt className="text-muted-foreground">Build tag</dt>
            <dd className="font-mono">{report.appVersion ?? "not declared by this build"}</dd>
          </div>
          <div className="flex justify-between gap-2 sm:col-span-2">
            <dt className="text-muted-foreground">Environment</dt>
            <dd className="font-mono">{report.environment}</dd>
          </div>
          <div className="flex justify-between gap-2 sm:col-span-2">
            <dt className="text-muted-foreground">Storage used</dt>
            <dd className="font-mono">
              {report.storage
                ? `${formatBytes(report.storage.usedBytes)} of ${formatBytes(report.storage.quotaBytes)}`
                : "not reported by this browser"}
            </dd>
          </div>
          {report.stores.map((store) => (
            <div key={store.name} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{store.name}</dt>
              <dd className="font-mono">{store.count}</dd>
            </div>
          ))}
        </dl>
      )}

      {report && report.unavailable.length > 0 && (
        <ul className="list-disc pl-4 text-[11px] text-muted-foreground">
          {report.unavailable.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}

      {!ownerId && (
        <p className="text-[11px] text-muted-foreground">
          Sign in to count this account's local records. Storage use is reported either way.
        </p>
      )}
    </div>
  );
}

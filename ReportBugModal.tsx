import { useState } from "react";
import { Bug, AlertCircle, CheckCircle2, Copy, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useTimeout } from "@/hooks/use-timeout";
import { appendLocalBugReport } from "@/lib/bug-report-storage";
import { safeStorage } from "@/lib/safe-storage";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

interface ReportBugModalProps {
  trigger?: React.ReactNode;
  defaultError?: string;
  isOpen?: boolean;
  onClose?: () => void;
}

export function ReportBugModal({ trigger, defaultError = "", isOpen: controlledIsOpen, onClose: controlledOnClose }: ReportBugModalProps) {
  const [internalIsOpen, setInternalIsOpen] = useState(false);
  const isControlled = controlledIsOpen !== undefined;
  const isOpen = isControlled ? controlledIsOpen : internalIsOpen;
  const setIsOpen = (open: boolean) => {
    if (isControlled) {
      if (!open && controlledOnClose) controlledOnClose();
    } else {
      setInternalIsOpen(open);
      if (!open && controlledOnClose) controlledOnClose();
    }
  };

  const [description, setDescription] = useState("");
  const [email, setEmail] = useState("");
  const [severity, setSeverity] = useState<"low" | "medium" | "high" | "critical">("medium");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const { toast } = useToast();
  const { schedule: scheduleSuccessReset } = useTimeout();

  const buildReportSummary = () => {
    return JSON.stringify(
      {
        severity,
        description: description.trim() || "(no description entered)",
        email: email.trim() || null,
        defaultError: defaultError || null,
        url: typeof window !== "undefined" ? window.location.href : null,
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : null,
        capturedAt: new Date().toISOString(),
      },
      null,
      2,
    );
  };

  const handleCopyDiagnostics = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard access is unavailable in this browser.");
      }
      await navigator.clipboard.writeText(buildReportSummary());
      toast({
        title: "Diagnostic summary copied",
        description: "Paste it into an email or message to share with the team.",
      });
    } catch (err: unknown) {
      toast({
        title: "Could not copy summary",
        description: err instanceof Error ? err.message : "Copy is not available here.",
        variant: "destructive",
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim()) {
      toast({ title: "Description Required", description: "Please describe the issue you encountered.", variant: "destructive" });
      return;
    }

    setIsSubmitting(true);
    try {
      const reportId = `bug_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const report = {
        id: reportId,
        description: description.trim(),
        email: email.trim() || null,
        severity,
        defaultError,
        userAgent: navigator.userAgent,
        timestamp: Date.now(),
        url: window.location.href,
        status: "saved_locally",
      };

      // This modal has no connected support API yet. Persist locally and only
      // report success after localStorage confirms the write.
      const storageKey = "brain_builder_bug_reports";
      const nextReports = appendLocalBugReport(safeStorage.getItemStrict(storageKey), report);
      safeStorage.setItemStrict(storageKey, nextReports);

      setIsSuccess(true);
      toast({
        title: "Saved on this device",
        description: "The report is stored locally. It has not been sent to support.",
      });

      scheduleSuccessReset(() => {
        setIsSuccess(false);
        setDescription("");
        setEmail("");
        setIsOpen(false);
      }, 1500);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      toast({
        title: "Could not save report",
        description: message || "Could not save bug report. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      {!isControlled && (
        <DialogTrigger asChild>
          {trigger || (
            <Button variant="outline" size="sm" className="gap-2 text-xs font-medium">
              <Bug className="w-4 h-4 text-destructive" />
              <span>Report Bug</span>
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent className="max-w-md w-full">
        <DialogHeader>
          <div className="flex items-center gap-2 mb-1">
            <div className="p-2 rounded-xl bg-destructive/10 text-destructive">
              <Bug className="w-5 h-5" />
            </div>
            <div>
              <DialogTitle className="text-lg font-bold">Report an Issue</DialogTitle>
              <DialogDescription className="text-xs">
                Help us improve MindSpool by reporting errors or unexpected behavior.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {isSuccess ? (
          <div className="py-8 flex flex-col items-center justify-center text-center space-y-3">
            <CheckCircle2 className="w-12 h-12 text-emerald-500 animate-in zoom-in" />
            <div className="font-semibold text-base">Saved Locally</div>
            <p className="text-xs text-muted-foreground max-w-xs">
              This report is saved on this device only. It has not been sent to support.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 pt-2">
            {defaultError && (
              <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-xs text-destructive flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="flex-1 overflow-hidden font-mono">
                  <span className="font-semibold">Captured Error:</span> {defaultError}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">What went wrong?</label>
              <Textarea
                placeholder="Describe the steps to reproduce or what you expected to happen..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="resize-none h-24 text-xs"
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">Severity</label>
                <select
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as "low" | "medium" | "high" | "critical")}
                  className="w-full h-9 rounded-md border border-border/60 bg-background px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  <option value="low">Low (Minor Glitch)</option>
                  <option value="medium">Medium (Annoying)</option>
                  <option value="high">High (Feature Broken)</option>
                  <option value="critical">Critical (Crash / Data Loss)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">Email (Optional)</label>
                <Input
                  type="email"
                  placeholder="name@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <p className="text-[11px] text-muted-foreground rounded-lg border border-border/50 bg-muted/40 px-3 py-2">
              No support inbox is connected yet. Saving keeps a copy in this browser only; use{" "}
              <span className="font-medium text-foreground">Copy Summary</span> to share diagnostics directly.
            </p>

            <DialogFooter className="pt-2 gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCopyDiagnostics}
                disabled={isSubmitting}
                className="gap-1.5 mr-auto"
              >
                <Copy className="w-3.5 h-3.5" aria-hidden />
                <span>Copy Summary</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setIsOpen(false)}
                disabled={isSubmitting}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={isSubmitting} className="gap-2">
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <span>Save Locally</span>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

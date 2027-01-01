import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { listBlockedAccounts, unblockAccount, type BlockedAccount } from "@/lib/api/blocks";

/** The accounts this person has blocked, each with an Unblock button. */
export function BlockedAccountsCard({ ownerId }: { ownerId: string }) {
  const [blocks, setBlocks] = useState<BlockedAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setBlocks(null);
    setError(null);
    listBlockedAccounts()
      .then((rows) => { if (active) setBlocks(rows); })
      .catch(() => { if (active) setError("Your blocked list could not be loaded."); });
    return () => { active = false; };
  }, [ownerId]);

  const unblock = async (userId: string) => {
    setBusyId(userId);
    setError(null);
    try {
      await unblockAccount(userId);
      setBlocks((rows) => rows?.filter((row) => row.userId !== userId) ?? rows);
    } catch {
      setError("That account could not be unblocked. Please try again.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section aria-label="Blocked accounts" className="space-y-2">
      <h3 className="text-sm font-semibold">Blocked accounts</h3>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {blocks === null && !error && <p className="text-xs text-muted-foreground">Loading…</p>}
      {blocks?.length === 0 && <p className="text-xs text-muted-foreground">You have not blocked anyone.</p>}
      {blocks?.map((row) => {
        const name = row.displayName || row.username || "Unnamed account";
        return (
          <div key={row.userId} className="flex items-center justify-between gap-3">
            <span className="truncate text-sm">{name}</span>
            <Button variant="outline" size="sm" disabled={busyId === row.userId}
              aria-label={`Unblock ${name}`} onClick={() => void unblock(row.userId)}>
              Unblock
            </Button>
          </div>
        );
      })}
    </section>
  );
}

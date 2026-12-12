"use client";

import { CloudOff, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui";
import { useWorkspace } from "@/components/workspace";

/** Offline and waiting-to-sync status for a signed-in user. */
export function SyncBanner() {
  const { mode, offline, pendingSync, syncError, syncNow, discardPending } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  if (mode !== "user" || (!offline && pendingSync === 0)) return null;
  const waiting = pendingSync === 1 ? "1 new transaction is waiting to sync." : pendingSync > 1 ? `${pendingSync} new transactions are waiting to sync.` : "";
  return (
    <div role="status" className="mb-4 grid gap-2 rounded-2xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning">
      <p className="flex items-start gap-2 font-medium">
        <CloudOff aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          {offline ? "You're offline. Showing what was saved on this device; you can still add transactions. " : ""}
          {waiting}
        </span>
      </p>
      {syncError ? <p className="text-xs">One could not be saved: {syncError}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void syncNow().finally(() => setBusy(false));
          }}
        >
          <RefreshCw aria-hidden="true" className={busy ? "animate-spin" : undefined} /> {pendingSync > 0 ? "Sync now" : "Try again"}
        </Button>
        {syncError && pendingSync > 0 ? (
          confirmDiscard ? (
            <Button type="button" size="sm" variant="destructive" onClick={() => { discardPending(); setConfirmDiscard(false); }}>
              Discard {pendingSync === 1 ? "it" : `all ${pendingSync}`}
            </Button>
          ) : (
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDiscard(true)}>Discard waiting</Button>
          )
        ) : null}
      </div>
    </div>
  );
}

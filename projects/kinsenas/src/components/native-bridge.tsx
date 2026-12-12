"use client";

/**
 * Android-only work for a signed-in (or sample) workspace: keeps bill and payday notifications in step with
 * the data, handles a tapped notification or its "Mark paid" button, keeps the home screen widget current, and
 * opens files shared to Kinsenas. Renders only a short notice; in a browser every call is a no-op.
 */
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/workspace";
import { occurrenceInfo } from "@/lib/domain/bills";
import { todayISO } from "@/lib/domain/dates";
import { formatMoney, roundMoney } from "@/lib/domain/money";
import { periodContaining } from "@/lib/domain/periods";
import { SIGNED_OUT_WIDGET, widgetSummary } from "@/lib/domain/widget";
import { onReminderAction, REMINDERS_CHANGED, syncReminders, type ReminderAction } from "@/lib/native/reminders";
import { onShared, sharedKind, takeSharedFiles } from "@/lib/native/share";
import { updateWidget } from "@/lib/native/widget";

export function NativeBridge() {
  const workspace = useWorkspace();
  const { mode, data, openDialog } = workspace;
  const router = useRouter();
  const ready = (mode === "user" || mode === "sample") && data !== null;
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // Actions that arrive before the workspace has loaded (the app was opened by the notification) wait here.
  const pendingAction = useRef<ReminderAction | null>(null);
  const workspaceRef = useRef(workspace);
  useEffect(() => {
    workspaceRef.current = workspace;
  });

  useEffect(() => {
    const changed = () => setSettingsVersion((value) => value + 1);
    window.addEventListener(REMINDERS_CHANGED, changed);
    return () => window.removeEventListener(REMINDERS_CHANGED, changed);
  }, []);

  // Planned again whenever the data or the settings change (debounced: saving several rows is one sync).
  useEffect(() => {
    if (!ready || !data) return;
    const timer = window.setTimeout(() => {
      void syncReminders(data).catch(() => undefined);
      void updateWidget(widgetSummary(data, todayISO())).catch(() => undefined);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [ready, data, settingsVersion]);

  useEffect(() => {
    if (mode === "signed-out") void updateWidget(SIGNED_OUT_WIDGET).catch(() => undefined);
  }, [mode]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  /** "Mark paid": records the bill's remaining amount today when the bill has an account, category and bucket; otherwise opens the payment form. */
  async function markPaid(billId: string, dueDate: string) {
    const current = workspaceRef.current;
    const currentData = current.data;
    if (!currentData) return;
    const bill = currentData.bills.find((item) => item.id === billId);
    router.push("/planner");
    if (!bill) {
      setNotice("That bill no longer exists.");
      return;
    }
    const info = occurrenceInfo(bill, dueDate, currentData);
    if (info.state === "paid" || info.state === "skipped") {
      setNotice(`${bill.name} is already marked ${info.state}.`);
      return;
    }
    const active = <T extends { id: string; archived: boolean }>(list: T[], id: string | null) => (id && list.some((item) => item.id === id && !item.archived) ? id : null);
    const accountId = active(currentData.accounts, bill.accountId);
    const categoryId = active(currentData.categories, bill.categoryId);
    const bucketId = active(currentData.buckets, bill.bucketId);
    const period = periodContaining(currentData.paydays, dueDate);
    if (!accountId || !categoryId || !bucketId || !period) {
      openDialog({ kind: "link-bill", billId, occurrenceDate: dueDate });
      return;
    }
    const amount = roundMoney(Math.max(0, info.expected - info.paid));
    const result = await current.payBill({
      billId,
      occurrenceDate: dueDate,
      periodStart: period.start,
      expense: { type: "expense", amount, date: todayISO(), accountId, categoryId, bucketId, payee: bill.name, splits: [] },
    });
    if (result.ok) setNotice(`${bill.name} marked paid: ${formatMoney(amount, currentData.currency)} recorded today.`);
    else openDialog({ kind: "link-bill", billId, occurrenceDate: dueDate });
  }

  function act(action: ReminderAction) {
    if (action.kind === "open") {
      router.push(action.route);
      return;
    }
    if (!workspaceRef.current.data) {
      pendingAction.current = action;
      return;
    }
    void markPaid(action.billId, action.dueDate);
  }

  useEffect(() => {
    if (!ready || !pendingAction.current) return;
    const action = pendingAction.current;
    pendingAction.current = null;
    if (action.kind === "paid") void markPaid(action.billId, action.dueDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the workspace becomes ready
  }, [ready]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void onReminderAction((action) => act(action)).then((off) => (cancelled ? off() : (stop = off)));
    return () => {
      cancelled = true;
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one listener for the app's lifetime
  }, []);

  useEffect(() => {
    if (!ready) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    const open = async () => {
      const files = await takeSharedFiles().catch(() => [] as File[]);
      if (cancelled || files.length === 0) return;
      openDialog(sharedKind(files) === "images" ? { kind: "shared", files } : { kind: "import", files });
    };
    // A share that launched the app waits until the workspace is ready; later shares arrive as events.
    void open();
    void onShared(() => void open()).then((off) => (cancelled ? off() : (stop = off)));
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [ready, openDialog]);

  if (!notice) return null;
  return (
    <p role="status" className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md rounded-xl bg-foreground px-4 py-3 text-sm text-surface shadow-pop">
      {notice}
    </p>
  );
}

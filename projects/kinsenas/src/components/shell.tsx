"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  CalendarDays,
  ChevronDown,
  Gauge,
  Landmark,
  LayoutDashboard,
  LogOut,
  PieChart,
  Plus,
  Receipt,
  ScanLine,
  Settings,
  CalendarCheck,
  UserRound,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { activeAccounts } from "@/lib/domain/ledger";
import { Button, Menu, MenuItem, MenuSeparator, Sheet, SheetRow } from "@/components/ui";
import { DialogHost } from "@/components/dialogs";
import { NativeBridge } from "@/components/native-bridge";
import { SyncBanner } from "@/components/sync-banner";
import { useWorkspace, type DialogRequest } from "@/components/workspace";
import { dueSoonCount } from "@/lib/domain/bills";
import { todayISO } from "@/lib/domain/dates";

type NavItem = { href: string; label: string; icon: LucideIcon };

const PRIMARY_NAV: NavItem[] = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard },
  { href: "/transactions", label: "Transactions", icon: Receipt },
  { href: "/budgets", label: "Budgets", icon: PieChart },
  { href: "/planner", label: "Planner", icon: CalendarDays },
];

const SIDE_NAV: NavItem[] = [
  ...PRIMARY_NAV,
  { href: "/review", label: "Payday review", icon: CalendarCheck },
  { href: "/accounts", label: "Accounts", icon: Landmark },
  { href: "/settings", label: "Settings", icon: Settings },
];

type QuickKind = Extract<DialogRequest["kind"], "expense" | "income" | "transfer" | "limit" | "account">;

type QuickAction = { id: string; kind: QuickKind; label: string; icon: LucideIcon; scan?: boolean };

const QUICK_ACTIONS: QuickAction[] = [
  { id: "expense", kind: "expense", label: "Add expense", icon: ArrowUpRight },
  { id: "scan", kind: "expense", label: "Scan receipt", icon: ScanLine, scan: true },
  { id: "income", kind: "income", label: "Add income", icon: ArrowDownLeft },
  { id: "transfer", kind: "transfer", label: "Transfer money", icon: ArrowLeftRight },
  { id: "limit", kind: "limit", label: "Set payday limit", icon: Gauge },
  { id: "account", kind: "account", label: "Add account", icon: Landmark },
];

function isCurrent(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const workspace = useWorkspace();
  const dueSoon = workspace.data ? dueSoonCount(workspace.data, todayISO()) : 0;
  const [hydrated, setHydrated] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const fabRef = useRef<HTMLButtonElement>(null);
  useEffect(() => setHydrated(true), []);
  const live = hydrated && workspace.mode !== "loading";
  const accounts = live && workspace.data ? activeAccounts(workspace.data.accounts) : [];
  const canTransfer = accounts.length >= 2;
  const accountLabel = !live ? "Account" : workspace.mode === "sample" ? "Sample workspace" : workspace.email ?? "Account";

  useEffect(() => {
    if (hydrated && workspace.mode === "signed-out") router.replace("/");
  }, [hydrated, router, workspace.mode]);

  function openAction(action: QuickAction) {
    setActionsOpen(false);
    workspace.openDialog(action.kind === "expense" ? { kind: "expense", scan: action.scan } : { kind: action.kind });
  }

  if (hydrated && workspace.mode === "signed-out") {
    return <p role="status" className="p-6">Returning to sign in…</p>;
  }

  return (
    <div className="app-backdrop min-h-full md:grid md:grid-cols-[256px_minmax(0,1fr)] print:block">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[70] focus:rounded-xl focus:bg-surface focus:p-3">Skip to content</a>
      <aside className="sticky top-0 hidden h-screen print:!hidden flex-col border-r border-border bg-sidebar px-3 pt-4 pb-3 md:flex">
        <Brand />
        <p className="mt-7 px-3 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">Workspace</p>
        <nav aria-label="Primary" className="mt-2 grid gap-0.5">
          {SIDE_NAV.map((item) => {
            const current = isCurrent(pathname, item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={current ? "page" : undefined}
                className={`group relative flex h-10 items-center gap-3 rounded-xl px-3 text-sm transition-colors ${current ? "bg-surface font-semibold text-foreground shadow-card ring-1 ring-border" : "font-medium text-muted-foreground hover:bg-surface-muted hover:text-foreground"}`}
              >
                {current ? <span aria-hidden="true" className="absolute top-2.5 bottom-2.5 left-0 w-[3px] rounded-r-full bg-primary" /> : null}
                <Icon aria-hidden="true" className={`h-[18px] w-[18px] ${current ? "text-primary" : ""}`} />
                {item.label}
                {item.href === "/planner" ? <DueSoonBadge count={dueSoon} /> : null}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto grid gap-2 rounded-2xl border border-border bg-surface p-3 shadow-card">
          <p className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-highlight shadow-[0_0_0_3px_var(--highlight-soft)]" />
            Budget by payday
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">Every peso gets a job before the next kinsenas.</p>
        </div>
      </aside>
      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-[calc(3.5rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] print:hidden items-center justify-between gap-2 border-b border-border bg-background/85 px-4 backdrop-blur-lg md:hidden">
          <Brand compact />
          <AccountSheet label={accountLabel} />
        </header>
        <div className="sticky top-0 z-30 hidden h-16 border-b border-border/80 bg-background/80 backdrop-blur-lg md:block print:!hidden">
          <div className="mx-auto flex h-full w-full max-w-[1120px] items-center justify-end gap-2 px-8">
            <Menu
              trigger={
                <Button type="button">
                  <Plus aria-hidden="true" /> New <ChevronDown aria-hidden="true" />
                </Button>
              }
            >
              {QUICK_ACTIONS.map((action) => (
                <MenuItem key={action.id} icon={action.icon} disabled={action.kind === "transfer" && !canTransfer} onSelect={() => openAction(action)}>
                  <span className="flex min-w-0 flex-col">
                    {action.label}
                    {action.kind === "transfer" && !canTransfer ? <span className="text-xs text-muted-foreground">Needs 2 accounts</span> : null}
                  </span>
                </MenuItem>
              ))}
            </Menu>
            <AccountDropdown label={accountLabel} />
          </div>
        </div>
        <main
          id="content"
          className="mx-auto w-full min-w-0 max-w-[1120px] px-4 pt-4 pb-[calc(8.5rem+env(safe-area-inset-bottom))] md:px-8 md:pt-6 md:pb-12"
        >
          <SyncBanner />
          {children}
        </main>
        <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 z-40 print:hidden border-t border-border bg-surface/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-lg md:hidden">
          <ul className="grid h-16 grid-cols-4 px-2">
            {PRIMARY_NAV.map((item) => {
              const current = isCurrent(pathname, item.href);
              const Icon = item.icon;
              return (
                <li key={item.href} className="min-w-0">
                  <Link
                    href={item.href}
                    aria-current={current ? "page" : undefined}
                    className={`flex h-full min-w-0 flex-col items-center justify-center gap-1 text-[11px] ${current ? "font-semibold text-primary" : "font-medium text-muted-foreground"}`}
                  >
                    <span className={`relative grid h-7 w-12 place-items-center rounded-full transition-colors ${current ? "bg-primary-soft" : ""}`}>
                      <Icon aria-hidden="true" className="h-5 w-5" />
                      {item.href === "/planner" ? <DueSoonBadge count={dueSoon} compact /> : null}
                    </span>
                    <span className="max-w-full truncate">{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <button
          ref={fabRef}
          type="button"
          aria-label="Add transaction"
          aria-haspopup="dialog"
          aria-expanded={actionsOpen}
          onClick={() => setActionsOpen(true)}
          className="print:hidden fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-40 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-[0_1px_0_rgb(255_255_255/0.2)_inset,0_12px_28px_-8px_color-mix(in_srgb,var(--accent)_70%,transparent)] transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background md:hidden"
        >
          <Plus aria-hidden="true" className="h-6 w-6" />
          <span className="sr-only">Add</span>
        </button>
        <Sheet open={actionsOpen} onOpenChange={setActionsOpen} title="Add" returnFocusRef={fabRef}>
          {QUICK_ACTIONS.map((action) => (
            <SheetRow key={action.id} icon={action.icon} disabled={action.kind === "transfer" && !canTransfer} onClick={() => openAction(action)}>
              {action.label}
              {action.kind === "transfer" && !canTransfer ? <span className="block text-xs font-normal text-muted-foreground">Needs 2 accounts</span> : null}
            </SheetRow>
          ))}
        </Sheet>
        <DialogHost />
        <NativeBridge />
      </div>
    </div>
  );
}

/** The number of bills overdue or due within 3 days, with words for screen readers. */
function DueSoonBadge({ count, compact = false }: { count: number; compact?: boolean }) {
  if (count === 0) return null;
  const label = `${count} ${count === 1 ? "bill" : "bills"} overdue or due soon`;
  return (
    <span
      className={
        compact
          ? "absolute -top-1.5 -right-2.5 min-w-4 rounded-full bg-negative px-1 text-center text-[10px] leading-4 font-semibold text-surface"
          : "ml-auto min-w-5 rounded-full bg-negative px-1.5 text-center text-xs leading-5 font-semibold text-surface"
      }
    >
      <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
      <span className="sr-only">, {label}</span>
    </span>
  );
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/overview" className="flex h-10 min-w-0 items-center gap-2 rounded-xl px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span
        className={`relative grid shrink-0 place-items-center overflow-hidden rounded-xl text-white shadow-[0_6px_16px_-6px_color-mix(in_srgb,var(--accent)_70%,transparent)] ${compact ? "h-8 w-8" : "h-9 w-9"}`}
        style={{ background: "linear-gradient(140deg, var(--hero-via), var(--hero-to))" }}
      >
        <Wallet aria-hidden="true" className={compact ? "h-4 w-4" : "h-[18px] w-[18px]"} />
        <span aria-hidden="true" className="absolute right-1 bottom-1 h-1.5 w-1.5 rounded-full bg-highlight" />
      </span>
      <span className="truncate text-[17px] font-extrabold tracking-[-0.02em]">Kinsenas</span>
    </Link>
  );
}

function useAccountActions() {
  const router = useRouter();
  const workspace = useWorkspace();
  const rows: { key: string; label: string; icon: LucideIcon; run: () => void }[] = [
    { key: "review", label: "Payday review", icon: CalendarCheck, run: () => router.push("/review") },
    { key: "accounts", label: "Accounts", icon: Landmark, run: () => router.push("/accounts") },
    { key: "settings", label: "Settings", icon: Settings, run: () => router.push("/settings") },
  ];
  if (workspace.mode === "sample") rows.push({ key: "exit", label: "Exit sample", icon: LogOut, run: () => workspace.exitSample() });
  if (workspace.mode === "user") rows.push({ key: "signout", label: "Sign out", icon: LogOut, run: () => void workspace.signOut() });
  return rows;
}

function AccountSheet({ label }: { label: string }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const rows = useAccountActions();
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Account menu, ${label}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-surface-muted text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <UserRound aria-hidden="true" className="h-5 w-5" />
      </button>
      <Sheet open={open} onOpenChange={setOpen} title={label} returnFocusRef={triggerRef}>
        {rows.map((row) => (
          <SheetRow
            key={row.key}
            icon={row.icon}
            onClick={() => {
              setOpen(false);
              row.run();
            }}
          >
            {row.label}
          </SheetRow>
        ))}
      </Sheet>
    </>
  );
}

function AccountDropdown({ label }: { label: string }) {
  const rows = useAccountActions();
  return (
    <Menu
      label={label}
      align="end"
      side="bottom"
      trigger={
        <Button type="button" variant="outline" aria-label={`Account menu, ${label}`} className="max-w-56 pl-2">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-muted text-muted-foreground">
            <UserRound aria-hidden="true" />
          </span>
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden="true" className="text-muted-foreground" />
        </Button>
      }
    >
      {rows.map((row, index) => (
        <div key={row.key}>
          {index > 0 && (row.key === "exit" || row.key === "signout") ? <MenuSeparator /> : null}
          <MenuItem icon={row.icon} onSelect={row.run}>{row.label}</MenuItem>
        </div>
      ))}
    </Menu>
  );
}

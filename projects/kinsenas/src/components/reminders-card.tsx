"use client";

import { BellRing } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";
import { Button, Card, Field, Input, SectionTitle, Select, Switch } from "@/components/ui";
import { formatDisplayDate, todayISO } from "@/lib/domain/dates";
import { cleanReminderSettings, DEFAULT_REMINDERS, planReminders, REMINDER_DAY_CHOICES, type ReminderSettings } from "@/lib/domain/reminders";
import type { WorkspaceData } from "@/lib/domain/types";
import { allowNotifications, readReminderSettings, REMINDERS_CHANGED, remindersSupported, writeReminderSettings } from "@/lib/native/reminders";

const DEFAULT_JSON = JSON.stringify(DEFAULT_REMINDERS);

function subscribe(changed: () => void) {
  window.addEventListener(REMINDERS_CHANGED, changed);
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(REMINDERS_CHANGED, changed);
    window.removeEventListener("storage", changed);
  };
}

const dayLabel = (days: number) => (days === 0 ? "On the due date" : days === 7 ? "1 week before" : `${days} day${days === 1 ? "" : "s"} before`);

function formatAt(at: string) {
  const [date, time] = at.split("T");
  return `${formatDisplayDate(date)}, ${time}`;
}

/** Settings card: bill and payday notifications, sent by the Android app. */
export function RemindersCard({ data }: { data: WorkspaceData }) {
  const formId = useId();
  const supported = useSyncExternalStore(() => () => undefined, remindersSupported, () => false);
  const settingsJson = useSyncExternalStore(subscribe, () => JSON.stringify(readReminderSettings()), () => DEFAULT_JSON);
  const settings = cleanReminderSettings(JSON.parse(settingsJson));
  const [message, setMessage] = useState<string | null>(null);

  const save = (next: ReminderSettings) => writeReminderSettings(next);

  async function toggle(enabled: boolean) {
    if (!enabled) {
      save({ ...settings, enabled: false });
      setMessage(null);
      return;
    }
    const allowed = await allowNotifications().catch(() => false);
    if (!allowed) {
      setMessage("Notifications are blocked for Kinsenas. Allow them in Android Settings › Apps › Kinsenas › Notifications, then turn this on again.");
      return;
    }
    save({ ...settings, enabled: true });
    setMessage(null);
  }

  // What would be sent, from now: shown on the phone and, as a preview, in a browser.
  const now = new Date();
  const preview = planReminders(data, { ...settings, enabled: true }, {
    date: todayISO(now),
    time: `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`,
  }).slice(0, 3);

  return (
    <Card aria-labelledby={`${formId}-title`}>
      <SectionTitle id={`${formId}-title`}>Reminders</SectionTitle>
      <p className="mt-0.5 text-xs text-muted-foreground">
        A notification before each unpaid bill is due, and on paydays. Sent by the Kinsenas Android app, even when it is closed; these settings are kept on this phone.
      </p>
      {supported ? (
        <div className="mt-3 grid gap-3">
          <Switch checked={settings.enabled} onCheckedChange={(checked) => void toggle(checked)} label="Bill reminders" />
          {settings.enabled ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Remind me" htmlFor={`${formId}-days`}>
                  <Select id={`${formId}-days`} value={String(settings.daysBefore)} onChange={(event) => save({ ...settings, daysBefore: Number(event.target.value) })}>
                    {REMINDER_DAY_CHOICES.map((days) => <option key={days} value={days}>{dayLabel(days)}</option>)}
                  </Select>
                </Field>
                <Field label="At" htmlFor={`${formId}-time`}>
                  <Input
                    id={`${formId}-time`}
                    type="time"
                    value={settings.time}
                    onChange={(event) => { if (/^\d{2}:\d{2}$/.test(event.target.value)) save({ ...settings, time: event.target.value }); }}
                  />
                </Field>
              </div>
              <Switch checked={settings.paydays} onCheckedChange={(checked) => save({ ...settings, paydays: checked })} label="Payday reminders" />
            </>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 rounded-xl bg-surface-muted px-3 py-2 text-sm text-muted-foreground">
          This browser doesn&apos;t get reminders. Turn them on in the Kinsenas Android app.
        </p>
      )}
      {message ? <p role="alert" className="mt-2 text-sm text-negative">{message}</p> : null}
      {supported && !settings.enabled ? null : (
        <div className="mt-3 grid gap-1.5">
          <h3 className="text-xs font-semibold text-muted-foreground">{supported ? "Coming up" : "The app would remind you about"}</h3>
          {preview.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing in the next 45 days.</p>
          ) : (
            <ul className="grid gap-1.5" aria-label="Upcoming reminders">
              {preview.map((item) => (
                <li key={item.id} className="flex items-start gap-2 text-sm">
                  <BellRing aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  <span className="min-w-0">
                    <span className="font-medium">{item.title}</span>
                    <span className="block text-xs text-muted-foreground">{formatAt(item.at)} · {item.body}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {supported ? (
        <p className="mt-3 text-xs text-muted-foreground">
          Home screen widget: touch and hold your home screen, tap Widgets, then pick Kinsenas. It shows left to spend, days to payday and your next bill.
        </p>
      ) : null}
      {supported && settings.enabled ? (
        <Button type="button" variant="ghost" className="mt-2 justify-self-start px-0 text-xs" onClick={() => save({ ...DEFAULT_REMINDERS, enabled: true })}>
          Reset to 1 day before at 09:00
        </Button>
      ) : null}
    </Card>
  );
}

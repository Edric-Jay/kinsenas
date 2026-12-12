---
project: kinsenas
from: team-lead
to: frontend-developer
stage: development
created: 2026-12-13T12:00:00Z
base: e39a10d
status: reported
---
# Handoff: frontend-developer - receipt flow, subscriptions, payday review, app screenshots, widget, Mark paid, duplicates, goal deadlines, offline

The user asked: "Remove the review in adding from ocr photo, build subscription detection, payday review, add more screenshot formats search the web for sample, add homescreen widgets, 9, 11, 12 and 15" (9: Mark paid from the notification; 11: duplicate finder; 12: goals with deadlines; 15: offline mode). This request does not authorize committing, pushing, merging, deploying, applying migrations or changing any gate.

Run by the team-lead acting as frontend-developer in the main session.

## Write scope

`projects/kinsenas/src/lib/`
`projects/kinsenas/src/components/`
`projects/kinsenas/src/app/`
`projects/kinsenas/src/tests/`
`projects/kinsenas/src/android/`
`projects/kinsenas/.icm/`

## Task

- [x] Receipt scan: no review step; the filled form saves directly.
- [x] Subscription detection in the Planner, each one addable as a bill.
- [x] Payday review page and an Overview banner; the payday notification opens it.
- [x] More screenshot formats: a general reader for bank and e-wallet app lists (GCash, BDO and others).
- [x] Android home screen widget.
- [x] "Mark paid" on bill notifications.
- [x] Duplicate finder.
- [x] Goals with deadlines: per-payday amount and on-track status.
- [x] Offline mode: cached workspace and queued new transactions.
- [x] Tests with made-up values; browser check in sample mode; APK.

## Check

`npm test`, `npm run build`, `npm run lint` in `projects/kinsenas/src` through `_tools/run_check.py` (lint: only the 7 existing errors); `npm run build:android`, `npm run apk`; then
`python -I _tools/check_scope.py projects/kinsenas/.icm/handoffs/2026-12-13T120000Z-frontend-developer.md --base e39a10d`

## Report

- Completed work:
  - Receipt scan no longer has a review step: the photo fills the form and "Add expense" saves it.
  - Subscription detection (Planner, "Possible subscriptions"): expenses to the same payee (numbers ignored) at a steady weekly, monthly or yearly rhythm with amounts within 15%, still running, and not already a bill. "Add as bill" opens the bill form filled in, with the next due date. "Not a subscription" hides it on this device.
  - Payday review (`/review`, in the side nav and the account sheet): salary, plan, limits, bills due before the next payday (each with Pay), and goals (each with Transfer), then "Mark this payday reviewed". Overview shows an "It's payday" banner for the first 4 days of an unreviewed period, and the payday notification now opens the review.
  - More screenshot formats: a general reader for bank and e-wallet app lists (GCash, BDO and others) beside the MariBank reader. It finds rows by a money amount at the line end and dates in the common formats (below the row or as a header above it). Direction comes from the sign or the green colour; an unsigned amount is read as money out and flagged. Every row goes through the usual review.
  - Home screen widget (Android): left to spend, days to payday and the next bill, kept current by the app; tapping it opens Kinsenas. Shows "Sign in" after sign-out.
  - "Mark paid" button on bill notifications: records the remaining amount today with the bill's account, category and bucket, and shows a short notice. If the bill has no defaults, it opens the Pay form instead.
  - Duplicate finder: a Settings card plus a hint on Transactions. It matches the same account, type and amount on one day with matching payees, or a day apart with the same payee. Each entry can be deleted (with a confirm step), or the group marked "Not duplicates".
  - Goals with deadlines: each goal with a target date shows the amount per payday, paydays left, and "On track" or how much more is needed this period. Paydays past the saved schedule are estimated from its rhythm. The goal form shows the per-payday amount as you type.
  - Offline mode (signed in): the last loaded workspace is kept on the device and opens without a connection. New transactions added offline are queued and saved when the connection returns (automatically, or with "Sync now"). Other changes say they need a connection. A banner shows offline status and the count waiting to sync, and a refused entry can be discarded. Sign-out clears the saved copy.
- Files modified:
  - New: `src/lib/domain/subscriptions.ts`, `duplicates.ts`, `goals.ts`, `widget.ts`, `app-screenshot.ts`, `src/lib/local-list.ts`, `src/lib/offline.ts`, `src/lib/native/widget.ts`, `src/components/insights.tsx`, `payday-review.tsx`, `sync-banner.tsx`, `src/app/(workspace)/review/page.tsx`, `src/android/app/src/main/java/app/kinsenas/KinsenasWidget.java`, `HomeWidgetPlugin.java`, `src/android/app/src/main/res/layout/kinsenas_widget.xml`, `res/xml/kinsenas_widget_info.xml`, `res/drawable/widget_background.xml`, `src/tests/insights.test.ts`, `src/tests/app-screenshot.test.ts`.
  - Changed: `src/components/dialogs.tsx`, `workspace.tsx`, `screens.tsx`, `shell.tsx`, `native-bridge.tsx`, `reminders-card.tsx`, `src/lib/domain/reminders.ts`, `statement-screenshot.ts` (helpers exported), `statement-formats.ts`, `src/lib/native/reminders.ts`, `MainActivity.java`, `AndroidManifest.xml`, `strings.xml`, `src/tests/reminders.test.ts`, `src/tests/statement-import.test.ts`, `.icm/workflow-state.md`.
- Tests executed:
  - `npm test` pass, 188 tests (18 new); `npm run build` pass (adds `/review`); `npm run lint` shows the 7 existing errors only (checks `2026-12-13T120000Z-{test,lint,build}.md`).
  - In the browser (sample mode, with made-up rows added): a made-up monthly charge appeared under Possible subscriptions, "Add as bill" opened a filled form, saving it made the suggestion go away, and it joined the bill list. The goal showed its per-payday line. The review page listed 3 of 5 steps done, with 4 bills to pay. The Transactions hint led to the duplicates card, where deleting one of two equal entries left one. The Overview payday banner appeared for a fresh period. No console errors.
  - `npm run build:android` and `npm run apk`: 15.2 MB APK, verified by apksigner. Its manifest has the KinsenasWidget receiver and provider; the dex contains HomeWidgetPlugin, KinsenasWidget and ShareInboxPlugin.
  - Scope check: only `.claude/launch.json` (local preview config) is outside.
- Issues encountered:
  - Web search found no usable GCash or BDO app layout: the GCash help page refused automated reading (403), the BDO page timed out, and other articles did not describe list rows. So the new reader does not depend on either app's wording, and it has not been tried on a real GCash or BDO screenshot.
  - Offline mode applies only when signed in, so sample mode could not exercise it; it is covered by unit tests of its parts, not by a run without a connection. Only new transactions can be added offline. The saved copy of the workspace is stored on the device (browser storage) until sign-out.
  - Not checked on a phone: the widget, "Mark paid", and offline use inside the APK.
  - A lint pass flagged two new ref-during-render errors (`workspace.tsx`, `native-bridge.tsx`); both were fixed.
- Next recommended action: The user installs the APK and tries the widget, a "Mark paid" reminder, and adding a transaction in airplane mode. They import one GCash or BDO screenshot and check the rows. They apply the payee_rules migration if not done. Then commit, when the user asks.

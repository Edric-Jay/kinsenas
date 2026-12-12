/** Sends the widget summary to the Android home screen widget (KinsenasWidget.java). No-op in a browser. */
import { Capacitor, registerPlugin } from "@capacitor/core";
import type { WidgetSummary } from "@/lib/domain/widget";

const HomeWidget = registerPlugin<{ update(summary: WidgetSummary): Promise<void> }>("HomeWidget");

let last = "";

export async function updateWidget(summary: WidgetSummary): Promise<void> {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable("HomeWidget")) return;
  const json = JSON.stringify(summary);
  if (json === last) return;
  last = json;
  await HomeWidget.update(summary);
}

/**
 * Small lists kept on this device (dismissed subscriptions, groups marked "not duplicates", reviewed paydays).
 * They only hide suggestions, so they don't need to follow the user to other devices.
 */
import { useSyncExternalStore } from "react";

const EVENT = "kinsenas-local-list";
const LIMIT = 200;

function read(key: string): string {
  try {
    return localStorage.getItem(key) ?? "[]";
  } catch {
    return "[]";
  }
}

function parse(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function addToLocalList(key: string, item: string) {
  const list = parse(read(key)).filter((value) => value !== item);
  localStorage.setItem(key, JSON.stringify([...list, item].slice(-LIMIT)));
  window.dispatchEvent(new Event(EVENT));
}

export function removeFromLocalList(key: string, item: string) {
  localStorage.setItem(key, JSON.stringify(parse(read(key)).filter((value) => value !== item)));
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(changed: () => void) {
  window.addEventListener(EVENT, changed);
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(EVENT, changed);
    window.removeEventListener("storage", changed);
  };
}

/** The list stored under `key`, re-read when it changes. Empty while rendering on the server. */
export function useLocalList(key: string): string[] {
  const raw = useSyncExternalStore(subscribe, () => read(key), () => "[]");
  return parse(raw);
}

export const DISMISSED_SUBSCRIPTIONS = "kinsenas.dismissed-subscriptions";
export const NOT_DUPLICATES = "kinsenas.not-duplicates";
export const REVIEWED_PAYDAYS = "kinsenas.reviewed-paydays";

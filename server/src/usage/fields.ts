// Reading what a CLI answered, where every field may be missing or something else than expected.
import { cleanName } from "../names.ts";
import type { Message } from "./cli-process.ts";

const TEXT_MAX = 60;

export const record = (value: unknown): Message | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Message) : null);

export const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** A short text to show, or null when there is none. */
export function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return cleanName(value).slice(0, TEXT_MAX) || null;
}

/** Used, 0 and up. */
export function percent(value: unknown): number | null {
  const used = number(value);
  return used !== null && used >= 0 ? used : null;
}

/** An ISO time, or a Unix one in seconds. */
export function time(value: unknown): string | null {
  const date = typeof value === "string" ? new Date(value) : typeof value === "number" ? new Date(value * 1000) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

/** "weekly_all" → "Weekly all": a name for something TDZ does not know. */
export function words(id: string): string {
  const spaced = id.replace(/[_-]+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

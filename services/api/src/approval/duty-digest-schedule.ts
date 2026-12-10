export interface ClockHM {
  hour: number;
  minute: number;
}

export type DutyDigestSlot = "morning" | "afternoon";

export interface ShanghaiDateTime {
  date: string;
  year: number;
  month: number;
  day: number;
  /** 1 = Monday .. 7 = Sunday */
  weekday: number;
  hour: number;
  minute: number;
  minutesOfDay: number;
}

export interface ActiveDigestWindow {
  date: string;
  slot: DutyDigestSlot;
  windowStart: Date;
  windowEnd: Date;
}

export const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
export const DEFAULT_DIGEST_MORNING_WINDOW: ClockHM = { hour: 9, minute: 30 };
export const DEFAULT_DIGEST_AFTERNOON_WINDOW: ClockHM = { hour: 14, minute: 30 };
export const DEFAULT_DIGEST_GRACE_MINUTES = 60;

export function isDutySmsDigestEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.APPROVAL_SMS_DIGEST_ENABLED?.trim().toLowerCase() !== "false";
}

export function isDutyDigestWeekdaysOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.APPROVAL_SMS_DIGEST_WEEKDAYS_ONLY?.trim().toLowerCase() !== "false";
}

export function parseClockHM(raw: string | undefined): ClockHM | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(raw?.trim() ?? "");
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function parseDutyDigestWindows(
  raw: string | undefined = process.env.APPROVAL_SMS_DIGEST_WINDOWS
): [ClockHM, ClockHM] {
  if (!raw?.trim()) {
    return [DEFAULT_DIGEST_MORNING_WINDOW, DEFAULT_DIGEST_AFTERNOON_WINDOW];
  }
  const parsed = raw
    .split(",")
    .map(part => parseClockHM(part))
    .filter((item): item is ClockHM => item !== null);
  if (parsed.length < 2) {
    return [DEFAULT_DIGEST_MORNING_WINDOW, DEFAULT_DIGEST_AFTERNOON_WINDOW];
  }
  const ordered = parsed
    .slice(0, 2)
    .sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
  return [ordered[0], ordered[1]];
}

export function parseDutyDigestGraceMinutes(
  raw: string | undefined = process.env.APPROVAL_SMS_DIGEST_GRACE_MINUTES
): number {
  const parsed = Number(raw?.trim());
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_DIGEST_GRACE_MINUTES;
  return Math.min(240, Math.floor(parsed));
}

export function shanghaiDateTime(now: Date): ShanghaiDateTime {
  const shifted = new Date(now.getTime() + SHANGHAI_UTC_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const rawDay = shifted.getUTCDay(); // 0 = Sun, 1 = Mon .. 6 = Sat
  const weekday = rawDay === 0 ? 7 : rawDay;
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    year,
    month,
    day,
    weekday,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute
  };
}

export function shanghaiClockToUtc(
  year: number,
  month: number,
  day: number,
  clock: ClockHM
): Date {
  return new Date(
    Date.UTC(year, month - 1, day, clock.hour, clock.minute, 0, 0) - SHANGHAI_UTC_OFFSET_MS
  );
}

/**
 * Returns the currently active digest window if `now` falls within
 * `[windowStart, windowStart + graceMinutes]` on an allowed day (Mon-Fri by default).
 * Returns `null` on weekends (when weekdaysOnly=true), before the window, or after grace expiry.
 */
export function resolveActiveDigestWindow(
  now: Date,
  env: NodeJS.ProcessEnv = process.env
): ActiveDigestWindow | null {
  const dt = shanghaiDateTime(now);
  if (isDutyDigestWeekdaysOnly(env) && dt.weekday > 5) {
    return null;
  }
  const [morning, afternoon] = parseDutyDigestWindows(env.APPROVAL_SMS_DIGEST_WINDOWS);
  const graceMs = parseDutyDigestGraceMinutes(env.APPROVAL_SMS_DIGEST_GRACE_MINUTES) * 60_000;
  const slots: Array<{ slot: DutyDigestSlot; clock: ClockHM }> = [
    { slot: "afternoon", clock: afternoon },
    { slot: "morning", clock: morning }
  ];
  const nowMs = now.getTime();
  for (const { slot, clock } of slots) {
    const windowStart = shanghaiClockToUtc(dt.year, dt.month, dt.day, clock);
    const windowEnd = new Date(windowStart.getTime() + graceMs);
    if (nowMs >= windowStart.getTime() && nowMs <= windowEnd.getTime()) {
      return { date: dt.date, slot, windowStart, windowEnd };
    }
  }
  return null;
}

/**
 * Computes the next strictly upcoming valid digest window timestamp (UTC Date) after `now`.
 * Used for deferring DutyNotificationOutbox.nextAttemptAt and displaying nextDigestAt.
 */
export function nextDutyDigestWindowAt(
  now: Date,
  env: NodeJS.ProcessEnv = process.env
): Date {
  const weekdaysOnly = isDutyDigestWeekdaysOnly(env);
  const [morning, afternoon] = parseDutyDigestWindows(env.APPROVAL_SMS_DIGEST_WINDOWS);
  const nowMs = now.getTime();
  const baseShifted = new Date(nowMs + SHANGHAI_UTC_OFFSET_MS);

  for (let dayOffset = 0; dayOffset <= 8; dayOffset++) {
    const probeShifted = new Date(
      Date.UTC(
        baseShifted.getUTCFullYear(),
        baseShifted.getUTCMonth(),
        baseShifted.getUTCDate() + dayOffset,
        0,
        0,
        0,
        0
      )
    );
    const rawDay = probeShifted.getUTCDay();
    const weekday = rawDay === 0 ? 7 : rawDay;
    if (weekdaysOnly && weekday > 5) continue;

    const year = probeShifted.getUTCFullYear();
    const month = probeShifted.getUTCMonth() + 1;
    const day = probeShifted.getUTCDate();

    for (const clock of [morning, afternoon]) {
      const candidate = shanghaiClockToUtc(year, month, day, clock);
      if (candidate.getTime() > nowMs) {
        return candidate;
      }
    }
  }

  // Defensive fallback (should never be reached within 8 days)
  return new Date(nowMs + 24 * 60 * 60_000);
}

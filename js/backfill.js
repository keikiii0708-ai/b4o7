import { addDays, weekStartDate, weekdayIndex } from "./dates.js";
import { dateInIntervals } from "./scoring.js";

/**
 * Days offered from the log-a-win control.
 *
 * The open week is included, because that series is still being scored.
 * Yesterday is included even when today is the first day of a new week,
 * so a missed day does not vanish overnight. Future days are never included.
 * Anything older than that stays out of this sheet: those series are already
 * closed. History can still correct one of those days.
 *
 * Rest days, days before the goal existed, and paused intervals are not wins.
 * A rest day is listed so it is obvious why it cannot be filled in.
 */

export function backfillAllowed(date, today) {
  return Boolean(date) && date < today;
}

export function backfillDates(today, weekStartsOn = "monday") {
  const start = weekStartDate(today, weekStartsOn);
  const dates = [];
  for (let cursor = addDays(today, -1); cursor >= start; cursor = addDays(cursor, -1)) {
    dates.push(cursor);
  }
  const yesterday = addDays(today, -1);
  if (yesterday < start) dates.push(yesterday);
  return dates;
}

export function backfillBlock({
  date,
  today,
  weekStartsOn = "monday",
  createdOn = "",
  skipIntervals = [],
  restDays = [],
}) {
  if (date > today) return "future";
  if (date === today) return "today";
  const yesterday = addDays(today, -1);
  const start = weekStartDate(today, weekStartsOn);
  const inWindow = date >= start && date < today;
  if (!inWindow && date !== yesterday) return "tooOld";
  if (createdOn && date < createdOn) return "beforeGoal";
  if (dateInIntervals(date, skipIntervals)) return "skipped";
  if ((restDays || []).includes(weekdayIndex(date))) return "rest";
  return "ok";
}

/**
 * What the sheet may do for one past day.
 * hidden  — not offered
 * rest    — shown, not loggable
 * mark    — one tap counts as the win (manual, or a timer that cannot run backward)
 * amount  — the count still has to meet its target
 * sleep   — the night is recorded on Sleep, not invented here
 * undo-explicit / undo-amount — take the backfilled win off
 * won     — already won by a finished timer or a sleep night; left alone
 */
export function backfillOffer({
  date,
  today,
  weekStartsOn,
  createdOn,
  skipIntervals,
  restDays,
  method = "manual",
  dayState = "loss",
  record = null,
  thresholdTarget = null,
}) {
  const block = backfillBlock({ date, today, weekStartsOn, createdOn, skipIntervals, restDays });
  if (block === "future" || block === "today" || block === "tooOld" || block === "beforeGoal" || block === "skipped") {
    return { block, action: "hidden" };
  }
  if (dayState === "win") {
    if (record?.explicit === "win") return { block, action: "undo-explicit" };
    if (method === "threshold" && amountWins(record?.thresholdValue, thresholdTarget)) return { block, action: "undo-amount" };
    return { block, action: "won" };
  }
  if (block === "rest") return { block, action: "rest" };
  if (method === "sleep") return { block, action: "sleep" };
  if (method === "threshold") return { block, action: "amount" };
  return { block, action: "mark" };
}

function amountWins(value, target) {
  if (value == null || value === "" || target == null || target === "") return false;
  const n = Number(value);
  const goal = Number(target);
  return Number.isFinite(n) && Number.isFinite(goal) && n >= goal;
}

function withBackfill(record, existing, flagged, now) {
  delete record.backfilled;
  delete record.backfilledAt;
  if (!flagged) return record;
  record.backfilled = true;
  record.backfilledAt = existing?.backfilledAt || now;
  return record;
}

/** Next daily record for an explicit win, loss, rest, or undo. Unknown fields are kept. */
export function shapeExplicitRecord(existing, { goalId, date, explicit, backfill = false, now }) {
  const wantFlag = backfill === true && explicit === "win";
  const keepFlag = explicit === "win" && existing?.backfilled === true;
  const record = withBackfill({
    ...(existing || {}),
    id: `${goalId}:${date}`,
    goalId,
    date,
    explicit,
    timerStartedAt: existing?.timerStartedAt ?? null,
    timerEndedAt: existing?.timerEndedAt ?? null,
    thresholdValue: existing?.thresholdValue ?? null,
    corrected: Boolean(existing && existing.explicit !== explicit),
    originalExplicit: existing?.originalExplicit ?? existing?.explicit ?? null,
    note: existing?.note || "",
    demo: existing?.demo || false,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  }, existing, wantFlag || keepFlag, now);
  const remove = explicit == null && !record.timerStartedAt && record.thresholdValue == null;
  return { record, remove };
}

/** Next daily record for a counted day. An empty undo drops a record that holds nothing else. */
export function shapeThresholdRecord(existing, { goalId, date, value, backfill, now }) {
  const number = typeof value === "number" ? value : Number(value);
  const thresholdValue = value == null || value === "" || !Number.isFinite(number) ? null : number;
  const explicit = existing?.explicit ?? null;
  let flagged = existing?.backfilled === true;
  if (backfill === true && thresholdValue != null) flagged = true;
  else if (backfill === false || (thresholdValue == null && explicit !== "win")) flagged = false;
  const record = withBackfill({
    ...(existing || {}),
    id: `${goalId}:${date}`,
    goalId,
    date,
    explicit,
    timerStartedAt: existing?.timerStartedAt ?? null,
    timerEndedAt: existing?.timerEndedAt ?? null,
    thresholdValue,
    corrected: Boolean(existing?.corrected),
    note: existing?.note || "",
    demo: existing?.demo || false,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  }, existing, flagged, now);
  const remove = thresholdValue == null && explicit == null && !record.timerStartedAt && !String(record.note || "").trim();
  return { record, remove };
}

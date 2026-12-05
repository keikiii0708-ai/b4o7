import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCsv } from "../js/backup.js";
import {
  backfillAllowed,
  backfillBlock,
  backfillDates,
  backfillOffer,
  shapeExplicitRecord,
  shapeThresholdRecord,
} from "../js/backfill.js";
import { goalStats } from "../js/selectors.js";
import { deriveDayState, milestoneProgress, rewardState } from "../js/scoring.js";

const NOW = "2026-11-09T08:00:00.000Z";

function goal(overrides = {}) {
  return {
    id: "g1",
    name: "Read",
    weeklyTarget: 4,
    restDays: [],
    completionMethod: "manual",
    timerDurationMinutes: 25,
    thresholdTarget: null,
    thresholdLabel: null,
    weeklyReward: { name: "Book", description: "", priceLabel: "", imageId: null },
    status: "active",
    skipIntervals: [],
    createdAt: "2026-10-26T00:00:00.000Z",
    createdOn: "2026-10-26",
    ...overrides,
  };
}

function appState(item, records, extra = {}) {
  return {
    settings: { weekStartsOn: extra.weekStartsOn || "monday" },
    weekSnapshots: extra.weekSnapshots || [],
    dailyRecords: records,
    sleepRecords: extra.sleepRecords || [],
    milestones: extra.milestones || [],
    rewardClaims: [],
    goals: [item],
  };
}

function wins(dates) {
  return dates.map((date) => ({
    id: `g1:${date}`,
    goalId: "g1",
    date,
    explicit: "win",
  }));
}

describe("which days can be filled in", () => {
  it("offers this week, newest first, and never today or the future", () => {
    assert.deepEqual(backfillDates("2026-11-05", "monday"), [
      "2026-11-04",
      "2026-11-03",
      "2026-11-02",
    ]);
    assert.equal(backfillBlock({ date: "2026-11-05", today: "2026-11-05" }), "today");
    assert.equal(backfillBlock({ date: "2026-11-06", today: "2026-11-05" }), "future");
    assert.equal(backfillAllowed("2026-11-05", "2026-11-05"), false);
    assert.equal(backfillAllowed("2026-11-04", "2026-11-05"), true);
  });

  it("keeps yesterday when the week has just turned", () => {
    assert.deepEqual(backfillDates("2026-11-09", "monday"), ["2026-11-08"]);
    assert.equal(backfillBlock({ date: "2026-11-08", today: "2026-11-09", weekStartsOn: "monday" }), "ok");
    assert.equal(backfillBlock({ date: "2026-11-07", today: "2026-11-09", weekStartsOn: "monday" }), "tooOld");
  });

  it("follows a Sunday week without listing yesterday twice", () => {
    assert.deepEqual(backfillDates("2026-11-04", "sunday"), [
      "2026-11-03",
      "2026-11-02",
      "2026-11-01",
    ]);
  });

  it("leaves rest days, pauses, and days before the goal out of the log button", () => {
    const rest = backfillOffer({
      date: "2026-11-04",
      today: "2026-11-05",
      weekStartsOn: "monday",
      restDays: [3],
      method: "manual",
      dayState: "neutral",
    });
    assert.equal(rest.action, "rest");
    assert.equal(deriveDayState({
      date: "2026-11-04",
      today: "2026-11-05",
      restDays: [3],
    }), "neutral");

    assert.equal(backfillOffer({
      date: "2026-11-02",
      today: "2026-11-05",
      createdOn: "2026-11-03",
      dayState: "neutral",
    }).action, "hidden");
    assert.equal(backfillOffer({
      date: "2026-11-03",
      today: "2026-11-05",
      skipIntervals: [{ start: "2026-11-03", end: "2026-11-04" }],
      dayState: "neutral",
    }).action, "hidden");
    assert.equal(backfillOffer({
      date: "2026-10-31",
      today: "2026-11-05",
      dayState: "loss",
    }).action, "hidden");
  });
});

describe("how a past day is won", () => {
  it("marks a manual day, and does not replay a timer", () => {
    assert.equal(backfillOffer({
      date: "2026-11-04",
      today: "2026-11-05",
      method: "manual",
      dayState: "loss",
    }).action, "mark");
    assert.equal(backfillOffer({
      date: "2026-11-04",
      today: "2026-11-05",
      method: "timer",
      dayState: "loss",
    }).action, "mark");
    const marked = shapeExplicitRecord(null, {
      goalId: "g1",
      date: "2026-11-04",
      explicit: "win",
      backfill: true,
      now: NOW,
    });
    assert.equal(marked.record.explicit, "win");
    assert.equal(marked.record.backfilled, true);
    assert.equal(marked.record.timerStartedAt, null);
    assert.equal(marked.remove, false);
    assert.equal(deriveDayState({
      date: "2026-11-04",
      today: "2026-11-05",
      method: "timer",
      timerDurationMinutes: 25,
      record: marked.record,
    }), "win");
  });

  it("still requires the count, and sends sleep back to the sleep record", () => {
    assert.equal(backfillOffer({
      date: "2026-11-04",
      today: "2026-11-05",
      method: "threshold",
      dayState: "loss",
      thresholdTarget: 20,
    }).action, "amount");
    const short = shapeThresholdRecord({ note: "kept", source: "phone" }, {
      goalId: "g1",
      date: "2026-11-04",
      value: 10,
      backfill: true,
      now: NOW,
    });
    assert.equal(short.record.note, "kept");
    assert.equal(short.record.source, "phone");
    assert.equal(short.record.backfilled, true);
    assert.equal(short.record.thresholdValue, 10);
    assert.equal(deriveDayState({
      date: "2026-11-04",
      today: "2026-11-05",
      method: "threshold",
      thresholdTarget: 20,
      record: short.record,
    }), "loss");
    const met = shapeThresholdRecord(short.record, {
      goalId: "g1",
      date: "2026-11-04",
      value: 20,
      backfill: true,
      now: NOW,
    });
    assert.equal(met.record.backfilledAt, short.record.backfilledAt);
    const cleared = shapeThresholdRecord(met.record, {
      goalId: "g1",
      date: "2026-11-04",
      value: "",
      backfill: true,
      now: NOW,
    });
    assert.equal(cleared.record.thresholdValue, null);
    assert.equal(cleared.record.backfilled, undefined);
    assert.equal(cleared.record.note, "kept");
    assert.equal(cleared.remove, false);
    const emptied = shapeThresholdRecord({ ...met.record, note: "" }, {
      goalId: "g1",
      date: "2026-11-04",
      value: "",
      backfill: true,
      now: NOW,
    });
    assert.equal(emptied.remove, true);
    assert.equal(deriveDayState({
      date: "2026-11-04",
      today: "2026-11-05",
      method: "threshold",
      thresholdTarget: 20,
      record: met.record,
    }), "win");
    assert.equal(backfillOffer({
      date: "2026-11-04",
      today: "2026-11-05",
      method: "sleep",
      dayState: "loss",
    }).action, "sleep");
    assert.equal(deriveDayState({ date: "2026-11-04", today: "2026-11-05", method: "sleep" }), "loss");
  });

  it("undoes a backfilled win and keeps an older record that never had the flag", () => {
    const existing = {
      id: "g1:2026-11-04",
      goalId: "g1",
      date: "2026-11-04",
      explicit: "win",
      note: "chapter 4",
      createdAt: "2026-11-04T12:00:00.000Z",
      backfilled: true,
      backfilledAt: "2026-11-05T08:00:00.000Z",
    };
    const undone = shapeExplicitRecord(existing, {
      goalId: "g1",
      date: "2026-11-04",
      explicit: null,
      now: NOW,
    });
    assert.equal(undone.remove, true);
    assert.equal(undone.record.backfilled, undefined);
    assert.equal(undone.record.note, "chapter 4");

    const legacy = { explicit: "win" };
    assert.equal(deriveDayState({
      date: "2026-11-03",
      today: "2026-11-05",
      record: legacy,
    }), "win");
    assert.equal(legacy.backfilled, undefined);
  });
});

describe("scores after a backfill", () => {
  it("moves the open series and the wins-still-needed count", () => {
    const item = goal();
    const today = "2026-11-05";
    const before = goalStats(item, appState(item, wins(["2026-11-02", "2026-11-03"])), today);
    const open = before.weeks.at(-1);
    assert.equal(open.result.score, "2–1");
    assert.equal(open.result.winsNeeded, 2);
    assert.equal(open.result.status, "in_progress");

    const filled = shapeExplicitRecord(null, {
      goalId: "g1",
      date: "2026-11-04",
      explicit: "win",
      backfill: true,
      now: NOW,
    }).record;
    const after = goalStats(item, appState(item, [...wins(["2026-11-02", "2026-11-03"]), filled]), today);
    const next = after.weeks.at(-1);
    assert.equal(next.result.score, "3–0");
    assert.equal(next.result.winsNeeded, 1);
    assert.equal(next.result.status, "in_progress");
    assert.equal(next.dayStates[2], "win");
  });

  it("reopens a closed week from yesterday and updates the streak, milestone, and reward", () => {
    const item = goal();
    const today = "2026-11-09";
    const prior = ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29"];
    const recent = ["2026-11-02", "2026-11-03", "2026-11-04"];
    const before = goalStats(item, appState(item, wins([...prior, ...recent])), today);
    const closed = before.weeks.find((week) => week.weekStart === "2026-11-02");
    assert.equal(closed.result.status, "lost");
    assert.equal(closed.result.score, "3–4");
    assert.equal(before.stats.currentStreak, 0);
    assert.equal(before.stats.totalSuccessfulDays, 7);
    assert.equal(rewardState(closed.result.status, null), "locked");
    const milestone = { kind: "consecutive", required: 2 };
    const inputs = before.weeks.map((week) => ({ status: week.result.status, wins: week.result.wins }));
    assert.equal(milestoneProgress(inputs, milestone).reached, false);

    const filled = shapeExplicitRecord(null, {
      goalId: "g1",
      date: "2026-11-08",
      explicit: "win",
      backfill: true,
      now: NOW,
    }).record;
    const after = goalStats(item, appState(item, [...wins([...prior, ...recent]), filled]), today);
    const week = after.weeks.find((itemWeek) => itemWeek.weekStart === "2026-11-02");
    assert.equal(week.result.status, "won");
    assert.equal(week.result.score, "4–3");
    assert.equal(week.result.wins, 4);
    assert.equal(after.stats.currentStreak, 2);
    assert.equal(after.stats.longestStreak, 2);
    assert.equal(after.stats.totalWon, 2);
    assert.equal(after.stats.totalSuccessfulDays, 8);
    assert.equal(rewardState(week.result.status, null), "unlocked");
    const nextInputs = after.weeks.map((itemWeek) => ({ status: itemWeek.result.status, wins: itemWeek.result.wins }));
    const progress = milestoneProgress(nextInputs, milestone);
    assert.equal(progress.current, 2);
    assert.equal(progress.reached, true);

    const undone = shapeExplicitRecord(filled, {
      goalId: "g1",
      date: "2026-11-08",
      explicit: null,
      now: NOW,
    });
    assert.equal(undone.remove, true);
    const restored = goalStats(item, appState(item, wins([...prior, ...recent])), today);
    assert.equal(restored.weeks.find((itemWeek) => itemWeek.weekStart === "2026-11-02").result.status, "lost");
    assert.equal(restored.stats.currentStreak, 0);
  });

  it("marks the row in the history export and leaves older rows untouched", () => {
    const item = goal({ createdOn: "2026-11-02", createdAt: "2026-11-02T00:00:00.000Z" });
    const filled = shapeExplicitRecord(null, {
      goalId: "g1",
      date: "2026-11-03",
      explicit: "win",
      backfill: true,
      now: NOW,
    }).record;
    const legacy = { id: "g1:2026-11-02", goalId: "g1", date: "2026-11-02", explicit: "win" };
    const csv = buildCsv({
      goals: [item],
      settings: { weekStartsOn: "monday" },
      weekSnapshots: [],
      dailyRecords: [legacy, filled],
      sleepRecords: [],
      journal: [],
      weeklyReviews: [],
      rewardClaims: [],
      notes: [],
    }, "2026-11-05");
    assert.match(csv, /^type,date,goal,status,detail,note,corrected,backfilled/);
    assert.match(csv, /day,2026-11-02,Read,win,.*?,/);
    const backfilled = csv.split("\n").find((line) => line.startsWith("day,2026-11-03"));
    assert.match(backfilled, /,yes$/);
    const older = csv.split("\n").find((line) => line.startsWith("day,2026-11-02"));
    assert.equal(older.endsWith(",yes"), false);
  });
});

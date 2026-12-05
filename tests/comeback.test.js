import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { buildBackup, buildCsv, validateBackup } from "../js/backup.js";
import { addDays } from "../js/dates.js";
import { setLocale } from "../js/i18n.js";
import { armComeback, comebackFresh, settleComeback } from "../js/motion.js";
import { buildGoalWeek, goalStats, seriesRecord } from "../js/selectors.js";
import { comebackLine, judgeComeback, makeWeekSnapshot, milestoneProgress, recoveryBadge, rewardState } from "../js/scoring.js";

afterEach(() => setLocale("en"));

function goal(overrides = {}) {
  return {
    id: "g1",
    name: "Basketball",
    weeklyTarget: 4,
    restDays: [],
    completionMethod: "manual",
    status: "active",
    skipIntervals: [],
    weeklyReward: { name: "Court time", description: "", priceLabel: "", imageId: null },
    createdAt: "2026-11-02T00:00:00.000Z",
    createdOn: "2026-11-02",
    ...overrides,
  };
}

function app(item, records, extra = {}) {
  return {
    settings: { weekStartsOn: extra.weekStartsOn || "monday" },
    weekSnapshots: extra.weekSnapshots || [],
    dailyRecords: records,
    sleepRecords: [],
    milestones: [],
    rewardClaims: [],
    goals: [item],
    journal: [],
    weeklyReviews: [],
    notes: [],
    images: [],
  };
}

function wins(dates, extra = {}) {
  return dates.map((date) => ({
    id: `g1:${date}`,
    goalId: "g1",
    date,
    explicit: "win",
    ...extra,
  }));
}

function days(start, count) {
  return Array.from({ length: count }, (_, index) => addDays(start, index));
}

function statsFor(item, records, today, extra) {
  return goalStats(item, app(item, records, extra), today);
}

describe("comeback series", () => {
  it("sets the next week's make-up total from the shortfall and only from that week", () => {
    const item = goal();
    const three = statsFor(item, wins(days("2026-11-02", 3)), "2026-11-09");
    const offer = three.weeks.at(-1).comeback;
    assert.equal(three.weeks[0].result.status, "lost");
    assert.equal(three.weeks[0].result.wins, 3);
    assert.equal(offer.kind, "open");
    assert.equal(offer.required, 5);
    assert.equal(offer.wins, 0);
    assert.equal(comebackLine(offer), "Comeback 0/5");

    const two = statsFor(item, wins(days("2026-11-02", 2)), "2026-11-09");
    assert.equal(two.weeks.at(-1).comeback.required, 6);
    assert.equal(buildGoalWeek(item, app(item, wins(days("2026-11-02", 3))), "2026-11-09", "2026-11-09").comeback.required, 5);
  });

  it("recovers the previous series when the next one hits the make-up total", () => {
    const item = goal();
    const records = wins([...days("2026-11-02", 3), ...days("2026-11-09", 5)]);
    const { weeks, stats } = statsFor(item, records, "2026-11-14");
    const [first, second] = weeks;
    assert.equal(first.recovery.kind, "recovered");
    assert.equal(first.result.status, "lost");
    assert.equal(second.result.status, "won");
    assert.equal(second.result.wins, 5);
    assert.equal(second.comeback.kind, "recovered");
    assert.equal(comebackLine(second.comeback), "Recovered 5/5");
    assert.equal(recoveryBadge(first.recovery), "Recovered");
    assert.equal(stats.currentStreak, 2);
    assert.equal(stats.longestStreak, 2);
    assert.equal(stats.totalWon, 2);
    assert.equal(stats.totalLost, 0);
    assert.equal(stats.totalRecovered, 1);
    assert.equal(stats.winRate, 1);
    assert.equal(rewardState(first.result.status, null), "locked");
    assert.equal(first.rewardStatus, "locked");
    assert.equal(rewardState(second.result.status, null), "unlocked");
    const progress = milestoneProgress(weeks.map(seriesRecord), { kind: "consecutive", required: 2 });
    assert.equal(progress.current, 2);
    assert.equal(progress.reached, true);
  });

  it("wins the current series without recovering the previous one when only the normal target is met", () => {
    const item = goal();
    const records = wins([...days("2026-11-02", 3), ...days("2026-11-09", 4)]);
    const { weeks, stats } = statsFor(item, records, "2026-11-16");
    assert.equal(weeks[0].recovery.kind, "missed");
    assert.equal(weeks[0].result.status, "lost");
    assert.equal(weeks[1].result.status, "won");
    assert.equal(weeks[1].comeback.kind, "missed");
    assert.equal(comebackLine(weeks[1].comeback), "Comeback missed");
    assert.equal(recoveryBadge(weeks[0].recovery), "Missed");
    assert.equal(stats.currentStreak, 1);
    assert.equal(stats.totalWon, 1);
    assert.equal(stats.totalLost, 1);
    assert.equal(stats.totalRecovered, 0);
    assert.equal(weeks[0].rewardStatus, "locked");
    assert.equal(weeks[1].rewardStatus, "unlocked");
  });

  it("loses both series and offers the following week only the new shortfall", () => {
    const item = goal();
    const records = wins([...days("2026-11-02", 2), ...days("2026-11-09", 3)]);
    const { weeks } = statsFor(item, records, "2026-11-16");
    assert.equal(weeks[0].result.wins, 2);
    assert.equal(weeks[0].recovery.kind, "missed");
    assert.equal(weeks[1].result.status, "lost");
    assert.equal(weeks[1].result.wins, 3);
    assert.equal(weeks[2].comeback.kind, "open");
    assert.equal(weeks[2].comeback.required, 5);
    assert.notEqual(weeks[2].comeback.required, 6);
  });

  it("does not let a later series recover anything but the one before it", () => {
    const item = goal();
    const records = wins([
      ...days("2026-11-02", 3),
      ...days("2026-11-09", 2),
      ...days("2026-11-16", 7),
    ]);
    const { weeks, stats } = statsFor(item, records, "2026-11-23");
    assert.equal(weeks[0].recovery.kind, "missed");
    assert.equal(weeks[1].recovery.kind, "recovered");
    assert.equal(weeks[1].recovery.required, 6);
    assert.equal(weeks[2].result.status, "won");
    assert.equal(stats.currentStreak, 2);
    assert.equal(stats.totalLost, 1);
    assert.equal(stats.totalRecovered, 1);
  });

  it("refuses a make-up total above 7 instead of showing an impossible target", () => {
    const item = goal();
    const { weeks } = statsFor(item, [], "2026-11-09");
    assert.equal(weeks[0].result.wins, 0);
    assert.equal(weeks[0].recovery.kind, "unrecoverable");
    assert.equal(weeks[0].recovery.required, 8);
    assert.equal(weeks[1].comeback.kind, "unrecoverable");
    assert.equal(comebackLine(weeks[1].comeback), "Not recoverable");
    assert.equal(recoveryBadge(weeks[0].recovery), "Not recoverable");
    assert.match(comebackLine(weeks[1].comeback), /^(?!.*\d).*$/);
  });

  it("keeps a make-up of exactly 7 when the next week can still reach it", () => {
    const item = goal();
    const { weeks } = statsFor(item, wins(["2026-11-02"]), "2026-11-09");
    assert.equal(weeks[1].comeback.kind, "open");
    assert.equal(weeks[1].comeback.required, 7);
    assert.equal(weeks[1].playable, 7);
  });

  it("marks the loss not recoverable when rest days leave too few days", () => {
    const item = goal({ restDays: [0, 6] });
    const { weeks } = statsFor(item, wins(days("2026-11-02", 2)), "2026-11-09");
    assert.equal(weeks[0].result.wins, 2);
    assert.equal(weeks[0].result.neutral, 2);
    assert.equal(weeks[1].playable, 5);
    assert.equal(weeks[1].comeback.required, 6);
    assert.equal(weeks[1].comeback.kind, "unrecoverable");
    assert.equal(comebackLine(weeks[1].comeback), "Not recoverable");
  });

  it("marks the loss not recoverable when a pause leaves the next series short", () => {
    const item = goal({
      skipIntervals: [{ start: "2026-11-09", end: "2026-11-11" }],
    });
    const { weeks } = statsFor(item, wins(days("2026-11-02", 3)), "2026-11-09");
    assert.equal(weeks[1].playable, 4);
    assert.equal(weeks[1].comeback.required, 5);
    assert.equal(weeks[1].comeback.kind, "unrecoverable");
  });

  it("does not open a make-up while the short series is still inside its own week", () => {
    const item = goal();
    const { weeks } = statsFor(item, [], "2026-11-06");
    assert.equal(weeks.length, 1);
    assert.equal(weeks[0].result.status, "lost");
    assert.equal(weeks[0].result.weekClosed, false);
    assert.equal(weeks[0].recovery, null);
    assert.equal(judgeComeback(
      { result: { status: "lost", weekClosed: false, target: 4, wins: 0, chances: 3 } },
      { result: { status: "in_progress", weekClosed: false, target: 4, wins: 0, chances: 7 }, playable: 7 },
    ), null);
  });

  it("keeps an open make-up off the streak until the total is actually reached", () => {
    const item = goal();
    const open = statsFor(item, wins([...days("2026-11-02", 3), ...days("2026-11-09", 3)]), "2026-11-12");
    assert.equal(open.weeks[1].comeback.kind, "open");
    assert.equal(open.weeks[1].comeback.wins, 3);
    assert.equal(open.weeks[1].comeback.required, 5);
    assert.equal(comebackLine(open.weeks[1].comeback), "Comeback 3/5");
    assert.equal(open.weeks[0].recovery.kind, "open");
    assert.equal(open.stats.currentStreak, 0);
    assert.equal(open.stats.totalRecovered, 0);

    const closed = statsFor(item, wins([...days("2026-11-02", 3), ...days("2026-11-09", 5)]), "2026-11-13");
    assert.equal(closed.weeks[1].result.status, "won");
    assert.equal(closed.weeks[0].recovery.kind, "recovered");
    assert.equal(closed.stats.currentStreak, 2);
  });

  it("can miss the make-up after the normal target is already won", () => {
    const item = goal({ restDays: [0] });
    const records = [
      ...wins([...days("2026-11-02", 3), ...days("2026-11-09", 4)]),
      { id: "g1:2026-11-13", goalId: "g1", date: "2026-11-13", explicit: "loss" },
      { id: "g1:2026-11-14", goalId: "g1", date: "2026-11-14", explicit: "loss" },
    ];
    const { weeks } = statsFor(item, records, "2026-11-14");
    const current = weeks[1];
    assert.equal(current.result.status, "won");
    assert.equal(current.result.wins, 4);
    assert.equal(current.result.weekClosed, false);
    assert.equal(current.comeback.kind, "missed");
    assert.equal(weeks[0].recovery.kind, "missed");
  });

  it("counts a backfilled win toward the make-up total", () => {
    const item = goal();
    const records = [
      ...wins(days("2026-11-02", 3)),
      ...wins(days("2026-11-09", 4)),
      ...wins(["2026-11-13"], { backfilled: true }),
    ];
    const { weeks } = statsFor(item, records, "2026-11-16");
    assert.equal(weeks[1].result.wins, 5);
    assert.equal(weeks[0].recovery.kind, "recovered");
    assert.equal(records.at(-1).backfilled, true);
  });

  it("uses the closed week's own target when that target has since changed", () => {
    const item = goal({ weeklyTarget: 4 });
    const snapshot = makeWeekSnapshot({ ...item, weeklyTarget: 5 }, "2026-11-02", "monday", "2026-11-02T00:00:00.000Z");
    const short = statsFor(item, wins([...days("2026-11-02", 3), ...days("2026-11-09", 4)]), "2026-11-16", {
      weekSnapshots: [snapshot],
    });
    assert.equal(short.weeks[0].result.target, 5);
    assert.equal(short.weeks[0].recovery.required, 7);
    assert.equal(short.weeks[0].recovery.kind, "missed");
    assert.equal(short.weeks[1].result.status, "won");

    const full = statsFor(item, wins([...days("2026-11-02", 3), ...days("2026-11-09", 7)]), "2026-11-16", {
      weekSnapshots: [snapshot],
    });
    assert.equal(full.weeks[0].recovery.kind, "recovered");
    assert.equal(full.weeks[1].result.status, "won");
  });

  it("lines the make-up up on a Sunday week", () => {
    const item = goal({
      createdAt: "2026-11-01T00:00:00.000Z",
      createdOn: "2026-11-01",
    });
    const records = wins([...days("2026-11-01", 3), ...days("2026-11-08", 5)]);
    const { weeks } = statsFor(item, records, "2026-11-15", { weekStartsOn: "sunday" });
    assert.equal(weeks[0].weekStart, "2026-11-01");
    assert.equal(weeks[1].weekStart, "2026-11-08");
    assert.equal(weeks[0].recovery.kind, "recovered");
    assert.equal(weeks[1].result.status, "won");
  });

  it("writes the result into the history CSV and the backup without an impossible target", async () => {
    const item = goal();
    const recovered = app(item, wins([...days("2026-11-02", 3), ...days("2026-11-09", 5)]));
    const csv = buildCsv(recovered, "2026-11-16");
    assert.match(csv, /^type,date,goal,status,detail,note,corrected,backfilled/);
    assert.match(csv, /series,2026-11-02,Basketball,recovered,/);
    assert.match(csv, /comeback 5\/5/);
    assert.match(csv, /series,2026-11-09,Basketball,won,/);
    const missed = buildCsv(app(item, wins([...days("2026-11-02", 3), ...days("2026-11-09", 4)])), "2026-11-16");
    assert.match(missed, /series,2026-11-02,Basketball,missed,/);
    assert.match(missed, /comeback missed/);
    const impossible = buildCsv(app(item, []), "2026-11-09");
    assert.match(impossible, /series,2026-11-02,Basketball,unrecoverable,/);
    assert.match(impossible, /not recoverable/);
    assert.doesNotMatch(impossible, /\/8/);

    const payload = await buildBackup(app(item, []), "2026-11-09");
    assert.equal(payload.version, 2);
    const current = payload.seriesResults.find((row) => row.weekStart === "2026-11-09");
    assert.equal(current.comeback, "unrecoverable");
    assert.equal(current.comebackTarget, null);
    assert.equal(validateBackup(payload), "");
    const legacy = { app: "B4O7", version: 1, goals: [{ id: "g1", name: "Basketball", weeklyTarget: 4 }] };
    assert.equal(validateBackup(legacy), "");
  });

  it("speaks the make-up in English and Simplified Chinese", () => {
    setLocale("en");
    assert.equal(comebackLine({ kind: "open", wins: 3, required: 5 }), "Comeback 3/5");
    assert.equal(comebackLine({ kind: "recovered", wins: 5, required: 5 }), "Recovered 5/5");
    assert.equal(comebackLine({ kind: "missed", required: 5, wins: 4 }), "Comeback missed");
    assert.equal(comebackLine({ kind: "unrecoverable", required: 8, wins: 0 }), "Not recoverable");
    assert.equal(recoveryBadge({ kind: "recovered" }), "Recovered");
    assert.equal(recoveryBadge({ kind: "missed" }), "Missed");
    assert.equal(recoveryBadge({ kind: "open" }), "Comeback");

    setLocale("zh");
    assert.equal(comebackLine({ kind: "open", wins: 3, required: 5 }), "追分 3/5");
    assert.equal(comebackLine({ kind: "recovered", wins: 5, required: 5 }), "追回 5/5");
    assert.equal(comebackLine({ kind: "missed" }), "追分未成");
    assert.equal(comebackLine({ kind: "unrecoverable", required: 8 }), "无法追回");
    assert.equal(recoveryBadge({ kind: "recovered" }), "追回");
    assert.equal(recoveryBadge({ kind: "missed" }), "未追回");
    assert.equal(recoveryBadge({ kind: "unrecoverable" }), "无法追回");
    assert.equal(recoveryBadge({ kind: "open" }), "追分");
  });

  it("arms the celebration once, then lets it settle", () => {
    const key = "card:g1:2026-11-09";
    assert.equal(comebackFresh(key), false);
    armComeback(key);
    assert.equal(comebackFresh(key), true);
    settleComeback(key);
    assert.equal(comebackFresh(key), false);
  });
});

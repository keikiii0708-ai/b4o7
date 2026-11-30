import { addDays, formatShortDate, weekMeta } from "../dates.js";
import { intlLocale, stateLabel, t } from "../i18n.js";
import { armCheck } from "../motion.js";
import { buildGoalWeek } from "../selectors.js";
import { backfillDates, backfillOffer } from "../backfill.js";
import { thresholdMet } from "../scoring.js";
import { checkMark, h, sheetFrame } from "../ui.js";

export function backfillLink(ctx, goal) {
  if (!goal || goal.status !== "active") return null;
  return h("button", {
    class: "backfill-link",
    "data-action": "backfill",
    "aria-label": t("backfill.openFor", { name: goal.name }),
    onClick: () => {
      ctx.memory.backfill = { goalId: goal.id };
      ctx.draw();
    },
  }, t("backfill.open"));
}

export function renderBackfillSheet(ctx) {
  const goalId = ctx.memory.backfill?.goalId;
  if (!goalId) return null;
  const goal = ctx.state.goals.find((item) => item.id === goalId);
  if (!goal) return null;
  const rows = backfillRows(ctx, goal);
  const close = () => {
    ctx.memory.backfill = null;
    ctx.draw();
  };
  return sheetFrame({
    title: t("backfill.title"),
    onClose: close,
    children: [
      h("p", { class: "hint", text: goal.name }),
      h("p", { class: "backfill-lead", text: t("backfill.lead") }),
      rows.length
        ? h("div", { class: "backfill-list" }, rows.map((row) => renderRow(ctx, goal, row)))
        : h("p", { class: "muted backfill-empty", text: t("backfill.empty") }),
    ],
  });
}

function backfillRows(ctx, goal) {
  const weekStartsOn = ctx.state.settings.weekStartsOn || "monday";
  const createdOn = String(goal.createdOn || goal.createdAt || "").slice(0, 10);
  const weeks = new Map();
  const weekFor = (date) => {
    const start = weekMeta(date, weekStartsOn).start;
    if (!weeks.has(start)) weeks.set(start, buildGoalWeek(goal, ctx.state, start, ctx.today, ctx.now));
    return weeks.get(start);
  };
  const rows = [];
  for (const date of backfillDates(ctx.today, weekStartsOn)) {
    const week = weekFor(date);
    const index = week.dates.indexOf(date);
    const dayState = index >= 0 ? week.dayStates[index] : "none";
    const record = (ctx.state.dailyRecords || []).find((item) => item.goalId === goal.id && item.date === date) || null;
    const method = week.snapshot.completionMethod || goal.completionMethod || "manual";
    const offer = backfillOffer({
      date,
      today: ctx.today,
      weekStartsOn,
      createdOn,
      skipIntervals: goal.skipIntervals || [],
      restDays: week.snapshot.restDays || [],
      method,
      dayState,
      record,
      thresholdTarget: week.snapshot.thresholdTarget,
    });
    if (offer.action === "hidden") continue;
    rows.push({
      date,
      dayState,
      record,
      offer,
      method,
      label: week.snapshot.thresholdLabel || goal.thresholdLabel || t("goal.countFallback"),
      target: week.snapshot.thresholdTarget ?? goal.thresholdTarget ?? "",
    });
  }
  return rows;
}

function renderRow(ctx, goal, row) {
  const { date, dayState, record, offer, method } = row;
  const title = date === addDays(ctx.today, -1) ? t("backfill.yesterday") : formatShortDate(date);
  const bits = [];
  if (date === addDays(ctx.today, -1)) bits.push(formatShortDate(date));
  bits.push(weekdayName(date));
  bits.push(stateLabel(dayState));
  const hints = [bits.join(" · ")];
  if (record?.backfilled) hints.push(t("history.backfilled"));
  if (offer.action === "mark" && method === "timer") hints.push(t("backfill.timerHint"));
  if (offer.action === "amount" || offer.action === "undo-amount") {
    hints.push(t("backfill.amountHint", { target: row.target, label: row.label }));
  }
  if (offer.action === "sleep") hints.push(t("backfill.sleepHint"));
  return h("div", { class: "backfill-row", "data-date": date }, [
    h("div", { class: "backfill-copy" }, [
      h("strong", { text: title }),
      ...hints.map((text) => h("span", { class: "hint", text })),
    ]),
    h("div", { class: "backfill-action" }, rowAction(ctx, goal, row)),
  ]);
}

function rowAction(ctx, goal, row) {
  const { date, offer, record } = row;
  const key = `backfill:${goal.id}:${date}`;
  if (offer.action === "rest") return h("span", { class: "pill", text: t("state.neutral") });
  if (offer.action === "won") {
    return h("span", { class: "pill win with-check" }, [checkMark(), t("state.win")]);
  }
  if (offer.action === "undo-explicit") {
    return h("button", {
      class: "btn ghost small with-check",
      "data-check-key": key,
      "data-checked": "1",
      onClick: () => ctx.actions.setDayExplicit(goal.id, date, null),
    }, [checkMark(), t("action.undo")]);
  }
  if (offer.action === "undo-amount") {
    return h("button", {
      class: "btn ghost small with-check",
      "data-check-key": key,
      "data-checked": "1",
      onClick: () => ctx.actions.logThreshold(goal.id, date, "", { backfill: false }),
    }, [checkMark(), t("action.undo")]);
  }
  if (offer.action === "sleep") {
    return h("button", {
      class: "btn ghost small",
      onClick: () => ctx.go("/sleep"),
    }, t("backfill.openSleep"));
  }
  if (offer.action === "amount") {
    return h("form", {
      class: "inline-form",
      onSubmit: (event) => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get("value") ?? "").trim();
        if (!value) {
          ctx.actions.logThreshold(goal.id, date, "", { backfill: false });
          return;
        }
        if (thresholdMet(value, row.target)) armCheck(key);
        ctx.actions.logThreshold(goal.id, date, value, { backfill: true });
      },
    }, [
      h("input", {
        name: "value",
        type: "number",
        inputmode: "decimal",
        step: "any",
        min: "0",
        "aria-label": row.label,
        value: record?.thresholdValue ?? "",
        placeholder: String(row.target),
        "data-live": "text",
      }),
      h("button", { type: "submit", class: "btn primary small" }, t("action.log")),
    ]);
  }
  return h("button", {
    class: "btn primary small",
    onClick: () => {
      armCheck(key);
      ctx.actions.setDayExplicit(goal.id, date, "win", { backfill: true });
    },
  }, t("goal.logWin"));
}

function weekdayName(iso) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat(intlLocale(), { weekday: "short", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, day)));
}

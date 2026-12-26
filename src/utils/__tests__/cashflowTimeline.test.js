import { nextPlannedOccurrence } from "../cashflowTimeline";

const p = { id: "a", name: "Зарплата", amount: 100, category_id: "c", expected_date: "2026-12-10", is_recurring: true, note: "" };

test("следующее повторение — тот же день следующего месяца, pending", () => {
  expect(nextPlannedOccurrence(p, [p], () => "n1")).toEqual(expect.objectContaining({ id: "n1", expected_date: "2027-01-10", status: "pending", transaction_id: null }));
});

test("повторная оплата после отмены не плодит дубль следующего месяца", () => {
  const next = { ...p, id: "b", expected_date: "2027-01-10", status: "pending" };
  expect(nextPlannedOccurrence(p, [p, next], () => "n1")).toBeNull();
});

test("разовый — без повторения", () => {
  expect(nextPlannedOccurrence({ ...p, is_recurring: false }, [], () => "n1")).toBeNull();
});

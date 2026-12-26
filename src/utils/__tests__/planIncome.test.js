import { incomeRowExpected, incomeExpectedTotal, pendingIncomeItems, withItemDone, itemsForMonth } from "../planIncome";

const rates = { USD: 500 };
const plan = (over = {}) => ({ id: "p1", type: "income", month: "2026-12", cat_id: "salary", plan: 100000, plan_currency: "KZT",
  items: [{ id: "i1", label: "такси", amount: 100000, date: "2026-12-31", done: false }], ...over });
const row = (planData, actual = 0) => ({ plan: planData?.plan ?? 0, planCurrency: planData?.plan_currency ?? "KZT", planData, actual });

describe("ожидаемый доход по статьям", () => {
  test("факт той же категории не закрывает неполученную статью (зарплата ≠ такси)", () => {
    expect(incomeRowExpected(row(plan(), 677808), rates)).toBe(100000);
  });
  test("отмеченная статья больше не ожидается, остальные — да", () => {
    const p = plan({ plan: 150000, items: [
      { id: "i1", amount: 100000, done: true }, { id: "i2", amount: 50000, done: false }, { id: "i3", amount: 0 },
    ] });
    expect(incomeRowExpected(row(p, 0), rates)).toBe(50000);
  });
  test("валюта плана → базовая", () => {
    expect(incomeRowExpected(row(plan({ plan: 100, plan_currency: "USD", items: [{ id: "i1", amount: 100 }] })), rates)).toBe(50000);
  });
  test("старый план без статей — по своей категории, не меньше нуля", () => {
    const p = plan({ items: [] });
    expect(incomeRowExpected(row(p, 30000), rates)).toBe(70000);
    expect(incomeRowExpected(row(p, 200000), rates)).toBe(0);
    expect(incomeRowExpected(row(p, -5000), rates)).toBe(100000);
  });
  test("категория без плана ничего не ждёт; итог — сумма строк", () => {
    expect(incomeRowExpected(row(null, 1866), rates)).toBe(0);
    expect(incomeExpectedTotal([row(plan(), 677808), row(null, 1866)], rates)).toBe(100000);
  });
});

describe("статьи для записи дохода", () => {
  const plans = [
    plan({ items: [{ id: "b", amount: 5, date: null }, { id: "a", amount: 7, date: "2026-12-10" }, { id: "c", amount: 9, done: true }] }),
    plan({ id: "p2", type: "expense" }), plan({ id: "p3", month: "2027-01" }), plan({ id: "p4", cat_id: "other" }),
  ];
  test("только неполученные, этот месяц и категория, по дате", () => {
    expect(pendingIncomeItems(plans, { month: "2026-12", categoryId: "salary" }).map(x => x.item.id)).toEqual(["a", "b"]);
    expect(pendingIncomeItems(plans, { month: "2026-12", categoryId: "" })).toEqual([]);
  });
  test("отметка меняет только свою статью", () => {
    const p = withItemDone(plans[0], "a", true);
    expect(p.items.map(i => !!i.done)).toEqual([false, true, true]);
    expect(p).toMatchObject({ id: "p1", plan: 100000, month: "2026-12" });
  });
});

describe("копия статей на другой месяц", () => {
  let n = 0;
  const newId = () => `n${++n}`;
  test("сбрасывает отметку, переносит день в целевой месяц, зажимает по числу дней", () => {
    const items = [{ id: "i1", amount: 1, date: "2026-12-31", done: true }, { id: "i2", amount: 2, date: null }];
    expect(itemsForMonth(items, "2027-02", newId)).toEqual([
      { id: "n1", amount: 1, date: "2027-02-28", done: false },
      { id: "n2", amount: 2, date: null, done: false },
    ]);
  });
});

describe("withItemDone — связь с транзакцией (v44)", () => {
  const plan = { id: "p", items: [{ id: "a", amount: 10, done: false }, { id: "b", amount: 5, done: true, transaction_id: "t0" }] };
  test("закрыта транзакцией — ссылка пишется, удаление транзакции снимет отметку", () => {
    expect(withItemDone(plan, "a", true, "t1").items[0]).toEqual({ id: "a", amount: 10, done: true, transaction_id: "t1" });
  });
  test("отметка снята вручную — ссылка убирается", () => {
    expect(withItemDone(plan, "b", false).items[1]).toEqual({ id: "b", amount: 5, done: false });
  });
  test("копия плана на другой месяц ссылку не переносит", () => {
    expect(itemsForMonth(plan.items, "2027-01", () => "n")[1]).not.toHaveProperty("transaction_id");
  });
});

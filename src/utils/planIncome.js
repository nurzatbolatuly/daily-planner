// Ожидаемый доход плана месяца — по статьям (month_plans.items), а не «план − весь доход месяца».
// Статью закрывает только отметка «получено» (items[].done): с ленты денежного потока, в бюджете
// или при записи дохода (TxPage). Доход, не отмеченный как статья плана, — незапланированный: он
// растит факт и баланс, но ожидаемое не уменьшает (иначе зарплата закрывала бы ещё не пришедшее такси).
// Тесты — __tests__/planIncome.test.js.
import { pad } from "./date";
import { toBase } from "./format";

export const planItems = planData => (planData?.items || []).filter(it => Number(it.amount) > 0);

// Сколько ещё ждём по строке дохода, в базовой валюте. row — строка план/факт бюджета
// ({ plan, planCurrency, planData, actual }). План без статей (старые записи) — как раньше, но в
// пределах своей категории: факт другой категории его не трогает.
export function incomeRowExpected(row, rates) {
  const items = planItems(row.planData);
  if (items.length) {
    const pending = items.filter(it => !it.done).reduce((s, it) => s + Number(it.amount), 0);
    return toBase(pending, row.planCurrency, rates);
  }
  return Math.max(toBase(row.plan, row.planCurrency, rates) - Math.max(row.actual, 0), 0);
}

export const incomeExpectedTotal = (rows, rates) => rows.reduce((s, r) => s + incomeRowExpected(r, rates), 0);

// Неполученные статьи дохода месяца в категории — варианты «Это из плана» при записи дохода.
// → [{ plan, item }], по дате статьи (без даты — в конце).
export function pendingIncomeItems(monthPlans, { month, categoryId }) {
  if (!month || !categoryId) return [];
  return monthPlans
    .filter(p => p.type === "income" && p.month === month && p.cat_id === categoryId)
    .flatMap(plan => planItems(plan).filter(it => !it.done).map(item => ({ plan, item })))
    .sort((a, b) => (a.item.date || "9999").localeCompare(b.item.date || "9999"));
}

// Строка month_plans с отметкой статьи; остальные поля — как были (upsert перезаписывает строку).
// transactionId — статью закрыла эта транзакция: её удаление снимет отметку (v44, триггер БД
// transactions_undo_links). Снятие отметки вручную связь убирает.
export const withItemDone = (plan, itemId, done, transactionId = null) => ({
  ...plan,
  items: (plan.items || []).map(it => {
    if (it.id !== itemId) return it;
    const { transaction_id: _link, ...rest } = it;
    return done && transactionId ? { ...rest, done, transaction_id: transactionId } : { ...rest, done };
  }),
});

// Статьи для копии плана на другой месяц: новые id, отметка «получено/оплачено» сброшена, день
// статьи — в целевом месяце (зажат по числу дней: 31 → 28 в феврале).
export function itemsForMonth(items = [], targetMonthKey, newId) {
  const [y, m] = targetMonthKey.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  return items.map(({ transaction_id: _link, ...it }) => ({
    ...it,
    id: newId(),
    done: false,
    date: it.date ? `${targetMonthKey}-${pad(Math.min(Number(it.date.split("-")[2]), daysInMonth))}` : it.date ?? null,
  }));
}

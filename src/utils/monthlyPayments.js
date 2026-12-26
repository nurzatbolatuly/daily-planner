// Прогноз ежемесячных платежей (recurring + кредиты) на будущий месяц — для планирования денег
// на «Ежемесячных платежах». Только чтение: ничего не пишет, статусы оплаты будущих месяцев не
// существуют (last_fired/last_paid_month хранят только текущий месяц).
import { BASE_CUR } from "../constants/currencies";
import { DEFAULT_BILL_PRIORITY } from "../constants/money";
import { round2 } from "./format";
import { annualToMonthlyRate, effectivePayment } from "./loan";
import { addMonths } from "./cashflowTimeline";

// "2026-12" + 1 → "2027-01".
export const shiftMonthKey = (mk, n) => addMonths(`${mk}-01`, n).slice(0, 7);

// start_date хранится как "YYYY-MM-DD" — месяц берётся строкой, без Date (часовой пояс не влияет).
const startMonthOf = row => (row.start_date ? String(row.start_date).slice(0, 7) : null);

// Валюта платежа — валюта его счёта по умолчанию, как в строке списка (MonthlyPaymentsListPage).
export const billCurrency = (bill, accounts = []) =>
  accounts.find(a => a.id === bill.acc_id)?.currency || BASE_CUR;

// Обязательный ли платёж (v43): у кредита пропустить нельзя никогда, у recurring — по priority.
export const isRequiredPayment = (kind, row) =>
  kind === "loan" || (row.priority || DEFAULT_BILL_PRIORITY) === DEFAULT_BILL_PRIORITY;

// Категория транзакции при оплате платежа: выбранная в форме, если она ещё существует, иначе
// системная «Платежи» (категорию могли удалить после настройки платежа).
export const billCategoryId = (bill, expCats = [], systemCats = {}) =>
  (bill.cat_id && expCats.some(c => c.id === bill.cat_id) ? bill.cat_id : systemCats.bills);

// Сумма строк в базовой валюте; required — только обязательные.
export const sumPayments = (rows, toBaseFn, { required = false } = {}) =>
  rows.reduce((s, r) => (required && !r.required ? s : s + toBaseFn(r.amount, r.currency)), 0);

// Взнос по кредиту в месяце targetMk (≥ currentMk) по ТЕКУЩЕМУ остатку: плановые взносы месяцев до
// targetMk прогоняются тем же расчётом тела/процентов, что и при оплате (MonthlyPaymentsListPage
// bulkPay, LoanDetailPage) — неоплаченный текущий месяц считается оплаченным в срок. Последний взнос
// — закрывающий (остаток + проценты), поэтому может быть меньше обычного. 0 — платить не нужно:
// кредит закроется раньше, ещё не стартует или не активен.
export function loanDueInMonth(loan, currentMk, targetMk) {
  if (loan.status !== "active" || targetMk < currentMk) return 0;
  const rate = annualToMonthlyRate(loan.rate_annual);
  const payment = effectivePayment(loan, rate);
  const startMk = startMonthOf(loan);
  let balance = Number(loan.remaining_principal) || 0;

  for (let mk = currentMk; mk <= targetMk; mk = shiftMonthKey(mk, 1)) {
    if (startMk && mk < startMk) continue;
    if (mk === currentMk && loan.last_paid_month === currentMk) continue;
    if (balance <= 0.01) return 0;
    const interest = round2(balance * rate);
    const amount = Math.min(payment, round2(balance + interest));
    if (mk === targetMk) return amount;
    balance = round2(Math.max(balance - Math.max(amount - interest, 0), 0));
  }
  return 0;
}

// Все платежи, которые придётся внести в месяце targetMk. Формат строк — как у списка на
// странице ({ kind, id, name, amount, currency, required }), чтобы сравнивать с текущим месяцем по id.
export function paymentsDueInMonth({ recurring = [], loans = [], accounts = [] }, currentMk, targetMk) {
  const bills = recurring
    .filter(r => r.active !== false)
    .filter(r => { const s = startMonthOf(r); return !s || s <= targetMk; })
    .map(r => ({ kind: "bill", id: r.id, name: r.name, amount: Number(r.amount) || 0, currency: billCurrency(r, accounts), required: isRequiredPayment("bill", r) }));
  const loanRows = loans
    .map(l => ({ kind: "loan", id: l.id, name: l.name, amount: loanDueInMonth(l, currentMk, targetMk), currency: l.currency || BASE_CUR, required: true }))
    .filter(l => l.amount > 0);
  return [...bills, ...loanRows];
}

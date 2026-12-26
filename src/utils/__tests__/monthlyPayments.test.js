import { describe, it, expect } from "vitest";
import {
  shiftMonthKey, loanDueInMonth, paymentsDueInMonth, billCurrency,
  isRequiredPayment, billCategoryId, sumPayments,
} from "../monthlyPayments";

const loan = (over = {}) => ({
  id: "l1", name: "Рассрочка", status: "active", rate_annual: 0, principal: 300,
  term_months: 3, payment: 100, remaining_principal: 300, last_paid_month: null, start_date: null,
  ...over,
});

describe("shiftMonthKey", () => {
  it("переходит через год в обе стороны", () => {
    expect(shiftMonthKey("2026-12", 1)).toBe("2027-01");
    expect(shiftMonthKey("2027-01", -1)).toBe("2026-12");
  });
});

describe("loanDueInMonth", () => {
  it("неоплаченный текущий месяц считается оплаченным в срок", () => {
    expect(loanDueInMonth(loan({ remaining_principal: 200 }), "2026-12", "2027-01")).toBe(100);
    // Остался один взнос, и он в этом месяце — в следующем платить нечего.
    expect(loanDueInMonth(loan({ remaining_principal: 100 }), "2026-12", "2027-01")).toBe(0);
  });

  it("текущий месяц уже оплачен — следующий по остатку", () => {
    expect(loanDueInMonth(loan({ remaining_principal: 100, last_paid_month: "2026-12" }), "2026-12", "2027-01")).toBe(100);
  });

  it("последний взнос — закрывающий, меньше обычного", () => {
    expect(loanDueInMonth(loan({ remaining_principal: 130 }), "2026-12", "2027-01")).toBe(30);
  });

  it("учитывает проценты на остаток", () => {
    // 12% годовых → 1% в месяц: 100 − 1 = 99 тела, остаток 1 → закрывающий 1.01.
    expect(loanDueInMonth(loan({ rate_annual: 12, remaining_principal: 100 }), "2026-12", "2027-01")).toBe(1.01);
  });

  it("ещё не стартовавший кредит — первый взнос в месяц старта", () => {
    const l = loan({ start_date: "2027-01-15" });
    expect(loanDueInMonth(l, "2026-12", "2027-01")).toBe(100);
    expect(loanDueInMonth(loan({ start_date: "2027-02-15" }), "2026-12", "2027-01")).toBe(0);
  });

  it("закрытый кредит — 0", () => {
    expect(loanDueInMonth(loan({ status: "closed" }), "2026-12", "2027-01")).toBe(0);
  });
});

describe("paymentsDueInMonth", () => {
  const accounts = [{ id: "a1", currency: "USD" }];
  const recurring = [
    { id: "r1", name: "Spotify", amount: 2000, active: true, acc_id: null, priority: "optional" },
    { id: "r2", name: "Аренда", amount: "150000", acc_id: "a1" },
    { id: "r3", name: "Выкл", amount: 10, active: false },
    { id: "r4", name: "Спортзал", amount: 15000, start_date: "2027-02-01" },
  ];

  it("платежи и кредиты следующего месяца; неактивные и не стартовавшие — нет", () => {
    const rows = paymentsDueInMonth(
      { recurring, loans: [loan(), loan({ id: "l2", remaining_principal: 100 })], accounts },
      "2026-12", "2027-01",
    );
    expect(rows).toEqual([
      { kind: "bill", id: "r1", name: "Spotify", amount: 2000, currency: "KZT", required: false },
      { kind: "bill", id: "r2", name: "Аренда", amount: 150000, currency: "USD", required: true },
      { kind: "loan", id: "l1", name: "Рассрочка", amount: 100, currency: "KZT", required: true },
    ]);
  });

  it("billCurrency — валюта счёта или базовая", () => {
    expect(billCurrency({ acc_id: "a1" }, accounts)).toBe("USD");
    expect(billCurrency({ acc_id: "x" }, accounts)).toBe("KZT");
  });
});

describe("isRequiredPayment", () => {
  it("кредит всегда обязательный, платёж — по priority, без значения — обязательный", () => {
    expect(isRequiredPayment("loan", { priority: "optional" })).toBe(true);
    expect(isRequiredPayment("bill", { priority: "optional" })).toBe(false);
    expect(isRequiredPayment("bill", { priority: "required" })).toBe(true);
    expect(isRequiredPayment("bill", {})).toBe(true);
  });
});

describe("billCategoryId", () => {
  const expCats = [{ id: "home" }, { id: "bills-id" }];
  const systemCats = { bills: "bills-id" };
  it("выбранная категория, если она существует", () => {
    expect(billCategoryId({ cat_id: "home" }, expCats, systemCats)).toBe("home");
  });
  it("нет или удалена — системная «Платежи»", () => {
    expect(billCategoryId({ cat_id: null }, expCats, systemCats)).toBe("bills-id");
    expect(billCategoryId({ cat_id: "gone" }, expCats, systemCats)).toBe("bills-id");
  });
});

describe("sumPayments", () => {
  const rows = [
    { amount: 100, currency: "KZT", required: true },
    { amount: 2, currency: "USD", required: false },
  ];
  const toBaseFn = (a, c) => (c === "USD" ? a * 500 : a);
  it("все или только обязательные, в базовой валюте", () => {
    expect(sumPayments(rows, toBaseFn)).toBe(1100);
    expect(sumPayments(rows, toBaseFn, { required: true })).toBe(100);
  });
});

// Доход закрывает статью плана только явным выбором «Это из плана?» (utils/planIncome.js).
import { act, fireEvent, render, screen } from "@testing-library/react";
import { supaRpc, supaUpsert } from "../../../../lib/supabase";
import { TxPage } from "../TxPage";

vi.mock("../../../../lib/supabase", () => ({ supabase: { from: vi.fn() }, supaRpc: vi.fn(), supaUpsert: vi.fn() }));
vi.mock("../../../../lib/receiptsApi", () => ({ fetchTransactionReceipt: () => Promise.resolve(null) }));

const accounts = [{ id: "kaspi", name: "Kaspi", currency: "KZT", balance: 1000, icon: "bank", color: "#f00" }];
const incCats = [{ id: "salary", name: "Зарплата", icon: "salary" }, { id: "other", name: "Прочее", icon: "other" }];
const plan = { id: "p1", type: "income", month: "2026-12", cat_id: "salary", plan: 100000, plan_currency: "KZT",
  items: [{ id: "i1", label: "такси", amount: 100000, date: "2026-12-31", done: false }] };
const prefill = { type: "income", account_id: "kaspi", category_id: "salary", date: "2026-12-25", currency: "KZT" };

const renderPage = (over = {}) => {
  const onBack = vi.fn();
  render(<TxPage accounts={accounts} expCats={[]} incCats={incCats} monthPlans={[plan]} onBack={onBack} prefill={prefill} {...over}/>);
  return onBack;
};
const flush = () => act(() => Promise.resolve());
const saveBtn = () => screen.getByRole("button", { name: /Сохранить|Добавить/ });

test("по умолчанию доход незапланированный — статья не отмечается", async () => {
  renderPage();
  expect(screen.getByRole("radio", { name: "Нет, незапланированный" })).toHaveAttribute("aria-checked", "true");
  fireEvent.change(screen.getByPlaceholderText("0"), { target: { value: "677808" } });
  fireEvent.click(saveBtn());
  await flush();
  expect(supaRpc).toHaveBeenCalledWith("save_tx", expect.anything());
  expect(supaUpsert).not.toHaveBeenCalledWith("month_plans", expect.anything());
});

test("выбранная статья: подставляет сумму и отмечается полученной", async () => {
  renderPage();
  fireEvent.click(screen.getByRole("radio", { name: /такси/ }));
  expect(screen.getByPlaceholderText("0")).toHaveValue("100 000");
  fireEvent.click(saveBtn());
  await flush();
  expect(supaUpsert).toHaveBeenCalledWith("month_plans", expect.objectContaining({ id: "p1", items: [expect.objectContaining({ id: "i1", done: true })] }));
  expect(supaRpc).toHaveBeenCalledWith("save_tx", expect.anything());
});

test("запись упала — отметка снимается", async () => {
  supaRpc.mockRejectedValueOnce(new Error("boom"));
  renderPage();
  fireEvent.click(screen.getByRole("radio", { name: /такси/ }));
  fireEvent.click(saveBtn());
  await flush(); await flush();
  expect(supaUpsert).toHaveBeenLastCalledWith("month_plans", plan);
});

test("другая категория или правка — выбора нет", () => {
  renderPage({ prefill: { ...prefill, category_id: "other" } });
  expect(screen.queryByText("Это из плана?")).toBeNull();
});

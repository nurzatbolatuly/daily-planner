import { act, fireEvent, render, screen } from "@testing-library/react";
import { TxPage } from "../TxPage";
import { supabase, supaRpc, supaUpsert } from "../../../../lib/supabase";

vi.mock("../../../../lib/supabase", () => ({ supabase: { from: vi.fn() }, supaRpc: vi.fn(), supaUpsert: vi.fn() }));
vi.mock("../../../../lib/receiptsApi", () => ({ fetchTransactionReceipt: () => Promise.resolve(null) }));

const accounts = [{ id: "kaspi", name: "Kaspi", currency: "KZT", balance: 1000, icon: "bank", color: "#f00" }];
const expCats = [{ id: "rest", name: "Рестораны", icon: "eating" }];
const incCats = [{ id: "sal", name: "Зарплата", icon: "salary" }];
const props = { accounts, expCats, incCats, debtPeople: [{ id: "p1", name: "Бек" }], setDebtPeople: vi.fn(), onBack: vi.fn() };

let update, del;
beforeEach(() => {
  supaRpc.mockResolvedValue(null);
  supaUpsert.mockResolvedValue(null);
  update = vi.fn(() => ({ eq: () => Promise.resolve({ error: null }) }));
  del = vi.fn(() => ({ in: () => Promise.resolve({ error: null }) }));
  supabase.from.mockReturnValue({ update, delete: del });
});

test("«взял в долг» — без категории: сохраняется как долг, а не как доход", async () => {
  const edit = { id: "t1", type: "income", amount: 5000, currency: "KZT", category_id: null, account_id: "kaspi", date: "2026-12-01", note: "Получен в долг" };
  const debtEvents = [{ id: "d1", transaction_id: "t1", type: "they_paid", person_id: "p1", amount: -5000 }];
  render(<TxPage {...props} edit={edit} debtEvents={debtEvents}/>);
  await act(() => Promise.resolve());
  expect(screen.queryByText("Категории")).toBeNull();
  expect(screen.getByText("Бек")).toBeInTheDocument();

  fireEvent.click(screen.getByText("Сохранить"));
  await act(() => Promise.resolve());
  expect(supaRpc).toHaveBeenCalledWith("save_tx", expect.objectContaining({ p_tx: expect.objectContaining({ category_id: null }) }));
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ amount: -5000 }));
  expect(del).not.toHaveBeenCalled();
});

test("правка разделённого расхода не возвращает прощённый долг", async () => {
  const edit = { id: "t2", type: "expense", amount: 1000, currency: "KZT", category_id: "rest", account_id: "kaspi", date: "2026-12-01", note: "" };
  const debtEvents = [
    { id: "s1", transaction_id: "t2", type: "paid_for_them", person_id: "p1", amount: 500, currency: "KZT", date: "2026-12-01" },
    { id: "f1", transaction_id: "t2", type: "forgive", person_id: "p1", amount: -500, currency: "KZT", date: "2026-12-02" },
  ];
  render(<TxPage {...props} edit={edit} debtEvents={debtEvents}/>);
  await act(() => Promise.resolve());
  fireEvent.click(screen.getByText("Сохранить"));
  await act(() => Promise.resolve());
  expect(del).not.toHaveBeenCalled();
  expect(supaUpsert).toHaveBeenCalledWith("debt_events", [expect.objectContaining({ id: "s1", amount: 500 })]);
});

import { debtMoveEventOf, splitDebtChanges } from "../debtLedger";

const ids = () => { let n = 0; return () => `new${++n}`; };
const ctx = { txId: "t1", currency: "KZT", date: "2026-12-20", note: "Ужин", accountId: "kaspi" };
const share = (id, person, amount) => ({ id, person_id: person, type: "paid_for_them", amount, currency: "KZT", date: "2026-12-01", transaction_id: "t1" });
const forgive = (id, person, amount, date = "2026-12-05") => ({ id, person_id: person, type: "forgive", amount, currency: "KZT", date, note: "", transaction_id: "t1", account_id: null });

describe("debtMoveEventOf", () => {
  test("находит «взял/дал в долг» и возврат, но не сплит и не прощение", () => {
    const events = [share("s", "p1", 100), forgive("f", "p1", -100), { id: "b", type: "they_paid", transaction_id: "t2", amount: -500 }];
    expect(debtMoveEventOf(events, "t1")).toBeNull();
    expect(debtMoveEventOf(events, "t2").id).toBe("b");
    expect(debtMoveEventOf(events, null)).toBeNull();
  });
});

describe("splitDebtChanges", () => {
  test("правка без смены долей — доли обновляются тем же id, прощение не трогается", () => {
    const events = [share("s1", "p1", 300), forgive("f1", "p1", -300)];
    const r = splitDebtChanges({ ...ctx, events, others: [{ id: "p1", amount: 300 }], newId: ids() });
    expect(r.deleteIds).toEqual([]);
    expect(r.upserts).toEqual([{ id: "s1", person_id: "p1", type: "paid_for_them", amount: 300, currency: "KZT", date: ctx.date, note: ctx.note, transaction_id: "t1", account_id: "kaspi" }]);
  });

  test("доля уменьшилась — прощение срезается до новой доли, лишние поздние удаляются", () => {
    const events = [share("s1", "p1", 300), forgive("f1", "p1", -200, "2026-12-02"), forgive("f2", "p1", -100, "2026-12-03")];
    const r = splitDebtChanges({ ...ctx, events, others: [{ id: "p1", amount: 150 }], newId: ids() });
    expect(r.deleteIds).toEqual(["f2"]);
    expect(r.upserts.find(e => e.id === "f1").amount).toBe(-150);
  });

  test("человек убран из сплита — его доля и прощение удаляются, новый человек — новая доля", () => {
    const events = [share("s1", "p1", 300), forgive("f1", "p1", -300)];
    const r = splitDebtChanges({ ...ctx, events, others: [{ id: "p2", amount: 300 }], newId: ids() });
    expect(r.deleteIds.sort()).toEqual(["f1", "s1"]);
    expect(r.upserts).toEqual([expect.objectContaining({ id: "new1", person_id: "p2", amount: 300 })]);
  });

  test("сплит снят — удаляется всё по этой транзакции, чужие транзакции не трогаются", () => {
    const events = [share("s1", "p1", 300), forgive("f1", "p1", -100), { ...share("x", "p1", 50), transaction_id: "t9" }];
    const r = splitDebtChanges({ ...ctx, events, others: [], newId: ids() });
    expect(r.deleteIds.sort()).toEqual(["f1", "s1"]);
    expect(r.upserts).toEqual([]);
  });
});

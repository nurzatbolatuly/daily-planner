import { useState, useRef, useMemo } from "react";
import { C } from "../../../constants/theme";
import { BASE_CUR } from "../../../constants/currencies";
import { getSym, fmtDateShort, fmtAmtAuto } from "../../../utils/format";
import { supaUpsert, supa } from "../../../lib/supabase";
import { newId } from "../../../utils/id";
import { useSave } from "../../../hooks/useSave";
import { PageHeader } from "../../../components/PageHeader";
import { FieldLabel } from "../../../components/FieldLabel";
import { NumInput } from "../../../components/NumInput";
import { ConfirmSheet } from "../../../components/ConfirmSheet";
import { Toggle } from "../../../components/Toggle";
import { CalendarPicker } from "../../../components/CalendarPicker";
import { CategoryPicker } from "../../../components/CategoryPicker";
import { BILL_PRIORITIES, DEFAULT_BILL_PRIORITY } from "../../../constants/money";
import { billCategoryId } from "../../../utils/monthlyPayments";
import { BillItemsEditor } from "../components/BillItemsEditor";
import { PayPlaceField } from "../components/PayPlaceField";
import { cleanBillItems, billItemsTotal, cleanPayPlace, payPlaceSuggestions } from "../../../utils/billItems";

const sym = getSym(BASE_CUR);

// Строки ввода состава (сумма — строка для NumInput) из сохранённого recurring.items.
const toItemRows = (items = []) => items.map(i => ({ id: i.id || newId(), name: i.name || "", amount: i.amount != null ? String(i.amount) : "" }));

export function BillFormPage({ onBack, edit, recurring = [], loans = [], expCats = [], systemCats = {} }) {
  const [name, setName] = useState(edit?.name || "");
  const [day, setDay] = useState(edit?.day || 14);
  const [amt, setAmt] = useState(edit?.amount ? String(edit.amount) : "");
  const [active, setActive] = useState(edit?.active !== false);
  // Категория транзакции при оплате (recurring.cat_id) и приоритет (v43). Новый/без категории —
  // «Платежи», как и платилось раньше.
  const [catId, setCatId] = useState(() => billCategoryId(edit || {}, expCats, systemCats) || "");
  const [priority, setPriority] = useState(edit?.priority || DEFAULT_BILL_PRIORITY);
  // Состав и «где платить» (v42). Если суммы есть у всех позиций — итог считается из них.
  const [items, setItems] = useState(() => toItemRows(edit?.items));
  const [payPlace, setPayPlace] = useState(edit?.pay_place || "");
  const itemsTotal = billItemsTotal(items);
  const placeSuggestions = useMemo(
    () => payPlaceSuggestions([recurring.filter(r => r.id !== edit?.id), loans]),
    [recurring, loans, edit?.id]
  );
  // Необязательная дата первого платежа (v19) — как у кредитов (loans.start_date). Пустая —
  // платёж ведёт себя как раньше, "стартовавшим" считается всегда.
  const [startDate, setStartDate] = useState(edit?.start_date || "");
  const [showStartCal, setShowStartCal] = useState(false);
  const [errors, setErrors] = useState({});
  const [confirmDelete, setConfirmDelete] = useState(false);

  const saveRef = useRef(null);
  const { save: execSave, saving, saveError } = useSave(() => saveRef.current(), { errorMsg: "Не удалось сохранить" });
  saveRef.current = async () => {
    // Счёт выбирается в момент оплаты (MonthlyPaymentsListPage) — acc_id сохраняем как был.
    const rec = {
      id: edit?.id || newId(),
      name: name.trim(),
      day: parseInt(day),
      amount: itemsTotal ?? parseFloat(amt),
      items: cleanBillItems(items),
      pay_place: cleanPayPlace(payPlace),
      cat_id: catId || null,
      priority,
      acc_id: edit?.acc_id ?? null,
      active,
      start_date: startDate || null,
      last_fired: edit?.last_fired || "",
    };
    await supaUpsert("recurring", rec);
    onBack(true);
  };

  // Пока итог считается из позиций — держим его и в amt: если потом у позиции сотрут сумму,
  // ручное поле продолжит с последнего итога, а не со старого значения.
  const changeItems = (next) => {
    setItems(next);
    const t = billItemsTotal(next);
    if (t != null) setAmt(String(t));
    setErrors(p => ({...p, amt:""}));
  };

  const save = () => {
    const errs = {};
    if (!name.trim()) errs.name = "Введите название";
    if (itemsTotal == null && !parseFloat(amt)) errs.amt = "Введите сумму";
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    execSave();
  };

  const del = async () => {
    setConfirmDelete(false);
    try {
      await supa.delete("recurring", `id=eq.${edit.id}`);
      onBack(true);
    } catch(err) { console.error(err); }
  };

  return (
    <div style={{ minHeight:"calc(100dvh - var(--app-header-h))", background:C.monBg, color:"#fff", display:"flex", flexDirection:"column" }}>
      <PageHeader title={edit ? "Редактировать платёж" : "Добавить платёж"} onBack={() => onBack(false)}/>
      <div style={{ flex:1, overflowY:"auto", padding:"16px 16px 100px" }}>
        <FieldLabel error={errors.name}>Название</FieldLabel>
        <input
          value={name}
          onChange={e => { setName(e.target.value); setErrors(p => ({...p, name:""})); }}
          placeholder="Например, Netflix"
          style={{ width:"100%", background:"none", border:"none", borderBottom:`1px solid ${errors.name?"rgba(244,67,54,0.5)":C.border}`, outline:"none", color:"#fff", fontSize:16, padding:"4px 0", marginBottom:errors.name?4:16, boxSizing:"border-box" }}
        />
        {errors.name && <p style={{ color:C.red, fontSize:12, marginBottom:12 }}>{errors.name}</p>}

        <div style={{ display:"flex", gap:16, marginBottom:24 }}>
          <div style={{ flex:1 }}>
            <FieldLabel>День месяца</FieldLabel>
            <input
              type="number"
              min="1"
              max="31"
              value={day}
              onChange={e => setDay(e.target.value)}
              style={{ width:"100%", background:"none", border:"none", borderBottom:`1px solid ${C.border}`, outline:"none", color:"#fff", fontSize:22, fontWeight:600, padding:"4px 0", boxSizing:"border-box" }}
            />
          </div>
          <div style={{ flex:2 }}>
            <FieldLabel error={errors.amt}>Сумма ({sym})</FieldLabel>
            {itemsTotal != null ? (
              <p aria-label="Сумма из состава" style={{ margin:0, borderBottom:`1px solid ${C.border}`, color:"#fff", fontSize:22, fontWeight:600, padding:"4px 0" }}>
                {fmtAmtAuto(itemsTotal)}
              </p>
            ) : (
              <NumInput
                value={amt}
                onChange={v => { setAmt(v); setErrors(p => ({...p, amt:""})); }}
                placeholder="0"
                style={{ width:"100%", background:"none", border:"none", borderBottom:`1px solid ${errors.amt?"rgba(244,67,54,0.5)":C.border}`, outline:"none", color:"#fff", fontSize:22, fontWeight:600, padding:"4px 0", boxSizing:"border-box" }}
              />
            )}
          </div>
        </div>

        <FieldLabel>Важность</FieldLabel>
        <div role="radiogroup" style={{ display:"flex", gap:8, marginBottom:24 }}>
          {BILL_PRIORITIES.map(p => {
            const sel = priority === p.key;
            return (
              <button key={p.key} role="radio" aria-checked={sel} onClick={() => setPriority(p.key)}
                style={{ flex:1, padding:"10px 8px", borderRadius:20, background: sel ? C.greenDim : C.segmentBg, border:`1px solid ${sel ? C.green : C.border}`, color: sel ? C.green : C.mid, fontSize:13, fontWeight:600, cursor:"pointer" }}>
                {p.label}
              </button>
            );
          })}
        </div>

        {expCats.length > 0 && (
          <div style={{ marginBottom:24 }}>
            <FieldLabel>Категория</FieldLabel>
            <CategoryPicker cats={expCats} value={catId} onChange={setCatId}/>
          </div>
        )}

        <BillItemsEditor items={items} onChange={changeItems} sym={sym}/>
        <PayPlaceField value={payPlace} onChange={setPayPlace} suggestions={placeSuggestions}/>

        <div style={{ marginBottom:24 }}>
          <FieldLabel>Дата первого платежа (необязательно)</FieldLabel>
          <button onClick={() => setShowStartCal(true)}
            style={{ width:"100%", background:"none", border:"none", borderBottom:`1px solid ${C.border}`, outline:"none", color: startDate ? "#fff" : C.dim, fontSize:22, fontWeight:600, padding:"4px 0", textAlign:"left", cursor:"pointer" }}>
            {startDate ? fmtDateShort(startDate) : "Не указана"}
          </button>
          {startDate && (
            <button onClick={() => setStartDate("")}
              style={{ marginTop:6, background:"none", border:"none", color:C.dim, fontSize:12, textDecoration:"underline", cursor:"pointer", padding:0 }}>
              Очистить
            </button>
          )}
        </div>

        <div style={{ padding:"14px 16px", borderRadius:12, background:C.monCard, marginBottom:24 }}>
          <Toggle value={active} onChange={setActive} label="Активен"/>
        </div>

        {saveError && <p style={{ color:C.errorLight, fontSize:13, textAlign:"center", marginBottom:8 }}>{saveError}</p>}
        <button onClick={save} disabled={saving} style={{ width:"100%", padding:"15px", borderRadius:30, background:saving?C.savingDisabled:C.green, border:"none", color:"#fff", fontSize:15, fontWeight:600, cursor:"pointer" }}>
          {saving ? "Сохранение..." : "Сохранить"}
        </button>
        {edit && (
          <button
            onClick={() => setConfirmDelete(true)}
            style={{ width:"100%", marginTop:10, padding:"14px", borderRadius:30, background:"rgba(244,67,54,0.1)", border:"1px solid rgba(244,67,54,0.3)", color:C.red, fontSize:15, fontWeight:600, cursor:"pointer" }}
          >
            Удалить
          </button>
        )}
        <ConfirmSheet
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          onConfirm={del}
          title="Удалить платёж?"
          message="Регулярный платёж будет удалён. Уже созданные транзакции останутся."
        />
      </div>

      {showStartCal && (
        <CalendarPicker mode="single" value={startDate || undefined}
          onChange={v => { setStartDate(v); setShowStartCal(false); }}
          onClose={() => setShowStartCal(false)}/>
      )}
    </div>
  );
}

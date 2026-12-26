import { useState, useRef, useMemo } from "react";
import { useSave } from "../../../hooks/useSave";
import { C } from "../../../constants/theme";
import { BASE_CUR } from "../../../constants/currencies";
import { todayStr, addDays } from "../../../utils/date";
import { round2, getPrecision } from "../../../utils/format";
import { computeSplit } from "../../../utils/splitCalc";
import { newId } from "../../../utils/id";
import { supaRpc, supaUpsert, supabase } from "../../../lib/supabase";
import { BALANCE_ADJUSTMENT_NOTE, SYSTEM_CATEGORIES, DEBT_EVENT_TYPES } from "../../../constants/money";
import { debtMoveEventOf, splitDebtChanges } from "../../../utils/debtLedger";
import { amountMismatch } from "../../../utils/receipts/receiptView";
import { Ico } from "../../../components/Ico";
import { FieldLabel } from "../../../components/FieldLabel";
import { NumInput } from "../../../components/NumInput";
import { CategoryPicker } from "../../../components/CategoryPicker";
import { CurrencyPage } from "../../../components/CurrencyPage";
import { CalendarPicker } from "../../../components/CalendarPicker";
import { AccSelect } from "../../../components/AccSelect";
import { ConfirmSheet } from "../../../components/ConfirmSheet";
import { SplitToggle } from "../components/SplitToggle";
import { MakeSharedButton } from "../components/MakeSharedButton";
import { ReceiptField } from "../components/ReceiptField";
import { useTransactionReceipt } from "../hooks/useTransactionReceipt";
import { receiptLog } from "../../../utils/receipts/log";
import { txDelta } from "../../../utils/txSave";
import { inboxErrorText } from "../../../utils/walletInbox";
import { pendingIncomeItems, withItemDone } from "../../../utils/planIncome";
import { PlanItemPicker } from "../components/PlanItemPicker";

// Системные категории — чек к ним не прикрепляется (курсовая разница — не покупка).
const NO_RECEIPT_KEYS = new Set([SYSTEM_CATEGORIES.fxLoss.system_key, SYSTEM_CATEGORIES.fxGain.system_key]);

const debtTypeLabel = type => DEBT_EVENT_TYPES.find(t => t.key === type)?.label || "";

// Что вернётся при удалении — БД откатывает всё сама (v44, триггер transactions_undo_links).
function deleteMessage({ debtMove, hasSplit, personName }) {
  if (debtMove) return `Баланс счёта пересчитается, долг${personName ? ` (${personName})` : ""} вернётся к прежней сумме.`;
  if (hasSplit) return "Баланс счёта пересчитается, доли людей в этом расходе снимутся.";
  return "Баланс счёта пересчитается. Если транзакция оплачивала платёж, кредит или план — он снова станет неоплаченным.";
}

export function TxPage({ accounts, expCats, incCats, monthPlans = [], onBack, edit, prefill, debtPeople = [], setDebtPeople, debtEvents = [], sharedGroups = [], onMakeShared, onOpenTransaction }) {
  // id — один на форму: если транзакция сохранилась, а чек нет, повтор пишет чек к ней же (§6).
  const [txId] = useState(() => edit?.id || newId());
  const [type, setType] = useState(edit?.type || prefill?.type || "expense");
  const [amt, setAmt] = useState(edit?.amount ? String(edit.amount) : prefill?.amount ? String(prefill.amount) : "");
  const [cur, setCur] = useState(edit?.currency || prefill?.currency || BASE_CUR);
  const [cat, setCat] = useState(edit?.category_id || prefill?.category_id || "");
  const [accId, setAccId] = useState(edit?.account_id || prefill?.account_id || "");
  const [date, setDate] = useState(edit?.date || prefill?.date || todayStr());
  const [note, setNote] = useState(edit?.note || prefill?.note || "");
  const [showCur, setShowCur] = useState(false);
  const [showCal, setShowCal] = useState(false);
  const [errors, setErrors] = useState({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  // При редактировании уже сплитованного расхода подтягиваем состав из debt_events этой
  // транзакции. Метод деления (проценты/доли) там не хранится — только итоговые суммы,
  // поэтому восстанавливаем сплит в режиме "Суммами" с текущими значениями (см. splitCalc.js).
  const existingSplitEvents = useMemo(
    () => edit ? debtEvents.filter(e => e.transaction_id === edit.id && e.type === "paid_for_them") : [],
    [edit, debtEvents]
  );
  const existingSplit = useMemo(() => existingSplitEvents.map(e => e.person_id), [existingSplitEvents]);
  // Транзакция — движение долга («взял/дал в долг», возврат): не доход/расход, без категории.
  // Раньше форма требовала категорию — и долг после правки попадал в статистику как доход/расход.
  const debtMove = useMemo(() => debtMoveEventOf(debtEvents, edit?.id), [debtEvents, edit]);
  const debtPersonName = debtMove ? debtPeople.find(p => p.id === debtMove.person_id)?.name || "" : "";
  const [splitOn, setSplitOn] = useState(existingSplit.length > 0);
  const [splitPeople, setSplitPeople] = useState(existingSplit);
  const [splitMethod, setSplitMethod] = useState(existingSplit.length > 0 ? "exact" : "equal");
  const [splitValues, setSplitValues] = useState(() => Object.fromEntries(existingSplitEvents.map(e => [e.person_id, String(e.amount)])));
  const [meIncluded, setMeIncluded] = useState(true);

  // Чек (docs/receipts.md §3): сумма и дата подставляются из чека, только пока пользователь их не
  // трогал — у правки и предзаполненной формы они уже заданы.
  const receipt = useTransactionReceipt(edit?.id || null);
  const touched = useRef({ amount: !!edit || !!prefill?.amount, date: !!edit || !!prefill?.date });
  const [receiptRetry, setReceiptRetry] = useState(null);   // транзакция сохранена, чек — нет: текст ошибки
  const receiptAllowed = type === "expense" && !edit?.transfer_id && !debtMove && !NO_RECEIPT_KEYS.has(expCats.find(c => c.id === cat)?.system_key);
  const receiptMismatch = receiptAllowed ? amountMismatch(receipt.view, amt, cur) : null;
  const attachReceipt = (parsed, view, plan) => {
    receipt.attach(parsed, view, plan);
    if (!touched.current.amount && parsed.currency === cur) setAmt(String(parsed.total));
    if (!touched.current.date) setDate(parsed.date);
    setErrors(p => ({ ...p, amt:"" }));
  };
  const setDateTouched = v => { touched.current.date = true; setDate(v); };

  // Refs hold latest closures so useSave can be called unconditionally at top level
  const saveRef = useRef(null);
  const deleteRef = useRef(null);
  const { save: execSave, saving, saveError } = useSave(() => saveRef.current(), { errorMsg: e => inboxErrorText(e, "Не удалось сохранить транзакцию") });
  const { save: del } = useSave(() => deleteRef.current?.(), { errorMsg: "Не удалось удалить транзакцию" });

  const cats = type === "expense" ? expCats : incCats;

  // Новый доход может закрыть статью плана месяца (utils/planIncome.js) — только явным выбором.
  // Выбор держится, пока статья есть среди вариантов: смена категории/даты/типа его снимает.
  const [planItemId, setPlanItemId] = useState(null);
  const planOptions = useMemo(
    () => (!edit && type === "income" ? pendingIncomeItems(monthPlans, { month: date.slice(0, 7), categoryId: cat }) : []),
    [edit, type, monthPlans, date, cat]
  );
  const planLink = planOptions.find(o => o.item.id === planItemId) || null;
  const pickPlanItem = item => {
    setPlanItemId(item?.id ?? null);
    const plan = item && planOptions.find(o => o.item.id === item.id).plan;
    if (item && !amt && (plan.plan_currency || BASE_CUR) === cur) { setAmt(String(item.amount)); setErrors(p => ({ ...p, amt:"" })); }
  };

  // Один расчёт сплита и для проверки перед сохранением, и для записи долей в debt_events.
  const buildSplit = () => computeSplit(
    parseFloat(amt) || 0,
    splitPeople.map(id => ({ id, value: parseFloat(splitValues[id]) || 0 })),
    splitMethod,
    { meIncluded, meValue: splitValues.__me__, precision: getPrecision(cur) },
  );

  const dateShorts = useMemo(() => {
    const today = todayStr();
    return [
      {key:today, label:`${new Date().getMonth()+1}/${new Date().getDate()}`, sub:"сегодня"},
      {key:addDays(today,-1), label:`${new Date(addDays(today,-1)).getMonth()+1}/${new Date(addDays(today,-1)).getDate()}`, sub:"вчера"},
      {key:addDays(today,-2), label:`${new Date(addDays(today,-2)).getMonth()+1}/${new Date(addDays(today,-2)).getDate()}`, sub:"2 дня назад"},
      {key:addDays(today,-3), label:`${new Date(addDays(today,-3)).getMonth()+1}/${new Date(addDays(today,-3)).getDate()}`, sub:"3 дня назад"},
    ];
  }, []);

  // Always update refs with latest state closures
  saveRef.current = async () => {
    const acc = accounts.find(a => a.id === accId);
    const delta = txDelta(type, amt);
    // Покупка из «Входящих» Apple Pay (prefill.wallet_inbox_id): БД закроет её вместе с записью.
    const inbox = !edit && prefill?.wallet_inbox_id ? { wallet_inbox_id: prefill.wallet_inbox_id } : {};
    const tx = { id: txId, type, amount: parseFloat(amt), currency: cur, category_id: debtMove ? null : cat, account_id: accId, date, note, ...inbox };
    // Откат старой суммы должен лечь на тот счёт, с которого она реально была списана/
    // зачислена (edit.account_id), а не на выбранный сейчас — иначе при смене счёта
    // возврат и новое списание взаимно гасятся на новом счёте, а старый не трогается.
    const oldDelta = edit ? -txDelta(edit.type, edit.amount) : 0;
    const writeTx = () => {
      if (edit && edit.account_id !== accId) {
        const oldAcc = accounts.find(a => a.id === edit.account_id);
        return supaRpc("save_tx_change_account", {
          p_tx: tx,
          p_account_id: accId,
          p_new_balance: round2(acc.balance + delta),
          p_old_account_id: oldAcc ? oldAcc.id : null,
          p_old_balance: oldAcc ? round2(oldAcc.balance + oldDelta) : null,
        });
      }
      return supaRpc("save_tx", { p_tx: tx, p_account_id: accId, p_new_balance: round2(acc.balance + oldDelta + delta) });
    };
    // Статья плана отмечается ДО записи: упала отметка — не записано ничего, повтор безопасен;
    // упала запись — отметку снимаем, чтобы ожидаемый доход не пропал без самого дохода.
    if (planLink) await supaUpsert("month_plans", withItemDone(planLink.plan, planLink.item.id, true, tx.id));
    try {
      await writeTx();
    } catch (e) {
      if (planLink) await supaUpsert("month_plans", planLink.plan).catch(err => console.error("Revert plan item:", err));
      throw e;
    }

    // Долги транзакции. Движение долга — одна запись: обновляется, знак (направление) сохраняется.
    // Сплит — доли обновляются по людям, прощённое остаётся прощённым (splitDebtChanges).
    if (debtMove) {
      const sign = debtMove.amount < 0 ? -1 : 1;
      await supabase.from("debt_events").update({ amount: round2(sign * Math.abs(parseFloat(amt))), currency: cur, date, note, account_id: accId }).eq("id", debtMove.id);
    } else {
      const others = type === "expense" && splitOn && splitPeople.length > 0 ? buildSplit().others : [];
      const { upserts, deleteIds } = splitDebtChanges({ events: debtEvents, txId: tx.id, others, currency: cur, date, note, accountId: accId, newId });
      if (deleteIds.length) await supabase.from("debt_events").delete().in("id", deleteIds);
      if (upserts.length) await supaUpsert("debt_events", upserts);
    }

    if (!(await persistReceipt())) return;
    onBack(true);
  };

  // Чек пишется после транзакции (§6). Ошибка не откатывает транзакцию: форма показывает
  // «Повторить» (только чек) и «Готово без чека». → true, если можно уходить с экрана.
  const persistReceipt = async () => {
    const needs = receipt.needsPersist(receiptAllowed);
    receiptLog("7. транзакция сохранена, чек", { txId, receiptAllowed, needsPersist: needs });
    if (!needs) return true;
    try {
      await receipt.persist(txId, { allowed: receiptAllowed });
      receiptLog("9. чек сохранён");
      setReceiptRetry(null);
      return true;
    } catch (e) {
      receiptLog("✗ чек не сохранён", { code: e?.code ?? null, message: e?.message, details: e?.details, hint: e?.hint });
      console.error("Save receipt:", e);
      setReceiptRetry(e?.message || "Не удалось сохранить чек");
      return false;
    }
  };
  const retryRef = useRef(null);
  retryRef.current = async () => { if (await persistReceipt()) onBack(true); };
  const { save: retryReceipt, saving: retrying } = useSave(() => retryRef.current(), { errorMsg: "Не удалось сохранить чек" });

  deleteRef.current = async () => {
    const acc = accounts.find(a => a.id === edit.account_id);
    const delta = edit.type === "income" ? -edit.amount : edit.amount;
    await supaRpc("delete_tx", {
      p_id: edit.id,
      p_account_id: acc ? acc.id : null,
      p_new_balance: acc ? round2(acc.balance + delta) : null,
    });
    onBack(true);
  };

  const save = () => {
    const e = {};
    if (!amt || parseFloat(amt) <= 0) e.amt = "Введите сумму";
    if (!cat && !debtMove) e.cat = "Выберите категорию";
    if (!accId) e.acc = "Выберите счёт";
    if (type === "expense" && splitOn && splitPeople.length > 0) {
      if (!buildSplit().valid) e.split = "Проверьте разделение суммы — доли не сходятся с итогом";
    }
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    execSave();
  };

  if (edit?.note === BALANCE_ADJUSTMENT_NOTE) {
    return (
      <div style={{ minHeight:"calc(100dvh - var(--app-header-h))", background:C.monBg, color:"#fff", display:"flex", flexDirection:"column" }}>
        <div style={{ background:C.monHeader, padding:"14px 16px", display:"flex", alignItems:"center", gap:12 }}>
          <button onClick={() => onBack(false)} style={{ background:"none", border:"none", cursor:"pointer", color:"#fff", display:"flex" }}><Ico n="back" s={22}/></button>
          <span style={{ flex:1, fontSize:17, fontWeight:600, color:"#fff", textAlign:"center", marginRight:34 }}>Корректировка баланса</span>
        </div>
        <div style={{ flex:1, padding:"24px 16px" }}>
          <div style={{ background:C.monCard, borderRadius:16, padding:"20px 18px", marginBottom:16 }}>
            <p style={{ margin:"0 0 16px", fontSize:13, color:C.dim }}>Запись создана автоматически при ручном изменении баланса счёта.</p>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
              <span style={{ fontSize:14, color:C.dim }}>Изменение</span>
              <span style={{ fontSize:20, fontWeight:700, color: edit.type === "income" ? C.green : C.errorLight }}>
                {edit.type === "income" ? "+" : "−"}{edit.amount.toLocaleString("ru-RU")} {edit.currency}
              </span>
            </div>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
              <span style={{ fontSize:14, color:C.dim }}>Дата</span>
              <span style={{ fontSize:14, color:"#fff" }}>{edit.date}</span>
            </div>
            <div style={{ height:1, background:"rgba(255,255,255,0.06)", margin:"12px 0" }}/>
            <p style={{ margin:0, fontSize:12, color:C.dim, textAlign:"center" }}>Нельзя редактировать или удалить</p>
          </div>
        </div>
      </div>
    );
  }

  if (showCur) return <CurrencyPage value={cur} onSelect={v => { setCur(v); setShowCur(false); }} onBack={() => setShowCur(false)}/>;

  return (
    <div style={{ minHeight:"calc(100dvh - var(--app-header-h))", background:C.monBg, color:"#fff", display:"flex", flexDirection:"column" }}>
      <div style={{ background:C.monHeader }}>
        <div style={{ display:"flex", alignItems:"center", padding:"14px 16px 0" }}>
          <button onClick={() => onBack(false)} style={{ background:"none", border:"none", cursor:"pointer", color:"#fff", marginRight:12, display:"flex" }}><Ico n="back" s={22}/></button>
          <span style={{ flex:1, fontSize:17, fontWeight:600, color:"#fff", textAlign:"center", marginRight:34 }}>{edit?"Редактировать":"Новая транзакция"}</span>
        </div>
        <div style={{ display:"flex", marginTop:12 }}>
          {[["expense","РАСХОДЫ"],["income","ДОХОДЫ"]].map(([v,l]) => (
            <button key={v} disabled={!!debtMove && v !== type} onClick={() => { setType(v); setCat(""); }} style={{ flex:1, padding:"12px 0", background:"none", border:"none", cursor:"pointer", fontSize:13, fontWeight:700, color:type===v?"#fff":C.dim, borderBottom:type===v?"2px solid #fff":"2px solid transparent" }}>{l}</button>
          ))}
        </div>
      </div>
      <div style={{ flex:1, overflowY:"auto", padding:"0 16px 80px" }}>
        <div style={{ textAlign:"center", padding:"24px 24px 16px" }}>
          <div style={{ display:"flex", alignItems:"baseline", justifyContent:"center", gap:16 }}>
            <NumInput value={amt} onChange={v => { touched.current.amount = true; setAmt(v); setErrors(p => ({...p, amt:""})); }} placeholder="0" style={{ background:"none", border:"none", outline:"none", color:errors.amt?C.red:"#fff", fontSize:38, fontWeight:700, textAlign:"center", width:"min(180px, 50%)" }}/>
            <button onClick={() => setShowCur(true)} style={{ background:"none", border:"none", color:C.green, fontSize:22, fontWeight:700, cursor:"pointer" }}>{cur}</button>
          </div>
          <div style={{ height:1, background:errors.amt?"rgba(244,67,54,0.5)":"rgba(255,255,255,0.15)", margin:"8px 40px 0" }}/>
          {errors.amt && <p style={{ color:C.red, fontSize:12, marginTop:4 }}>{errors.amt}</p>}
        </div>
        <div style={{ marginBottom:4 }}>
          <AccSelect accounts={accounts} value={accId} onChange={v => { setAccId(v); const a=accounts.find(ac=>ac.id===v); if(a) setCur(a.currency); }} error={errors.acc} label="Счёт"/>
        </div>
        {debtMove ? (
          <div style={{ marginBottom:16 }}>
            <FieldLabel>Долг</FieldLabel>
            <div style={{ display:"flex", justifyContent:"space-between", gap:12, padding:"12px 14px", borderRadius:12, background:C.fieldBg }}>
              <span style={{ fontSize:15, color:C.main, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>{debtPersonName}</span>
              <span style={{ fontSize:13, color:C.dim, flexShrink:0 }}>{debtTypeLabel(debtMove.type)}</span>
            </div>
          </div>
        ) : (
          <div style={{ marginBottom:16 }}>
            <FieldLabel error={errors.cat}>Категории</FieldLabel>
            <CategoryPicker cats={cats} value={cat} onChange={id => { setCat(id); setErrors(p => ({...p, cat:""})); }}/>
          </div>
        )}
        <PlanItemPicker options={planOptions} value={planLink?.item.id || null} onChange={pickPlanItem}/>
        {(receiptAllowed || receipt.view) && (
          <ReceiptField
            view={receipt.view} loading={receipt.loading} loadError={receipt.loadError}
            readOnly={!receiptAllowed} transactionId={edit?.id || null}
            onAttach={attachReceipt} onRemove={receipt.remove}
            mismatch={receiptMismatch} onOpenTransaction={onOpenTransaction}
            notice={!receiptAllowed && receipt.view ? "Чек прикрепляется только к покупке — при сохранении он будет откреплён" : null}
          />
        )}
        {/* «Оплатил за других» для новых расходов убран: делить с друзьями — «Сделать общим» /
            «Общие расходы». Остаётся только у уже разделённой транзакции — чтобы долю можно было
            увидеть, поправить или снять. */}
        {type === "expense" && existingSplit.length > 0 && (
          <SplitToggle
            enabled={splitOn} onToggle={setSplitOn}
            people={debtPeople} setPeople={setDebtPeople}
            selectedIds={splitPeople} onChangeSelected={setSplitPeople}
            method={splitMethod} onMethodChange={setSplitMethod}
            values={splitValues} onChangeValues={setSplitValues}
            meIncluded={meIncluded} onToggleMeIncluded={setMeIncluded}
            amount={amt} currency={cur}
            error={errors.split}
          />
        )}
        <div style={{ marginBottom:16 }}>
          <FieldLabel>Дата</FieldLabel>
          <div style={{ display:"flex", alignItems:"center", gap:8, overflowX:"auto", paddingBottom:4 }}>
            {dateShorts.map(ds => (
              <button key={ds.key} onClick={() => setDateTouched(ds.key)} style={{ flexShrink:0, padding:"10px 12px", borderRadius:10, cursor:"pointer", background:date===ds.key?C.green:"transparent", border:"none", textAlign:"center", minWidth:60 }}>
                <p style={{ margin:0, fontSize:14, fontWeight:700, color:date===ds.key?"#fff":C.mid }}>{ds.label}</p>
                <p style={{ margin:0, fontSize:11, color:date===ds.key?"rgba(255,255,255,0.8)":C.dim }}>{ds.sub}</p>
              </button>
            ))}
            <button onClick={() => setShowCal(true)} style={{ flexShrink:0, background:"none", border:"none", cursor:"pointer", padding:"0 8px", display:"flex" }}><Ico n="clock" s={22} c={C.dim}/></button>
          </div>
        </div>
        <div style={{ marginBottom:24 }}>
          <FieldLabel>Комментарий</FieldLabel>
          <input value={note} onChange={e => setNote(e.target.value)} placeholder="Комментарий" style={{ width:"100%", background:"none", border:"none", borderBottom:`1px solid ${C.border}`, outline:"none", color:"#fff", fontSize:15, padding:"4px 0", boxSizing:"border-box" }}/>
        </div>
        {saveError && <p style={{ color:C.errorLight, fontSize:13, textAlign:"center", marginBottom:8 }}>{saveError}</p>}
        {receiptRetry ? (
          <div role="alert" style={{ padding:"12px 14px", borderRadius:12, background:C.errorTint, border:`1px solid ${C.errorBorder}`, marginBottom:8 }}>
            <p style={{ margin:"0 0 10px", fontSize:13, color:C.main, lineHeight:1.4 }}>Транзакция сохранена, но чек не прикреплён: {receiptRetry}</p>
            <div style={{ display:"flex", gap:8 }}>
              <button onClick={retryReceipt} disabled={retrying} style={{ flex:1, padding:12, borderRadius:30, border:"none", background:C.green, color:"#fff", fontSize:14, fontWeight:600, cursor:"pointer", opacity:retrying ? 0.6 : 1 }}>{retrying ? "Сохранение..." : "Повторить"}</button>
              <button onClick={() => onBack(true)} style={{ flex:1, padding:12, borderRadius:30, border:"none", background:C.fieldBg, color:C.mid, fontSize:14, fontWeight:600, cursor:"pointer" }}>Готово без чека</button>
            </div>
          </div>
        ) : (
        <button onClick={save} disabled={saving} style={{ width:"100%", padding:"15px", borderRadius:30, background:saving?"rgba(200,150,30,0.4)":C.yellow, border:"none", color:"#fff", fontSize:15, fontWeight:600, cursor:"pointer" }}>{saving?"Сохранение...":"Сохранить"}</button>
        )}
        {edit && edit.type === "expense" && onMakeShared && (
          <MakeSharedButton tx={edit} debtEvents={debtEvents} groups={sharedGroups} onPick={onMakeShared}/>
        )}
        {edit && <button onClick={() => setConfirmDelete(true)} style={{ width:"100%", marginTop:10, padding:"14px", borderRadius:30, background:"rgba(244,67,54,0.1)", border:"1px solid rgba(244,67,54,0.3)", color:C.red, fontSize:15, fontWeight:600, cursor:"pointer" }}>Удалить транзакцию</button>}
        <ConfirmSheet
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          onConfirm={del}
          title="Удалить транзакцию?"
          message={deleteMessage({ debtMove, hasSplit: existingSplit.length > 0, personName: debtPersonName })}
          confirmLabel="Удалить"
        />
      </div>
      {showCal && <CalendarPicker mode="single" value={date} onChange={v => { setDateTouched(v); setShowCal(false); }} onClose={() => setShowCal(false)}/>}
    </div>
  );
}

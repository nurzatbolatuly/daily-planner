import { fmtM, fmtDateShort } from "../../../utils/format";
import { FieldLabel } from "../../../components/FieldLabel";
import { chip, chipRow, hintText } from "./sharedUi";

// «Это из плана?» при записи дохода: какую статью плана месяца закрывает этот доход
// (utils/planIncome.js). По умолчанию — незапланированный: ожидаемый доход не уменьшается,
// пока пользователь сам не укажет статью. options — pendingIncomeItems(...), value — id статьи.
export function PlanItemPicker({ options, value, onChange }) {
  if (!options.length) return null;
  return (
    <div style={{ marginBottom:16 }}>
      <FieldLabel>Это из плана?</FieldLabel>
      <div style={{ ...chipRow, marginBottom:6 }} role="radiogroup" aria-label="Статья плана">
        <button type="button" role="radio" aria-checked={!value} onClick={() => onChange(null)} style={chip(!value)}>
          Нет, незапланированный
        </button>
        {options.map(({ plan, item }) => (
          <button key={item.id} type="button" role="radio" aria-checked={value === item.id} onClick={() => onChange(item)} style={chip(value === item.id)}>
            {[item.label || "Статья плана", fmtM(item.amount, plan.plan_currency || "KZT"), item.date && fmtDateShort(item.date + "T12:00:00")].filter(Boolean).join(" · ")}
          </button>
        ))}
      </div>
      <p style={hintText}>Ожидаемый доход в бюджете уменьшит только выбранная статья</p>
    </div>
  );
}

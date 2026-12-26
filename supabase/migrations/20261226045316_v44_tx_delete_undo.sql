-- ════════════════════════════════════════════════════════════════
-- v44: УДАЛЕНИЕ ТРАНЗАКЦИИ ВОЗВРАЩАЕТ ВСЁ, ЧТО ОНА ИЗМЕНИЛА (instruction.md §4.1)
--   Раньше удаление транзакции откатывало только баланс счёта (delete_tx), а связанные
--   записи оставались в состоянии «после оплаты»:
--     • ежемесячный платёж — recurring.last_fired = месяц → «оплачено» без транзакции
--       (у recurring не было ссылки на транзакцию вообще);
--     • кредит — loan_payments.transaction_id → NULL (строка «БЕЗ СЧЁТА»), остаток тела
--       и last_paid_month — как после оплаты;
--     • ожидаемый доход/расход — status остаётся received/paid;
--     • статья плана — items[].done = true;
--     • долги — debt_events удалял клиент ОТДЕЛЬНЫМ запросом после delete_tx (не атомарно).
--   Теперь откат — в триггере BEFORE DELETE на transactions: одинаково для любого пути
--   удаления (delete_tx, RPC общих расходов, комиссия перевода) и в той же транзакции БД.
--
--   recurring_payments — журнал оплат платежа (как loan_payments у кредита): какая транзакция
--     оплатила какой месяц и какой last_fired был ДО неё. Пишет fire_recurring.
--   loan_payments.prev_last_paid_month — last_paid_month ДО платежа (пишет pay_loan; у старых
--     строк NULL — тогда берётся месяц последнего другого планового платежа).
--   Отметка возвращается, только если с тех пор не было другой оплаты (last_fired всё ещё
--     равен месяцу этой оплаты) — более поздняя оплата не затирается.
--   Сигнатуры fire_recurring/pay_loan прежние — права сохраняются, фронт можно не обновлять.
--   Статья плана связывается с транзакцией полем items[].transaction_id (пишет клиент).
-- ════════════════════════════════════════════════════════════════

-- ── Журнал оплат ежемесячного платежа ────────────────────────────
CREATE TABLE public.recurring_payments (
  id              text        PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id         uuid        NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  recurring_id    text        NOT NULL REFERENCES public.recurring(id) ON DELETE CASCADE,
  transaction_id  text        NOT NULL UNIQUE REFERENCES public.transactions(id) ON DELETE CASCADE,
  month           text        NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  prev_last_fired text        NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recurring_payments_recurring_idx ON public.recurring_payments (recurring_id, month);

ALTER TABLE public.recurring_payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY owner ON public.recurring_payments FOR ALL TO authenticated
  USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
CREATE TRIGGER tenant_owner BEFORE INSERT OR UPDATE ON public.recurring_payments
  FOR EACH ROW EXECUTE FUNCTION tenant_owner();
CREATE TRIGGER tenant_refs AFTER INSERT OR UPDATE ON public.recurring_payments
  FOR EACH ROW EXECUTE FUNCTION tenant_refs('recurring_id', 'recurring', 'transaction_id', 'transactions');
REVOKE ALL ON public.recurring_payments FROM anon;

ALTER TABLE public.loan_payments ADD COLUMN prev_last_paid_month text;

-- ── fire_recurring: + строка журнала ─────────────────────────────
CREATE OR REPLACE FUNCTION public.fire_recurring(
  p_tx jsonb, p_account_id text, p_new_balance numeric, p_rec_id text, p_month text
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE prev text; inserted int;
BEGIN
  SELECT coalesce(last_fired, '') INTO prev FROM recurring WHERE id = p_rec_id FOR UPDATE;

  INSERT INTO transactions (id, type, amount, currency, category_id, account_id, date, note)
  VALUES (
    p_tx->>'id', p_tx->>'type', (p_tx->>'amount')::numeric, p_tx->>'currency',
    p_tx->>'category_id', p_tx->>'account_id', p_tx->>'date', coalesce(p_tx->>'note', '')
  )
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;

  UPDATE accounts SET balance = p_new_balance WHERE id = p_account_id;
  UPDATE recurring SET last_fired = p_month WHERE id = p_rec_id;

  -- Повтор того же вызова (транзакция уже есть) журнал не дублирует.
  IF inserted > 0 THEN
    INSERT INTO recurring_payments (recurring_id, transaction_id, month, prev_last_fired)
    VALUES (p_rec_id, p_tx->>'id', p_month, prev);
  END IF;
END; $$;

-- ── pay_loan: + prev_last_paid_month ─────────────────────────────
CREATE OR REPLACE FUNCTION public.pay_loan(
  p_tx jsonb, p_account_id text, p_new_balance numeric,
  p_loan_id text, p_month text, p_payment jsonb,
  p_new_remaining numeric, p_new_status text
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE prev text;
BEGIN
  SELECT coalesce(last_paid_month, '') INTO prev FROM loans WHERE id = p_loan_id FOR UPDATE;

  INSERT INTO transactions (id, type, amount, currency, category_id, account_id, date, note)
  VALUES (
    p_tx->>'id', p_tx->>'type', (p_tx->>'amount')::numeric, p_tx->>'currency',
    nullif(p_tx->>'category_id', ''), p_tx->>'account_id', p_tx->>'date', coalesce(p_tx->>'note', '')
  )
  ON CONFLICT (id) DO UPDATE SET
    type = excluded.type, amount = excluded.amount, currency = excluded.currency,
    category_id = excluded.category_id, account_id = excluded.account_id,
    date = excluded.date, note = excluded.note;

  UPDATE accounts SET balance = p_new_balance WHERE id = p_account_id;

  INSERT INTO loan_payments (id, loan_id, date, amount, principal_part, interest_part, is_early_repayment, note, transaction_id, prev_last_paid_month)
  VALUES (
    p_payment->>'id', p_loan_id, p_payment->>'date', (p_payment->>'amount')::numeric,
    (p_payment->>'principal_part')::numeric, (p_payment->>'interest_part')::numeric,
    coalesce((p_payment->>'is_early_repayment')::boolean, false),
    coalesce(p_payment->>'note', ''), p_tx->>'id', prev
  )
  ON CONFLICT (id) DO NOTHING;

  UPDATE loans SET remaining_principal = p_new_remaining, last_paid_month = p_month, status = p_new_status
  WHERE id = p_loan_id;
END; $$;

-- ── Откат связей при удалении транзакции ─────────────────────────
-- SECURITY INVOKER: RLS прежний — пользователь откатывает только свои строки.
CREATE OR REPLACE FUNCTION public.transactions_undo_links() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE rp recurring_payments; lp loan_payments;
BEGIN
  -- Ежемесячный платёж: снова «не оплачен», если это была последняя оплата месяца.
  FOR rp IN SELECT * FROM recurring_payments WHERE transaction_id = OLD.id LOOP
    UPDATE recurring SET last_fired = rp.prev_last_fired
    WHERE id = rp.recurring_id AND last_fired = rp.month
      AND NOT EXISTS (
        SELECT 1 FROM recurring_payments o
        WHERE o.recurring_id = rp.recurring_id AND o.month = rp.month AND o.id <> rp.id
      );
  END LOOP;  -- строка журнала уйдёт каскадом вместе с транзакцией

  -- Кредит: тело долга возвращается, платёж исчезает из истории (его не было).
  FOR lp IN SELECT * FROM loan_payments WHERE transaction_id = OLD.id LOOP
    UPDATE loans l SET
      remaining_principal = l.remaining_principal + lp.principal_part,
      status = CASE WHEN l.remaining_principal + lp.principal_part > 0.01 THEN 'active' ELSE l.status END,
      last_paid_month = CASE
        WHEN lp.is_early_repayment OR l.last_paid_month IS DISTINCT FROM left(lp.date, 7) THEN l.last_paid_month
        WHEN EXISTS (
          SELECT 1 FROM loan_payments o
          WHERE o.loan_id = lp.loan_id AND o.id <> lp.id AND NOT o.is_early_repayment
            AND left(o.date, 7) = left(lp.date, 7)
        ) THEN l.last_paid_month
        ELSE coalesce(
          lp.prev_last_paid_month,
          (SELECT max(left(o.date, 7)) FROM loan_payments o
           WHERE o.loan_id = lp.loan_id AND o.id <> lp.id AND NOT o.is_early_repayment
             AND left(o.date, 7) < left(lp.date, 7)),
          '')
      END
    WHERE l.id = lp.loan_id;
    DELETE FROM loan_payments WHERE id = lp.id;
  END LOOP;

  -- Ожидаемый доход/расход: снова ждёт.
  UPDATE planned_incomes  SET status = 'pending', transaction_id = NULL WHERE transaction_id = OLD.id;
  UPDATE planned_expenses SET status = 'pending', transaction_id = NULL WHERE transaction_id = OLD.id;

  -- Статья плана месяца, исполненная этой транзакцией: снова не выполнена.
  UPDATE month_plans m SET items = (
    SELECT jsonb_agg(
             CASE WHEN x.it->>'transaction_id' = OLD.id
                  THEN (x.it - 'transaction_id') || '{"done": false}'::jsonb
                  ELSE x.it END
             ORDER BY x.ord)
    FROM jsonb_array_elements(m.items) WITH ORDINALITY AS x(it, ord)
  )
  WHERE m.items @> jsonb_build_array(jsonb_build_object('transaction_id', OLD.id));

  -- Долги этой транзакции (сплит, прощение его долей, «взял/дал в долг», возврат).
  DELETE FROM debt_events WHERE transaction_id = OLD.id;

  RETURN OLD;
END $$;

CREATE TRIGGER transactions_undo_links BEFORE DELETE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.transactions_undo_links();

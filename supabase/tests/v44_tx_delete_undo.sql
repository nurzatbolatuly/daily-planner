-- Тесты v44: удаление транзакции возвращает платёж, кредит, ожидаемый расход, статью плана и долги.
-- Боевая БД, ВНУТРИ транзакции с откатом — данные не меняются:
--   make db-test file=supabase/tests/v44_tx_delete_undo.sql
-- Нужен пользователь хотя бы с одним счётом. Ошибка — RAISE с «FAIL …».
BEGIN;
CREATE TEMP TABLE t_ctx (k text PRIMARY KEY, v text);
GRANT ALL ON t_ctx TO authenticated;
INSERT INTO t_ctx (k, v) SELECT 'uid' AS k, a.user_id::text AS v FROM accounts AS a ORDER BY a.id LIMIT 1;
INSERT INTO t_ctx (k, v) SELECT 'acc' AS k, a.id AS v FROM accounts AS a
  WHERE a.user_id = (SELECT c.v::uuid FROM t_ctx AS c WHERE c.k = 'uid') ORDER BY a.id LIMIT 1;

SELECT set_config('request.jwt.claims', json_build_object('sub', (SELECT v FROM t_ctx WHERE k='uid'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  acc text := (SELECT v FROM t_ctx WHERE k = 'acc');
  bal numeric := (SELECT balance FROM accounts WHERE id = (SELECT v FROM t_ctx WHERE k = 'acc'));
  r recurring; l loans; pe planned_expenses; mp month_plans; n int;
BEGIN
  -- ── Ежемесячный платёж ──
  INSERT INTO recurring (id, name, day, amount, last_fired) VALUES ('t44-rec', 'T44', 1, 100, '2026-11');
  PERFORM fire_recurring(jsonb_build_object('id','t44-tx1','type','expense','amount',100,'currency','KZT',
    'account_id',acc,'date','2026-12-05','note','T44'), acc, bal - 100, 't44-rec', '2026-12');
  SELECT * INTO r FROM recurring WHERE id = 't44-rec';
  IF r.last_fired <> '2026-12' THEN RAISE EXCEPTION 'FAIL: fire_recurring last_fired %', r.last_fired; END IF;
  IF NOT EXISTS (SELECT 1 FROM recurring_payments WHERE transaction_id = 't44-tx1' AND prev_last_fired = '2026-11')
    THEN RAISE EXCEPTION 'FAIL: recurring_payments row'; END IF;
  PERFORM delete_tx('t44-tx1', acc, bal);
  SELECT * INTO r FROM recurring WHERE id = 't44-rec';
  IF r.last_fired <> '2026-11' THEN RAISE EXCEPTION 'FAIL: recurring not reverted: %', r.last_fired; END IF;
  IF EXISTS (SELECT 1 FROM recurring_payments WHERE recurring_id = 't44-rec') THEN RAISE EXCEPTION 'FAIL: journal left'; END IF;
  RAISE NOTICE 'ok: recurring reverted';

  -- Повторная оплата через ту же транзакцию журнал не дублирует.
  PERFORM fire_recurring(jsonb_build_object('id','t44-tx2','type','expense','amount',100,'currency','KZT',
    'account_id',acc,'date','2026-12-05','note','T44'), acc, bal - 100, 't44-rec', '2026-12');
  PERFORM fire_recurring(jsonb_build_object('id','t44-tx2','type','expense','amount',100,'currency','KZT',
    'account_id',acc,'date','2026-12-05','note','T44'), acc, bal - 100, 't44-rec', '2026-12');
  SELECT count(*) INTO n FROM recurring_payments WHERE recurring_id = 't44-rec';
  IF n <> 1 THEN RAISE EXCEPTION 'FAIL: journal duplicated (%)', n; END IF;
  PERFORM delete_tx('t44-tx2', acc, bal);
  RAISE NOTICE 'ok: no duplicate journal';

  -- ── Кредит ──
  INSERT INTO loans (id, name, principal, term_months, remaining_principal, day, last_paid_month)
  VALUES ('t44-loan', 'T44', 1000, 10, 100, 1, '2026-11');
  PERFORM pay_loan(jsonb_build_object('id','t44-tx3','type','expense','amount',100,'currency','KZT',
    'account_id',acc,'date','2026-12-05','note','T44'), acc, bal - 100, 't44-loan', '2026-12',
    jsonb_build_object('id','t44-lp','date','2026-12-05','amount',100,'principal_part',100,'interest_part',0), 0, 'closed');
  PERFORM delete_tx('t44-tx3', acc, bal);
  SELECT * INTO l FROM loans WHERE id = 't44-loan';
  IF l.remaining_principal <> 100 OR l.status <> 'active' OR l.last_paid_month <> '2026-11'
    THEN RAISE EXCEPTION 'FAIL: loan not reverted: % % %', l.remaining_principal, l.status, l.last_paid_month; END IF;
  IF EXISTS (SELECT 1 FROM loan_payments WHERE id = 't44-lp') THEN RAISE EXCEPTION 'FAIL: loan payment left'; END IF;
  RAISE NOTICE 'ok: loan reverted';

  -- Досрочный платёж не трогает отметку месяца.
  UPDATE loans SET last_paid_month = '2026-12' WHERE id = 't44-loan';
  PERFORM pay_loan(jsonb_build_object('id','t44-tx4','type','expense','amount',50,'currency','KZT',
    'account_id',acc,'date','2026-12-06','note','T44'), acc, bal - 50, 't44-loan', '2026-12',
    jsonb_build_object('id','t44-lp2','date','2026-12-06','amount',50,'principal_part',50,'interest_part',0,'is_early_repayment',true), 50, 'active');
  PERFORM delete_tx('t44-tx4', acc, bal);
  SELECT * INTO l FROM loans WHERE id = 't44-loan';
  IF l.remaining_principal <> 100 OR l.last_paid_month <> '2026-12'
    THEN RAISE EXCEPTION 'FAIL: early repayment revert: % %', l.remaining_principal, l.last_paid_month; END IF;
  RAISE NOTICE 'ok: early repayment reverted';

  -- ── Ожидаемый расход ──
  INSERT INTO planned_expenses (id, name, amount, expected_date) VALUES ('t44-pe', 'T44', 10, '2026-12-10');
  PERFORM pay_planned_expense(jsonb_build_object('id','t44-tx5','type','expense','amount',10,'currency','KZT',
    'account_id',acc,'date','2026-12-10','note','T44'), acc, bal - 10, 't44-pe');
  PERFORM delete_tx('t44-tx5', acc, bal);
  SELECT * INTO pe FROM planned_expenses WHERE id = 't44-pe';
  IF pe.status <> 'pending' OR pe.transaction_id IS NOT NULL THEN RAISE EXCEPTION 'FAIL: planned not reverted'; END IF;
  RAISE NOTICE 'ok: planned reverted';

  -- ── Статья плана ──
  PERFORM save_tx(jsonb_build_object('id','t44-tx6','type','expense','amount',10,'currency','KZT',
    'account_id',acc,'date','2026-12-10','note','T44'), acc, bal - 10);
  INSERT INTO month_plans (id, type, plan, month, items) VALUES ('t44-mp', 'expense', 20, '2026-12',
    '[{"id":"a","label":"A","amount":10,"done":true,"transaction_id":"t44-tx6"},{"id":"b","label":"B","amount":10,"done":true}]');
  PERFORM delete_tx('t44-tx6', acc, bal);
  SELECT * INTO mp FROM month_plans WHERE id = 't44-mp';
  IF mp.items <> '[{"id":"a","label":"A","amount":10,"done":false},{"id":"b","label":"B","amount":10,"done":true}]'::jsonb
    THEN RAISE EXCEPTION 'FAIL: plan item: %', mp.items; END IF;
  RAISE NOTICE 'ok: plan item reverted';

  -- ── Долги ──
  INSERT INTO debt_people (id, name) VALUES ('t44-p', 'T44');
  PERFORM save_tx(jsonb_build_object('id','t44-tx7','type','expense','amount',30,'currency','KZT',
    'account_id',acc,'date','2026-12-10','note','T44'), acc, bal - 30);
  INSERT INTO debt_events (id, person_id, type, amount, currency, date, transaction_id) VALUES
    ('t44-e1', 't44-p', 'paid_for_them', 20, 'KZT', '2026-12-10', 't44-tx7'),
    ('t44-e2', 't44-p', 'forgive', -5, 'KZT', '2026-12-11', 't44-tx7');
  PERFORM delete_tx('t44-tx7', acc, bal);
  IF EXISTS (SELECT 1 FROM debt_events WHERE person_id = 't44-p') THEN RAISE EXCEPTION 'FAIL: debt events left'; END IF;
  RAISE NOTICE 'ok: debts removed';

  IF (SELECT balance FROM accounts WHERE id = acc) <> bal THEN RAISE EXCEPTION 'FAIL: balance changed'; END IF;
END $$;

ROLLBACK;

-- ============================================================================
-- FinSight AI — Customer Financial Data Integrity, Canonical ID Helper & RLS Audit
-- Review-ready DBA verification & optional non-destructive hardening script.
-- IMPORTANT: Does NOT modify existing financial records (customers, accounts,
--            transactions, balance_snapshots, credit_score_history).
-- ============================================================================

-- 1. Pure SQL canonical customer_id normalization helper (read-only/IMMUTABLE)
-- Converts hyphenated legacy format (e.g. 'CUST-1032') into canonical 8-digit
-- padded identifier ('CUST00001032') used by financial tables.
CREATE OR REPLACE FUNCTION public.normalize_canonical_customer_id(raw_id TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  digits TEXT;
  parsed BIGINT;
BEGIN
  IF raw_id IS NULL OR length(trim(raw_id)) = 0 THEN
    RETURN NULL;
  END IF;

  IF trim(raw_id) !~* '^CUST[-_]?\d{1,8}$' THEN
    RETURN NULL;
  END IF;

  digits := regexp_replace(trim(raw_id), '^CUST[-_]?', '', 'i');
  parsed := digits::BIGINT;
  IF parsed <= 0 THEN
    RETURN NULL;
  END IF;

  RETURN 'CUST' || lpad(parsed::TEXT, 8, '0');
END;
$$;

-- 2. Read-only audit: verify all profile customer_id mappings resolve cleanly
-- Run this SELECT in Supabase SQL Editor to verify profile <-> customer mapping health:
SELECT
  p.id,
  p.email,
  p.role,
  p.account_status,
  p.customer_id AS profile_customer_id,
  public.normalize_canonical_customer_id(p.customer_id) AS canonical_customer_id,
  (c.customer_id IS NOT NULL) AS matched_in_customers,
  c.is_active AS customer_is_active
FROM public.profiles p
LEFT JOIN public.customers c
  ON c.customer_id = public.normalize_canonical_customer_id(p.customer_id)
ORDER BY p.created_at;

-- 3. Read-only audit: inspect existing RLS status & policies on customer financial tables
SELECT
  schemaname,
  tablename,
  rowsecurity
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename IN (
    'profiles',
    'customers',
    'accounts',
    'transactions',
    'balance_snapshots',
    'credit_score_history',
    'merchants'
  )
ORDER BY tablename;

SELECT
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'profiles',
    'customers',
    'accounts',
    'transactions',
    'balance_snapshots',
    'credit_score_history',
    'merchants'
  )
ORDER BY tablename, policyname;

-- 4. Customer-isolated authenticated SELECT policies (idempotent, non-weakening)
-- Ensures that even when queried with an authenticated user JWT, customers
-- can strictly read ONLY rows belonging to their verified profiles.customer_id.
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.balance_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_score_history ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'customers'
      AND policyname = 'customers_select_own_authenticated'
  ) THEN
    CREATE POLICY customers_select_own_authenticated ON public.customers
      FOR SELECT TO authenticated
      USING (
        customer_id = (
          SELECT public.normalize_canonical_customer_id(p.customer_id)
          FROM public.profiles p
          WHERE p.id = auth.uid()
            AND p.account_status = 'active'
          LIMIT 1
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'accounts'
      AND policyname = 'accounts_select_own_authenticated'
  ) THEN
    CREATE POLICY accounts_select_own_authenticated ON public.accounts
      FOR SELECT TO authenticated
      USING (
        customer_id = (
          SELECT public.normalize_canonical_customer_id(p.customer_id)
          FROM public.profiles p
          WHERE p.id = auth.uid()
            AND p.account_status = 'active'
          LIMIT 1
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'transactions'
      AND policyname = 'transactions_select_own_authenticated'
  ) THEN
    CREATE POLICY transactions_select_own_authenticated ON public.transactions
      FOR SELECT TO authenticated
      USING (
        customer_id = (
          SELECT public.normalize_canonical_customer_id(p.customer_id)
          FROM public.profiles p
          WHERE p.id = auth.uid()
            AND p.account_status = 'active'
          LIMIT 1
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'balance_snapshots'
      AND policyname = 'balance_snapshots_select_own_authenticated'
  ) THEN
    CREATE POLICY balance_snapshots_select_own_authenticated ON public.balance_snapshots
      FOR SELECT TO authenticated
      USING (
        customer_id = (
          SELECT public.normalize_canonical_customer_id(p.customer_id)
          FROM public.profiles p
          WHERE p.id = auth.uid()
            AND p.account_status = 'active'
          LIMIT 1
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'credit_score_history'
      AND policyname = 'credit_score_history_select_own_authenticated'
  ) THEN
    CREATE POLICY credit_score_history_select_own_authenticated ON public.credit_score_history
      FOR SELECT TO authenticated
      USING (
        customer_id = (
          SELECT public.normalize_canonical_customer_id(p.customer_id)
          FROM public.profiles p
          WHERE p.id = auth.uid()
            AND p.account_status = 'active'
          LIMIT 1
        )
      );
  END IF;
END $$;

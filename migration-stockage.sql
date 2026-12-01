-- ============================================
-- STOCK RADAR - Migration « Stockage FBA »
-- stockage_fba : frais de stockage mensuels Amazon, une ligne par mois, ASIN et pays.
-- Source : rapport Seller Central « Frais de stockage mensuels ». Sans danger à relancer.
-- ============================================

CREATE TABLE IF NOT EXISTS stockage_fba (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID DEFAULT auth.uid(),
    cle TEXT NOT NULL,                     -- mois|asin|pays
    mois TEXT NOT NULL,                    -- 2026-10
    asin TEXT DEFAULT '',
    fnsku TEXT DEFAULT '',
    pays TEXT DEFAULT '',
    nom TEXT DEFAULT '',
    taille TEXT DEFAULT '',
    qte_moyenne NUMERIC(12,3) DEFAULT 0,
    volume NUMERIC(14,4) DEFAULT 0,
    frais NUMERIC(12,4) DEFAULT 0,         -- dans la devise du rapport
    devise TEXT DEFAULT 'EUR',
    frais_eur NUMERIC(12,4) DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (user_id, cle)
);
CREATE INDEX IF NOT EXISTS idx_stockage_user_mois ON stockage_fba(user_id, mois);
ALTER TABLE stockage_fba ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "user_stockage_fba" ON stockage_fba;
CREATE POLICY "user_stockage_fba" ON stockage_fba
    FOR ALL TO authenticated
    USING (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins))
    WITH CHECK (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins));

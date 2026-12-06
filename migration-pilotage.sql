-- ============================================
-- STOCK RADAR - Migration « Pilotage »
-- alias_produits : un ASIN ou un SKU Amazon relié à une fiche (par son EAN).
-- Sans danger à relancer.
-- ============================================
CREATE TABLE IF NOT EXISTS alias_produits (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID DEFAULT auth.uid(),
    code TEXT NOT NULL,
    ean TEXT NOT NULL,
    nom TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (user_id, code)
);
ALTER TABLE alias_produits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "user_alias_produits" ON alias_produits;
CREATE POLICY "user_alias_produits" ON alias_produits
    FOR ALL TO authenticated
    USING (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins))
    WITH CHECK (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins));

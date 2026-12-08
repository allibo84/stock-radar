-- ============================================
-- STOCK RADAR - Migration « Offres, Buy Box, fiches Amazon, péremption »
-- offres_amazon      : dernier relevé des offres de chaque ASIN (Buy Box, mon prix, concurrents FBA)
-- offres_historique  : chaque relevé, pour le % de Buy Box dans le temps et l'historique des prix
-- fiches_amazon      : titre et image principale de chaque fiche, pour signaler un changement
-- produits.date_peremption : date de péremption saisie sur la fiche (cosmétiques, alimentaire…)
-- Sans danger à relancer.
-- ============================================
CREATE TABLE IF NOT EXISTS offres_amazon (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID DEFAULT auth.uid(),
    asin TEXT NOT NULL,
    marketplace TEXT NOT NULL DEFAULT 'A13V1IB3VIYZZH',
    maj TIMESTAMPTZ DEFAULT NOW(),
    buybox_prix NUMERIC(10,2),
    buybox_moi BOOLEAN,
    buybox_fba BOOLEAN,
    mon_prix NUMERIC(10,2),
    nb_offres INTEGER DEFAULT 0,
    nb_fba INTEGER DEFAULT 0,
    prix_min_fba NUMERIC(10,2),
    prix_min NUMERIC(10,2),
    UNIQUE (user_id, asin, marketplace)
);
CREATE TABLE IF NOT EXISTS offres_historique (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID DEFAULT auth.uid(),
    asin TEXT NOT NULL,
    marketplace TEXT NOT NULL DEFAULT 'A13V1IB3VIYZZH',
    releve_at TIMESTAMPTZ DEFAULT NOW(),
    buybox_prix NUMERIC(10,2),
    buybox_moi BOOLEAN,
    mon_prix NUMERIC(10,2),
    nb_offres INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_offres_historique ON offres_historique(user_id, asin, releve_at DESC);
CREATE TABLE IF NOT EXISTS fiches_amazon (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID DEFAULT auth.uid(),
    asin TEXT NOT NULL,
    marketplace TEXT NOT NULL DEFAULT 'A13V1IB3VIYZZH',
    titre TEXT DEFAULT '',
    image TEXT DEFAULT '',
    maj TIMESTAMPTZ DEFAULT NOW(),
    titre_precedent TEXT,
    image_precedente TEXT,
    change_at TIMESTAMPTZ,
    vu BOOLEAN DEFAULT TRUE,
    UNIQUE (user_id, asin, marketplace)
);
ALTER TABLE produits ADD COLUMN IF NOT EXISTS date_peremption DATE;

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['offres_amazon', 'offres_historique', 'fiches_amazon'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'user_' || t, t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO authenticated USING (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins)) WITH CHECK (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins))', 'user_' || t, t);
    END LOOP;
END $$;

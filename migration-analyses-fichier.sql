-- ============================================
-- STOCK RADAR - Migration « Analyse de fichiers »
-- analyses_fichier : une ligne par fichier fournisseur analysé (les 10 dernières sont gardées par l'appli).
-- analyses_fichier_lots : résultats ligne par ligne, par paquets de 100.
-- Sans danger à relancer.
-- ============================================
CREATE TABLE IF NOT EXISTS analyses_fichier (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID DEFAULT auth.uid(),
    nom TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    nb_lignes INTEGER NOT NULL DEFAULT 0,
    nb_faites INTEGER NOT NULL DEFAULT 0,
    statut TEXT NOT NULL DEFAULT 'en_cours',      -- en_cours | phase_keepa | terminee | interrompue
    epingle BOOLEAN NOT NULL DEFAULT FALSE,
    options JSONB NOT NULL DEFAULT '{}',          -- HT/TTC, remise, Keepa, Buy Box moyenne
    entree JSONB NOT NULL DEFAULT '[]',           -- [code, prix d'achat, dispo] : permet de reprendre sans le fichier
    keepa JSONB NOT NULL DEFAULT '{}',            -- ASIN -> ventes / Buy Box moyenne (Keepa)
    resume JSONB NOT NULL DEFAULT '{}'            -- rentables, à surveiller, bénéfice potentiel
);
CREATE INDEX IF NOT EXISTS idx_analyses_fichier_user ON analyses_fichier(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS analyses_fichier_lots (
    id BIGSERIAL PRIMARY KEY,
    analyse_id BIGINT NOT NULL REFERENCES analyses_fichier(id) ON DELETE CASCADE,
    user_id UUID DEFAULT auth.uid(),
    n INTEGER NOT NULL,
    lignes JSONB NOT NULL DEFAULT '[]',
    UNIQUE (analyse_id, n)
);
ALTER TABLE analyses_fichier ENABLE ROW LEVEL SECURITY;
ALTER TABLE analyses_fichier_lots ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "user_analyses_fichier" ON analyses_fichier;
CREATE POLICY "user_analyses_fichier" ON analyses_fichier
    FOR ALL TO authenticated
    USING (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins))
    WITH CHECK (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins));
DROP POLICY IF EXISTS "user_analyses_fichier_lots" ON analyses_fichier_lots;
CREATE POLICY "user_analyses_fichier_lots" ON analyses_fichier_lots
    FOR ALL TO authenticated
    USING (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins))
    WITH CHECK (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins));

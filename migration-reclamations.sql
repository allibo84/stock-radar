-- ============================================
-- STOCK RADAR - Migration « Argent à récupérer »
-- reclamations : suivi des demandes de remboursement à Amazon (une ligne par cas).
-- ventes.frais_fba : part « frais d'expédition par Amazon » des frais réels, pour suivre son évolution.
-- Sans danger à relancer.
-- ============================================
ALTER TABLE ventes ADD COLUMN IF NOT EXISTS frais_fba NUMERIC(10,2);

CREATE TABLE IF NOT EXISTS reclamations (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID DEFAULT auth.uid(),
    cle TEXT NOT NULL,                -- type|référence (commande, envoi, FNSKU…)
    type TEXT NOT NULL,               -- retour_non_recu | envoi_manquant | perte_entrepot
    statut TEXT DEFAULT 'reclame',    -- reclame | rembourse | refuse | ignore
    reference TEXT DEFAULT '',
    montant_estime NUMERIC(10,2) DEFAULT 0,
    montant_obtenu NUMERIC(10,2),
    numero_dossier TEXT DEFAULT '',
    note TEXT DEFAULT '',
    date_reclamation DATE DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (user_id, cle)
);
ALTER TABLE reclamations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "user_reclamations" ON reclamations;
CREATE POLICY "user_reclamations" ON reclamations
    FOR ALL TO authenticated
    USING (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins))
    WITH CHECK (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins));

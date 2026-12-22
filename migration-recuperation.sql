-- ============================================
-- STOCK RADAR - Migration « Argent à récupérer » : données Amazon fiables
-- 3 nouvelles tables, mêmes règles d'accès (RLS) que les autres. Aucune table existante modifiée. Sans danger à relancer.
-- ============================================
-- 1. Événements Amazon : remboursements clients, retours FBA, indemnisations (une ligne par événement, sans doublon)
CREATE TABLE IF NOT EXISTS recup_evenements (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL DEFAULT auth.uid(),
    source TEXT NOT NULL CHECK (source IN ('remboursement_client', 'retour_fba', 'indemnisation')),
    cle TEXT NOT NULL,
    amazon_order_id TEXT NOT NULL DEFAULT '',
    sku TEXT NOT NULL DEFAULT '',
    asin TEXT NOT NULL DEFAULT '',
    nom TEXT NOT NULL DEFAULT '',
    marketplace TEXT NOT NULL DEFAULT '',
    date_evt TIMESTAMPTZ,
    quantite INTEGER NOT NULL DEFAULT 0,       -- négatif pour une indemnisation reprise par Amazon
    devise TEXT NOT NULL DEFAULT '',
    montant_article NUMERIC(12,2),             -- article remboursé TTC, ou indemnisation versée (devise d'origine)
    montant_port NUMERIC(12,2),
    type_operation TEXT NOT NULL DEFAULT '',   -- code Amazon, jamais traduit
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    maj TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, source, cle)
);
CREATE INDEX IF NOT EXISTS recup_evenements_commande ON recup_evenements (user_id, amazon_order_id);
CREATE INDEX IF NOT EXISTS recup_evenements_date ON recup_evenements (user_id, source, date_evt);

-- 2. État des imports : dernier essai, dernier succès, période couverte
CREATE TABLE IF NOT EXISTS recup_imports (
    user_id UUID NOT NULL DEFAULT auth.uid(),
    source TEXT NOT NULL,
    etat TEXT NOT NULL DEFAULT '',             -- demande | ok | erreur
    erreur TEXT NOT NULL DEFAULT '',
    rapport_id TEXT NOT NULL DEFAULT '',
    demande_de TIMESTAMPTZ, demande_a TIMESTAMPTZ,
    dernier_essai TIMESTAMPTZ, dernier_succes TIMESTAMPTZ,
    periode_de TIMESTAMPTZ, periode_a TIMESTAMPTZ,
    PRIMARY KEY (user_id, source)
);

-- 3. Historique des réclamations : chaque changement de statut
CREATE TABLE IF NOT EXISTS reclamations_historique (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL DEFAULT auth.uid(),
    cle TEXT NOT NULL,
    ancien_statut TEXT NOT NULL DEFAULT '', nouveau_statut TEXT NOT NULL DEFAULT '',
    ancien_depuis TIMESTAMPTZ,
    numero_dossier TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS reclamations_historique_cle ON reclamations_historique (user_id, cle);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['recup_evenements', 'recup_imports', 'reclamations_historique'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM anon', t);
    EXECUTE format('GRANT ALL ON %I TO authenticated, service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'user_' || t, t);
    EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO authenticated USING (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins)) WITH CHECK (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins))', 'user_' || t, t);
  END LOOP;
END $$;
GRANT USAGE, SELECT ON SEQUENCE recup_evenements_id_seq, reclamations_historique_id_seq TO authenticated, service_role;

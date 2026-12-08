-- ============================================
-- STOCK RADAR - Migration « Synchro par l'API Amazon »
-- synchro_attente : données lues chez Amazon par le serveur, en attente d'être appliquées
--                   par Stock Radar (une ligne par synchro).
-- spapi_cle_cron  : clé tirée au hasard, gardée chiffrée dans le coffre de Supabase, qui
--                   autorise les tâches planifiées à appeler la fonction spapi-synchro.
-- Sans danger à relancer.
-- ============================================
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE TABLE IF NOT EXISTS synchro_attente (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID DEFAULT auth.uid(),
    etat TEXT DEFAULT 'demande',      -- demande | pret | abandonne
    rapports JSONB DEFAULT '{}'::jsonb,
    donnees JSONB,
    erreur TEXT DEFAULT '',
    applique_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_synchro_attente_user ON synchro_attente(user_id, etat, created_at);
ALTER TABLE synchro_attente ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "user_synchro_attente" ON synchro_attente;
CREATE POLICY "user_synchro_attente" ON synchro_attente
    FOR ALL TO authenticated
    USING (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins))
    WITH CHECK (user_id = auth.uid() OR auth.uid() IN (SELECT user_id FROM app_admins));

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'spapi_cron_cle') THEN
        PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'spapi_cron_cle', 'Autorise les tâches planifiées à appeler spapi-synchro');
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.spapi_cle_cron() RETURNS TEXT
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
    SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'spapi_cron_cle' LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.spapi_cle_cron() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spapi_cle_cron() TO service_role;

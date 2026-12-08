-- ============================================
-- STOCK RADAR - Tâches planifiées de la synchro par l'API Amazon
-- Toutes les 2 heures : à hh:05 le serveur demande les rapports à Amazon,
-- à hh:15 il les récupère (avec les envois FBA) et les met en attente pour Stock Radar.
-- L'appel est authentifié par la clé gardée dans le coffre (spapi_cron_cle).
-- Sans danger à relancer.
-- ============================================
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

CREATE OR REPLACE FUNCTION public.spapi_appel_cron(p_action TEXT) RETURNS BIGINT
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
    SELECT net.http_get(
        url := 'https://hbywyijhlhhgzlrvygob.supabase.co/functions/v1/spapi-synchro?action=' || p_action,
        headers := jsonb_build_object(
            'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhieXd5aWpobGhoZ3pscnZ5Z29iIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzA1NDAzMjIsImV4cCI6MjA4NjExNjMyMn0.WROtVFsh5z8WoBPmctOLx2POeoFS1Hp8pin99DXk_-E',
            'x-sr-cron', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'spapi_cron_cle' LIMIT 1)
        ),
        timeout_milliseconds := 150000
    )
$$;
REVOKE ALL ON FUNCTION public.spapi_appel_cron(TEXT) FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule(jobname) FROM cron.job WHERE jobname IN ('spapi-demander', 'spapi-collecter');
SELECT cron.schedule('spapi-demander', '5 */2 * * *', $$SELECT public.spapi_appel_cron('demander_auto')$$);
SELECT cron.schedule('spapi-collecter', '15 */2 * * *', $$SELECT public.spapi_appel_cron('collecter')$$);

-- Ventes toutes les 30 minutes : entre deux synchros complètes (hh:05, heures paires UTC),
-- une synchro rapide des commandes seules à hh:35 et à hh:05 les heures impaires.
-- La collecte passe à hh:15 et hh:45.
SELECT cron.unschedule(jobname) FROM cron.job WHERE jobname IN ('spapi-collecter', 'spapi-commandes-35', 'spapi-commandes-05');
SELECT cron.schedule('spapi-commandes-35', '35 * * * *', $$SELECT public.spapi_appel_cron('demander_commandes')$$);
SELECT cron.schedule('spapi-commandes-05', '5 1-23/2 * * *', $$SELECT public.spapi_appel_cron('demander_commandes')$$);
SELECT cron.schedule('spapi-collecter', '15,45 * * * *', $$SELECT public.spapi_appel_cron('collecter')$$);

-- Suivi des offres (Buy Box) et des fiches : un lot de 60 ASIN toutes les 30 minutes (hh:20 et hh:50)
SELECT cron.unschedule(jobname) FROM cron.job WHERE jobname = 'spapi-offres';
SELECT cron.schedule('spapi-offres', '20,50 * * * *', $$SELECT public.spapi_appel_cron('suivi_offres')$$);

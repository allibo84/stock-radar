-- Sécurité (08/12/2026) : cloisonnement des comptes — déjà appliquée sur Supabase
DROP POLICY IF EXISTS "Enable all for authenticated users" ON public.produits;
DROP POLICY IF EXISTS "Enable all for authenticated users" ON public.achats;
DROP POLICY IF EXISTS "Enable all for authenticated users" ON public.fournisseurs;
DROP POLICY IF EXISTS profiles_read ON public.user_profiles;
CREATE POLICY profiles_read ON public.user_profiles FOR SELECT TO authenticated
  USING (user_id = (select auth.uid()) OR (select auth.uid()) IN (SELECT a.user_id FROM public.app_admins a));
DROP POLICY IF EXISTS profiles_update_own ON public.user_profiles;
CREATE POLICY profiles_update_own ON public.user_profiles FOR UPDATE TO authenticated
  USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));
DROP POLICY IF EXISTS admin_read ON public.app_admins;
CREATE POLICY admin_read ON public.app_admins FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
REVOKE EXECUTE ON FUNCTION public.creer_sauvegardes_auto() FROM PUBLIC, anon, authenticated;
ALTER POLICY user_bsr_historique ON public.bsr_historique TO authenticated;
ALTER POLICY user_etiquettes_fba ON public.etiquettes_fba TO authenticated;
ALTER POLICY user_parametres_spapi ON public.parametres_spapi TO authenticated;
ALTER POLICY user_rapports_plus ON public.rapports_plus TO authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;

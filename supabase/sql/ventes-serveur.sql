-- Enregistrement des ventes Amazon par le serveur, même quand Stock Radar est fermé.
-- Coupé d'office : rien n'est écrit tant que import_serveur.actif n'est pas vrai pour le compte.
create table if not exists public.import_serveur (
  user_id uuid primary key,
  actif boolean not null default false,
  depuis timestamptz,
  maj timestamptz not null default now()
);
create table if not exists public.import_serveur_journal (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  importees integer not null default 0,
  annulees integer not null default 0,
  produits jsonb not null default '[]'::jsonb,
  ventes_retirees jsonb not null default '[]'::jsonb,
  erreurs jsonb not null default '[]'::jsonb
);
create index if not exists import_serveur_journal_compte on public.import_serveur_journal (user_id, id desc);
alter table public.import_serveur enable row level security;
alter table public.import_serveur_journal enable row level security;
drop policy if exists lire_import_serveur on public.import_serveur;
create policy lire_import_serveur on public.import_serveur for select to authenticated
  using (user_id = (select auth.uid()) or (select auth.uid()) in (select a.user_id from public.app_admins a));
drop policy if exists lire_import_serveur_journal on public.import_serveur_journal;
create policy lire_import_serveur_journal on public.import_serveur_journal for select to authenticated
  using (user_id = (select auth.uid()) or (select auth.uid()) in (select a.user_id from public.app_admins a));

-- Une vente, son stock et son mouvement : tout est écrit ensemble, ou rien.
-- p_vente : les colonnes de la vente (sans prix d'achat ni bénéfice) ; p_fiches : fiches candidates, dans l'ordre de consommation.
create or replace function public.enregistrer_vente_amazon(p_user uuid, p_vente jsonb, p_fiches bigint[])
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_cle text := p_vente->>'amazon_order_id';
  v_qte integer := (p_vente->>'quantite')::integer;
  v_fba boolean := (p_vente->>'canal') = 'Amazon FBA';
  v_prix numeric := (p_vente->>'prix_unitaire')::numeric;
  v_frais numeric := (p_vente->>'frais')::numeric;
  v_date date := (p_vente->>'date_vente')::date;
  v_cmd text := split_part(p_vente->>'amazon_order_id', '|', 1);
  v_reste integer := v_qte; v_cout numeric := 0; v_achat numeric; v_principal bigint; v_premier bigint; v_pris integer; v_dispo integer;
  v_notes text := 'Import Amazon'; v_id bigint; v_parts jsonb := '[]'::jsonb;
  f record; x record;
begin
  if coalesce(v_cle, '') = '' or coalesce(v_qte, 0) <= 0 or coalesce(array_length(p_fiches, 1), 0) = 0 then raise exception 'vente incomplète'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text || v_cle, 0));
  if exists (select 1 from public.ventes where user_id = p_user and amazon_order_id = v_cle) then return jsonb_build_object('etat', 'deja'); end if;
  -- Verrou sur les fiches (toujours dans le même ordre), puis répartition dans l'ordre demandé
  perform 1 from public.produits where id = any(p_fiches) and user_id = p_user order by id for update;
  for f in select p.id, p.ean, p.nom, p.prix_achat, p.qte_fba, p.qte_fbm, o.ord from unnest(p_fiches) with ordinality o(id, ord) join public.produits p on p.id = o.id and p.user_id = p_user order by o.ord loop
    v_premier := coalesce(v_premier, f.id);
    exit when v_reste <= 0;
    v_dispo := greatest(0, coalesce(case when v_fba then f.qte_fba else f.qte_fbm end, 0));
    v_pris := least(v_dispo, v_reste);
    continue when v_pris <= 0;
    v_principal := coalesce(v_principal, f.id);
    v_reste := v_reste - v_pris;
    v_cout := v_cout + coalesce(f.prix_achat, 0) * v_pris;
    v_parts := v_parts || jsonb_build_object('id', f.id, 'qte', v_pris);
  end loop;
  v_principal := coalesce(v_principal, v_premier);
  if v_principal is null then return jsonb_build_object('etat', 'introuvable'); end if;
  select p.ean, p.nom, p.prix_achat into x from public.produits p where p.id = v_principal;
  v_achat := round((v_cout + coalesce(x.prix_achat, 0) * v_reste) / v_qte, 2);
  if v_reste > 0 then v_notes := v_notes || format(' — %s u. non déduite(s) du stock %s (stock insuffisant)', v_reste, case when v_fba then 'FBA' else 'FBM' end); end if;
  insert into public.ventes (user_id, produit_id, produit_ean, produit_nom, canal, quantite, prix_unitaire, prix_total, prix_achat_unitaire, frais, benefice, date_vente, notes, amazon_order_id, marketplace)
  values (p_user, v_principal, coalesce(x.ean, ''), coalesce(nullif(x.nom, ''), p_vente->>'nom', ''), p_vente->>'canal', v_qte, v_prix, round(v_prix * v_qte, 2), v_achat, v_frais,
          round((v_prix - v_achat) * v_qte - v_frais, 2), v_date, v_notes || coalesce(p_vente->>'note_devise', ''), v_cle, coalesce(p_vente->>'marketplace', ''))
  returning id into v_id;
  for f in select (e->>'id')::bigint id, (e->>'qte')::integer qte from jsonb_array_elements(v_parts) e loop
    update public.produits p set
      qte_fba = coalesce(p.qte_fba, 0) - case when v_fba then f.qte else 0 end,
      qte_fbm = coalesce(p.qte_fbm, 0) - case when v_fba then 0 else f.qte end,
      quantite = coalesce(p.qte_fba, 0) + coalesce(p.qte_fbm, 0) + coalesce(p.qte_entrepot, 0) - f.qte,
      vendu = coalesce(p.qte_fba, 0) + coalesce(p.qte_fbm, 0) + coalesce(p.qte_entrepot, 0) - f.qte <= 0,
      prix_vente_reel = v_prix, date_vente = v_date, plateforme_vente = p_vente->>'canal'
    where p.id = f.id;
    insert into public.mouvements (user_id, produit_id, produit_ean, produit_nom, type, quantite, de_emplacement, vers_emplacement, raison, notes)
    select p_user, p.id, coalesce(p.ean, ''), coalesce(p.nom, ''), 'vente', f.qte, case when v_fba then 'fba' else 'fbm' end, 'vendu', 'Vente Amazon ' || v_cmd, '' from public.produits p where p.id = f.id;
  end loop;
  return jsonb_build_object('etat', 'ok', 'id', v_id, 'parts', v_parts, 'manque', v_reste);
end $$;

-- Commande annulée par l'acheteur après son enregistrement : la vente est retirée et l'unité remise en stock (même règle que l'application)
create or replace function public.annuler_vente_amazon(p_user uuid, p_cle text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v record; v_fba boolean; v_q integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text || p_cle, 0));
  delete from public.ventes where user_id = p_user and amazon_order_id = p_cle and p_cle <> '' returning * into v;
  if v.id is null then return jsonb_build_object('etat', 'absente'); end if;
  v_fba := v.canal = 'Amazon FBA'; v_q := coalesce(v.quantite, 1);
  if v.produit_id is not null and coalesce(v.notes, '') not like '%non déduite%' then
    update public.produits p set
      qte_fba = coalesce(p.qte_fba, 0) + case when v_fba then v_q else 0 end,
      qte_fbm = coalesce(p.qte_fbm, 0) + case when v_fba then 0 else v_q end,
      quantite = coalesce(p.qte_fba, 0) + coalesce(p.qte_fbm, 0) + coalesce(p.qte_entrepot, 0) + v_q,
      vendu = coalesce(p.qte_fba, 0) + coalesce(p.qte_fbm, 0) + coalesce(p.qte_entrepot, 0) + v_q <= 0
    where p.id = v.produit_id and p.user_id = p_user;
    if found then
      insert into public.mouvements (user_id, produit_id, produit_ean, produit_nom, type, quantite, de_emplacement, vers_emplacement, raison, notes)
      select p_user, p.id, coalesce(p.ean, ''), coalesce(p.nom, ''), 'retour', v_q, 'vendu', case when v_fba then 'fba' else 'fbm' end, 'Commande annulée ' || split_part(p_cle, '|', 1), '' from public.produits p where p.id = v.produit_id;
    end if;
  end if;
  return jsonb_build_object('etat', 'ok', 'id', v.id, 'produit', v.produit_id, 'montant', v.prix_total);
end $$;
-- Réservé au serveur : aucun compte connecté ne peut les appeler
revoke all on function public.enregistrer_vente_amazon(uuid, jsonb, bigint[]) from public, anon, authenticated;
revoke all on function public.annuler_vente_amazon(uuid, text) from public, anon, authenticated;
grant execute on function public.enregistrer_vente_amazon(uuid, jsonb, bigint[]) to service_role;
grant execute on function public.annuler_vente_amazon(uuid, text) to service_role;

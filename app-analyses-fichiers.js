// ═══════ ANALYSE DE FICHIERS FOURNISSEUR : page dédiée + les 10 dernières analyses gardées dans la base ═══════
// L'analyse elle-même (lancerAnalyseLot, completerLotKeepa, afficherResultatsLot…) est dans app-amazon-plus.js ;
// ce fichier s'occupe de la sauvegarde, de la reprise et de la liste.
const MAX_ANALYSES = 10;
const TAILLE_LOT_SAUVE = 100;
let analysesFichiers = [], analysesTableAbsente = false, analyseCourante = null;

const CHAMPS_LOT = ['code', 'cout', 'dispo', 'asin', 'titre', 'marque', 'image', 'rang', 'categorie', 'nb_fiches', 'variations', 'nb_variations', 'buybox', 'buybox_amazon',
    'nb_offres', 'nb_fba', 'prix_min_fba', 'amazon', 'deja_vendeur', 'frais_prix', 'frais', 'frais_fba', 'vente', 'introuvable', 'erreur'];
function compacterLigneLot(x) {
    const o = {};
    for (const k of CHAMPS_LOT) {
        const v = x[k];
        if (v === undefined || v === null || (typeof v === 'number' && !isFinite(v))) continue;
        o[k] = k === 'titre' ? String(v).slice(0, 120) : v;
    }
    return o;
}
const uidAnalyses = () => getEffectiveUserId();
function tableAnalysesAbsente(error) {
    if (error && /analyses_fichier|does not exist|schema cache/i.test(error.message || '')) { analysesTableAbsente = true; return true; }
    return false;
}

// ───────── Écriture ─────────
async function creerAnalyse(nom, liste, options) {
    if (analysesTableAbsente) return null;
    const entree = liste.map(x => [x.code, Math.round(x.cout * 10000) / 10000, isFinite(x.dispo) ? x.dispo : null]);
    const { data, error } = await sb.from('analyses_fichier').insert([{ user_id: uidAnalyses(), nom, nb_lignes: liste.length, options, entree }]).select('id').single();
    if (error) {
        if (tableAnalysesAbsente(error)) toastWarning('Sauvegarde indisponible', 'Lancez migration-analyses-fichier.sql dans Supabase : l\'analyse marche, mais ne sera pas gardée.');
        else console.warn('Analyse non sauvegardée:', error.message);
        return null;
    }
    elaguerAnalyses().catch(() => {});
    return data.id;
}
async function sauverLotAnalyse(id, n, lignes, nbFaites) {
    if (!id) return;
    const { error } = await sb.from('analyses_fichier_lots').upsert([{ analyse_id: id, user_id: uidAnalyses(), n, lignes: lignes.map(compacterLigneLot) }], { onConflict: 'analyse_id,n' });
    if (error) return console.warn('Lot non sauvegardé:', error.message);
    await majAnalyse(id, { nb_faites: nbFaites });
}
async function majAnalyse(id, champs) {
    if (!id) return;
    const { error } = await sb.from('analyses_fichier').update({ ...champs, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) console.warn('Analyse non mise à jour:', error.message);
}
// On garde les 10 plus récentes (les analyses épinglées ne comptent pas)
async function elaguerAnalyses() {
    const { data } = await sb.from('analyses_fichier').select('id,epingle,created_at').eq('user_id', uidAnalyses()).order('created_at', { ascending: false });
    const sup = (data || []).filter(a => !a.epingle).slice(MAX_ANALYSES).map(a => a.id);
    if (sup.length) await sb.from('analyses_fichier').delete().in('id', sup);
}

// ───────── Lecture ─────────
async function chargerAnalyses() {
    const { data, error } = await sb.from('analyses_fichier').select('id,nom,created_at,updated_at,nb_lignes,nb_faites,statut,epingle,options,resume').eq('user_id', uidAnalyses()).order('created_at', { ascending: false }).limit(60);
    if (error) { tableAnalysesAbsente(error); analysesFichiers = []; return; }
    analysesTableAbsente = false;
    analysesFichiers = data || [];
}
// Une analyse « en cours » qui n'a rien écrit depuis plus de 4 minutes et qui ne tourne pas ici est considérée interrompue
function statutAnalyse(a) {
    const tourne = lotEnCours && analyseCourante && analyseCourante.id === a.id;
    if (['en_cours', 'phase_keepa'].includes(a.statut) && !tourne && Date.now() - new Date(a.updated_at).getTime() > 4 * 60000) return 'interrompue';
    return a.statut;
}
async function lireAnalyse(id) {
    const [a, lots] = await Promise.all([
        sb.from('analyses_fichier').select('*').eq('id', id).single(),
        sb.from('analyses_fichier_lots').select('n,lignes').eq('analyse_id', id).order('n', { ascending: true }),
    ]);
    if (a.error || !a.data) throw new Error(a.error?.message || 'analyse introuvable');
    const lignes = (lots.data || []).flatMap(l => l.lignes || []).slice(0, a.data.nb_faites || undefined);
    return { ...a.data, lignes };
}
function evaluerLignesSauvees(a) {
    const kp = a.keepa || {};
    return a.lignes.map(x => evaluerLigneLot({ ...x, dispo: x.dispo == null ? NaN : x.dispo, ...(x.asin && kp[x.asin] ? { keepa: kp[x.asin] } : {}) }));
}

// ───────── Actions ─────────
async function ouvrirAnalyse(id, defiler = true) {
    if (lotEnCours) return toastWarning('Une analyse est en cours', 'Attendez la fin, ou arrêtez-la, avant d\'en ouvrir une autre.');
    try {
        const a = await lireAnalyse(id);
        analyseCourante = { id: a.id, nom: a.nom, options: a.options, keepa: { ...(a.keepa || {}) } };
        lotResultats = evaluerLignesSauvees(a);
        const etat = document.getElementById('scan-lot-etat'); if (etat) etat.textContent = '';
        document.getElementById('scan-lot-resultat').innerHTML = '';
        if (lotResultats.length) afficherResultatsLot(0);
        else document.getElementById('scan-lot-resultat').innerHTML = '<p class="kpi-sous">Cette analyse ne contient encore aucun résultat.</p>';
        displayAnalysesFichiers();
        if (defiler) document.getElementById('scan-lot-resultat')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return a;
    } catch (e) { toastError('Analyse illisible', e.message); }
}
async function reprendreAnalyse(id) {
    if (lotEnCours) return toastWarning('Une analyse est déjà en cours', 'Attendez la fin, ou arrêtez-la.');
    const a = await ouvrirAnalyse(id, false); if (!a) return;
    const liste = (a.entree || []).map(([code, cout, dispo]) => ({ code, cout, dispo: dispo == null ? NaN : dispo }));
    if (!liste.length) return toastError('Reprise impossible', 'Les lignes du fichier n\'ont pas été gardées.');
    document.getElementById('scan-lot-resultat')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    lancerAnalyseLot({ nom: a.nom, liste, options: a.options || {}, avecKeepa: a.options?.keepa !== false, avecBB: !!a.options?.bb, reprise: true });
}
async function exporterAnalyse(id) { if (await ouvrirAnalyse(id, false)) exporterLot(); }
async function epinglerAnalyse(id, val) {
    const { error } = await sb.from('analyses_fichier').update({ epingle: !!val }).eq('id', id);
    if (error) return toastError('Non enregistré', error.message);
    await chargerAnalyses(); displayAnalysesFichiers();
    elaguerAnalyses().then(chargerAnalyses).then(displayAnalysesFichiers).catch(() => {});
}
async function supprimerAnalyse(id) {
    const a = analysesFichiers.find(x => x.id === id);
    if (!confirm(`Supprimer l'analyse « ${a?.nom || id} » ? Les résultats seront perdus.`)) return;
    const { error } = await sb.from('analyses_fichier').delete().eq('id', id);
    if (error) return toastError('Non supprimée', error.message);
    if (analyseCourante?.id === id && !lotEnCours) { analyseCourante = null; lotResultats = []; document.getElementById('scan-lot-resultat').innerHTML = ''; const e = document.getElementById('scan-lot-etat'); if (e) e.textContent = ''; }
    await chargerAnalyses(); displayAnalysesFichiers();
}

// ───────── Affichage de la page ─────────
const LIB_STATUT_ANALYSE = { en_cours: 'En cours', phase_keepa: 'Ventes Keepa en cours', terminee: 'Terminée', interrompue: 'Interrompue' };
async function displayAnalysesFichiers() {
    const liste = document.getElementById('analyses-liste'), bilan = document.getElementById('analyses-bilan');
    if (!liste || !bilan) return;
    if (!analysesFichiers.length && !analysesTableAbsente) await chargerAnalyses();
    if (analysesTableAbsente) { bilan.innerHTML = ''; liste.innerHTML = '<div class="retours-aide" style="display:block;">Pour garder vos analyses, exécutez <strong>migration-analyses-fichier.sql</strong> dans Supabase (SQL Editor), puis rechargez la page. L\'analyse fonctionne sans, mais rien n\'est sauvegardé.</div>'; return; }
    const eur = (n) => fmtEur(n || 0), date = (d) => new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const der = analysesFichiers[0];
    bilan.innerHTML = `<div class="retours-bilan">
        <div><span>Analyses gardées</span><strong>${analysesFichiers.length}</strong><small>les ${MAX_ANALYSES} dernières, plus celles épinglées</small></div>
        <div><span>Dernière analyse</span><strong style="font-size:16px;">${der ? escapeHtml(der.nom.slice(0, 28)) : '–'}</strong><small>${der ? date(der.created_at) : 'aucune pour l\'instant'}</small></div>
        <div><span>Produits rentables</span><strong class="pos">${der?.resume?.ok ?? '–'}</strong><small>${der?.resume?.alerte != null ? der.resume.alerte + ' à surveiller · sur ' + der.nb_lignes + ' lignes' : ''}</small></div>
        <div><span>Bénéfice potentiel / mois</span><strong class="pos">${der?.resume?.potentiel != null ? eur(der.resume.potentiel) : '–'}</strong><small>à votre part du marché</small></div></div>`;
    if (!analysesFichiers.length) { liste.innerHTML = '<div class="empty-state"><h3>Aucune analyse gardée</h3><p class="kpi-sous">Déposez un fichier ci-dessus : chaque analyse est sauvegardée au fur et à mesure.</p></div>'; return; }
    liste.innerHTML = analysesFichiers.map(a => {
        const st = statutAnalyse(a), pill = st === 'terminee' ? 'pill-ok' : st === 'interrompue' ? 'pill-warn' : 'pill-info';
        const ouverte = analyseCourante?.id === a.id, tourne = lotEnCours && ouverte;
        const r = a.resume || {};
        return `<div class="analyse-carte${ouverte ? ' ouverte' : ''}">
            <div class="analyse-tete"><div><strong>${a.epingle ? '📌 ' : ''}${escapeHtml(a.nom)}</strong><div class="sous-prix">${date(a.created_at)} · ${PAYS_LOT_LIB[a.options?.pays]?.[0] || 'France'} · ${({ marge: 'marge ≥ ' + (a.options?.margeMin ?? 15) + ' %', les2: 'ROI ≥ ' + (a.options?.roiMin ?? 30) + ' % et marge ≥ ' + (a.options?.margeMin ?? 15) + ' %' })[a.options?.critere] || 'ROI ≥ ' + (a.options?.roiMin ?? 30) + ' %'} · ${a.nb_lignes} lignes${st !== 'terminee' ? ` · ${a.nb_faites} analysées` : ''}</div></div>
                <span class="pill ${pill}">${LIB_STATUT_ANALYSE[st] || st}</span></div>
            <div class="analyse-chiffres">${r.ok != null ? `✅ <strong>${r.ok}</strong> rentables · ⚠️ ${r.alerte || 0} à surveiller · ${r.trouves || 0} trouvés sur Amazon${r.potentiel ? ` · ≈ <strong>${eur(r.potentiel)}</strong> / mois` : ''}` : '<span class="sous-prix">Pas encore de résultat chiffré</span>'}</div>
            <div class="suivi-btns">
                <button type="button" class="btn-suivi" onclick="ouvrirAnalyse(${a.id})">${ouverte && !tourne ? 'Actualiser' : 'Ouvrir'}</button>
                ${st !== 'terminee' && !tourne ? `<button type="button" class="btn-suivi" onclick="reprendreAnalyse(${a.id})" title="Continue là où l'analyse s'est arrêtée, sans refaire les lignes déjà faites">Reprendre</button>` : ''}
                <button type="button" class="btn-suivi" onclick="exporterAnalyse(${a.id})">Exporter Excel</button>
                <button type="button" class="btn-suivi" onclick="epinglerAnalyse(${a.id}, ${!a.epingle})" title="Une analyse épinglée n'est jamais effacée automatiquement">${a.epingle ? 'Désépingler' : 'Épingler'}</button>
                <button type="button" class="btn-suivi" onclick="supprimerAnalyse(${a.id})">Supprimer</button></div></div>`;
    }).join('');
}

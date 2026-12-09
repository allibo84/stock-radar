// Gestion de l'authentification
let currentUser = null;
let isAdmin = false;
let viewingUserId = null; // null = admin voit tout, sinon = user_id ciblé
let allUsers = [];

// Auto-créer le profil si absent
async function ensureUserProfile() {
    if (!currentUser) return;
    try {
        const { data } = await sb.from('user_profiles').select('id').eq('user_id', currentUser.id).maybeSingle();
        if (!data) {
            await sb.from('user_profiles').insert({ user_id: currentUser.id, email: currentUser.email });
        }
    } catch (e) { console.warn('Profil auto:', e); }
}

async function checkAuth() {
    try {
        const { data: { session }, error } = await sb.auth.getSession();
        if (error) { showLogin(); return; }
        if (session) {
            currentUser = session.user;
            if (!(await mfaOk())) return;
            await checkIfAdmin();
            showApp();
        } else {
            showLogin();
        }
    } catch (e) { console.error('Erreur checkAuth:', e); showLogin(); }
}

async function checkIfAdmin() {
    if (!currentUser) { isAdmin = false; return; }
    try {
        const { data, error } = await sb.from('app_admins').select('user_id').eq('user_id', currentUser.id);
        if (error) { isAdmin = false; return; }
        // Vérifier explicitement que notre user_id est dans les résultats
        isAdmin = Array.isArray(data) && data.some(row => row.user_id === currentUser.id);
        console.log('Admin check:', currentUser.email, '→', isAdmin);
    } catch (e) { isAdmin = false; }
}

// Charger la liste des utilisateurs (admin)
async function loadUsersList() {
    if (!isAdmin) return;
    try {
        const { data: profiles } = await sb.from('user_profiles').select('*');
        if (profiles && profiles.length) {
            allUsers = profiles.map(p => ({
                user_id: p.user_id,
                email: p.email || p.user_id.substring(0, 8) + '...',
                isMe: p.user_id === currentUser.id
            }));
        } else {
            // Fallback : récupérer les user_id distincts depuis les tables
            const { data: prodUsers } = await sb.from('produits').select('user_id');
            const ids = new Set();
            (prodUsers || []).forEach(r => { if (r.user_id) ids.add(r.user_id); });
            
            const { data: admins } = await sb.from('app_admins').select('user_id, email');
            const adminMap = {};
            (admins || []).forEach(a => { adminMap[a.user_id] = a.email; });
            
            allUsers = [...ids].map(uid => ({
                user_id: uid,
                email: adminMap[uid] || uid.substring(0, 8) + '...',
                isMe: uid === currentUser.id
            }));
        }
        displayUserSwitcher();
    } catch (e) { console.warn('Erreur chargement users:', e); }
}

function displayUserSwitcher() {
    const container = document.getElementById('admin-switcher');
    if (!container || !isAdmin) return;
    container.style.display = 'flex';
    
    const myProfile = allUsers.find(u => u.isMe);
    const myEmail = myProfile ? myProfile.email : currentUser.email;
    const others = allUsers.filter(u => !u.isMe);
    
    let html = '<select id="user-switch-select" onchange="switchViewUser(this.value)" style="padding:6px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.3);background:rgba(255,255,255,0.1);color:white;font-size:13px;max-width:280px;">';
    html += `<option value="${currentUser.id}" ${!viewingUserId || viewingUserId === currentUser.id ? 'selected' : ''}>📌 ${escapeHtml(myEmail)}</option>`;

    others.forEach(u => {
        const selected = viewingUserId === u.user_id ? 'selected' : '';
        html += `<option value="${u.user_id}" ${selected}>👤 ${escapeHtml(u.email)}</option>`;
    });
    
    if (others.length > 0) {
        html += `<option value="" ${!viewingUserId ? 'selected' : ''}>👁️ Tous les comptes (${allUsers.length})</option>`;
    }
    
    html += '</select>';
    container.innerHTML = html;
}

async function switchViewUser(userId) {
    viewingUserId = userId || null;
    const indicator = document.getElementById('viewing-indicator');
    if (indicator) {
        if (viewingUserId && viewingUserId !== currentUser.id) {
            const u = allUsers.find(x => x.user_id === viewingUserId);
            indicator.textContent = '👁️ ' + (u ? u.email : '...');
            indicator.style.display = 'inline-block';
        } else if (!viewingUserId) {
            indicator.textContent = '👁️ Tous';
            indicator.style.display = 'inline-block';
        } else {
            indicator.style.display = 'none';
        }
    }
    await loadAllData();
}

// Filtre user_id pour les requêtes
function getUserFilter() {
    if (isAdmin && !viewingUserId) return null; // admin voit tout
    if (isAdmin && viewingUserId) return viewingUserId;
    return currentUser?.id || null;
}

// Retourne le user_id à utiliser pour les ÉCRITURES (insert/update/delete)
// En mode admin qui consulte un autre compte → écrit sur ce compte
// En mode admin "Tous" → écrit sur son propre compte
// En mode utilisateur normal → écrit sur son propre compte
// Compte Amazon (API) du compte Stock Radar affiché : ses fonctions serveur utilisent ses propres identifiants
const COMPTES_AMAZON = { 'cf065991-4f0f-43f4-b42c-7be41daac896': 'izzie' };
function compteAmazon() { return COMPTES_AMAZON[(typeof getUserFilter === 'function' && getUserFilter()) || currentUser?.id] || 'ab84'; }
function getEffectiveUserId() {
    if (isAdmin && viewingUserId && viewingUserId !== currentUser?.id) return viewingUserId;
    return currentUser?.id || null;
}

function showLogin() {
    document.getElementById('mfa-box')?.remove();
    document.querySelector('#login-container .login-box')?.style.removeProperty('display');
    document.getElementById('app-container').style.display = 'none';
    document.getElementById('login-container').style.display = 'flex';
}

function showApp() {
    document.getElementById('login-container').style.display = 'none';
    document.getElementById('app-container').style.display = 'flex';
    document.getElementById('app-container').style.flexDirection = 'column';
    document.getElementById('app-container').style.minHeight = '100vh';
    if (currentUser?.email) {
        document.getElementById('user-email').textContent = currentUser.email;
    }
    
    // Admin : afficher badge + sélecteur / Non-admin : cacher
    const badge = document.getElementById('admin-badge');
    const switcher = document.getElementById('admin-switcher');
    const indicator = document.getElementById('viewing-indicator');
    
    if (isAdmin) {
        if (badge) badge.style.display = 'inline-block';
        if (switcher) switcher.style.display = 'flex';
        if (viewingUserId === null) viewingUserId = currentUser.id;
        loadUsersList();
    } else {
        if (badge) badge.style.display = 'none';
        if (switcher) switcher.style.display = 'none';
        if (indicator) indicator.style.display = 'none';
        viewingUserId = currentUser.id; // user normal voit seulement ses données
    }
    loadAllData();
}

document.getElementById('login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;
    const errorDiv = document.getElementById('login-error');
    errorDiv.style.display = 'none';
    
    if (!email || !password) {
        errorDiv.textContent = '❌ Veuillez remplir tous les champs';
        errorDiv.style.display = 'block';
        return;
    }
    
    try {
        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
        currentUser = data.user;
        viewingUserId = null;
        if (!(await mfaOk())) return;
        await checkIfAdmin();
        // Créer/mettre à jour le profil utilisateur
        await ensureUserProfile();
        showApp();
    } catch (error) {
        let message = 'Email ou mot de passe incorrect';
        if (error.message) {
            if (error.message.includes('Invalid login')) message = 'Email ou mot de passe incorrect';
            else if (error.message.includes('Email not confirmed')) message = 'Veuillez confirmer votre email';
            else if (error.message.includes('network')) message = 'Erreur réseau, vérifiez votre connexion';
            else message = error.message;
        }
        errorDiv.textContent = '❌ ' + message;
        errorDiv.style.display = 'block';
    }
});

async function logout() {
    if (await srConfirm('Se déconnecter de Stock Radar ?', 'Déconnexion')) {
        try { await sb.auth.signOut(); } catch (e) {}
        currentUser = null;
        isAdmin = false;
        viewingUserId = null;
        allUsers = [];
        showLogin();
    }
}

// ═══════ Double authentification (code à 6 chiffres d'une appli : Google Authenticator, Microsoft Authenticator…) ═══════
// Obligatoire pour tous les comptes : sans code valide, Stock Radar ne s'ouvre pas.
// Appareil de confiance : le code n'est redemandé qu'une fois tous les 30 jours sur le même appareil
const MFA_JOURS = 30;
function mfaConfiance(uid) {
    try { const x = JSON.parse(localStorage.getItem('sr-mfa-confiance') || '{}'); return x.uid === uid && Number(x.jusqua) > Date.now(); } catch (e) { return false; }
}
function mfaRetenir(uid) { try { localStorage.setItem('sr-mfa-confiance', JSON.stringify({ uid, jusqua: Date.now() + MFA_JOURS * 864e5 })); } catch (e) {} }
async function mfaOk() {
    try {
        const { data: f } = await sb.auth.mfa.listFactors();
        const verifie = (f?.totp || []).some(x => x.status === 'verified');
        if (verifie && currentUser && mfaConfiance(currentUser.id)) return true;
        const totp = (f?.totp || []).find(x => x.status === 'verified');
        if (totp) afficherMfaCode(totp.id); else await afficherMfaInscription();
    } catch (e) { console.error('Double authentification :', e); afficherMfaErreur(e.message || String(e)); }
    return false;
}
function boiteMfa(html) {
    const c = document.getElementById('login-container');
    document.getElementById('app-container').style.display = 'none';
    c.style.display = 'flex';
    c.querySelector('.login-box').style.display = 'none';
    document.getElementById('mfa-box')?.remove();
    const b = document.createElement('div');
    b.className = 'login-box'; b.id = 'mfa-box';
    b.innerHTML = `<img src="logo.png" alt="Stock Radar" class="login-logo">${html}
        <p style="margin:18px 0 0;font-size:12.5px;"><a href="#" onclick="event.preventDefault();annulerMfa()">Se déconnecter</a></p>`;
    c.appendChild(b);
    setTimeout(() => b.querySelector('input')?.focus(), 50);
    return b;
}
function afficherMfaErreur(m) { boiteMfa(`<h2>Double authentification</h2><div class="login-error" style="display:block;">❌ ${escapeHtml(m)}</div>`); }
async function annulerMfa() { try { await sb.auth.signOut(); } catch (e) {} currentUser = null; showLogin(); }
function champCode(id) { return `<input type="text" id="${id}" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="Code à 6 chiffres" required style="text-align:center;font-size:22px;letter-spacing:6px;">`; }
function afficherMfaCode(factorId) {
    const b = boiteMfa(`<h2>Code de sécurité</h2><p>Ouvrez votre application d'authentification et tapez le code « Stock Radar ». Il ne sera plus demandé sur cet appareil pendant ${MFA_JOURS} jours.</p>
        <div class="login-error" id="mfa-err"></div><form class="login-form" id="mfa-form">${champCode('mfa-code')}<button type="submit">Valider</button></form>`);
    b.querySelector('#mfa-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        await validerMfa(factorId, b.querySelector('#mfa-code').value);
    });
}
async function afficherMfaInscription() {
    // Une inscription restée à moitié (QR jamais validé) bloque la suivante : on la supprime
    const { data: f } = await sb.auth.mfa.listFactors();
    for (const x of (f?.all || []).filter(x => x.status !== 'verified')) { try { await sb.auth.mfa.unenroll({ factorId: x.id }); } catch (e) {} }
    const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Stock Radar ' + new Date().toISOString().slice(0, 10) });
    if (error) throw error;
    const b = boiteMfa(`<h2>Activez la double authentification</h2>
        <p style="margin-bottom:12px;">Pour protéger vos données et celles d'Amazon, Stock Radar demande maintenant un code en plus du mot de passe.</p>
        <ol style="text-align:left;font-size:13.5px;line-height:1.5;margin:0 0 12px;padding-left:20px;">
            <li>Installez <strong>Google Authenticator</strong> ou <strong>Microsoft Authenticator</strong> sur votre téléphone.</li>
            <li>Dans l'appli, appuyez sur <strong>+</strong> puis <strong>Scanner un code QR</strong>.</li>
            <li>Tapez le code à 6 chiffres qui s'affiche.</li></ol>
        <img src="${data.totp.qr_code}" alt="Code QR à scanner" style="width:190px;height:190px;background:#fff;padding:8px;border-radius:10px;">
        <details style="font-size:12px;margin:6px 0 12px;"><summary style="cursor:pointer;">Impossible de scanner ? Clé à saisir</summary><code style="word-break:break-all;user-select:all;">${escapeHtml(data.totp.secret)}</code></details>
        <div class="login-error" id="mfa-err"></div><form class="login-form" id="mfa-form">${champCode('mfa-code')}<button type="submit">Activer</button></form>`);
    b.querySelector('#mfa-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        await validerMfa(data.id, b.querySelector('#mfa-code').value, true);
    });
}
async function validerMfa(factorId, code, inscription) {
    const err = document.getElementById('mfa-err');
    code = String(code || '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) { err.textContent = '❌ Le code fait 6 chiffres'; err.style.display = 'block'; return; }
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) { err.textContent = '❌ Code incorrect ou expiré, réessayez'; err.style.display = 'block'; document.getElementById('mfa-code').select(); return; }
    const { data: { session } } = await sb.auth.getSession();
    currentUser = session?.user || currentUser;
    if (currentUser) mfaRetenir(currentUser.id);
    document.getElementById('mfa-box')?.remove();
    document.querySelector('#login-container .login-box')?.style.removeProperty('display');
    await checkIfAdmin();
    await ensureUserProfile();
    showApp();
    if (inscription && typeof toastSuccess === 'function') toastSuccess('Double authentification activée', "Gardez l'appli sur votre téléphone : le code sera demandé à chaque connexion.");
}

checkAuth();

sb.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_IN' && session) { currentUser = session.user; }
    else if (event === 'SIGNED_OUT') { currentUser = null; isAdmin = false; viewingUserId = null; showLogin(); }
});

/**
 * Pantalla «Mi perfil» de WE ANIME.
 * Reutiliza la API de perfil ya existente: /api/auth/me, PATCH /api/me,
 * POST|DELETE /api/me/avatar y POST /api/owner/activate.
 */

const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

const state = { user: null };
const el = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );
}

function avatarMarkup(user) {
  if (user?.avatarUrl) {
    return `<img src="${escapeHtml(user.avatarUrl)}" alt="Foto de perfil de ${escapeHtml(
      user.displayName
    )}">`;
  }
  const initials = String(user?.displayName ?? 'WE').trim().slice(0, 2).toUpperCase() || 'WE';
  return `<span class="perfil-initials">${escapeHtml(initials)}</span>`;
}

function badgeMarkup(user) {
  const badges = [];
  if (user?.isFounder) badges.push('<span class="badge badge-founder">FOUNDER / CEO</span>');
  if (user?.isAdmin) badges.push('<span class="badge badge-admin">ADMIN</span>');
  else if (user?.role === 'moderator') badges.push('<span class="badge badge-mod">MODERADOR</span>');
  if (!badges.length) badges.push('<span class="badge badge-muted">MIEMBRO</span>');
  return badges.join(' ');
}

function roleLabel(user) {
  if (user?.isFounder) return 'FOUNDER / CEO';
  if (user?.isAdmin) return 'Administrador';
  if (user?.role === 'moderator') return 'Moderador';
  return 'Miembro';
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('es', { year: 'numeric', month: 'long', day: 'numeric' });
}

function setMessage(text = '', kind = '') {
  const box = el('profileMessage');
  if (!box) return;
  box.textContent = text || '';
  box.className = `auth-message${text && kind ? ` ${kind}` : ''}`;
  box.hidden = !text;
}

async function request(path, { method = 'GET', body, headers } = {}) {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(headers ?? {}) },
    body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.message || `No se pudo completar la acción (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

const sendJson = (path, method, payload) =>
  request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });

function renderPreview() {
  const name = el('displayName').value.trim();
  const bio = el('bio').value.trim();
  el('bioCount').textContent = String(el('bio').value.length);
  el('previewSection').hidden = !name;
  if (!name) return;
  el('previewAvatar').innerHTML = avatarMarkup({ ...state.user, displayName: name });
  el('previewName').textContent = name;
  el('previewBio').textContent = bio || 'Sin biografía todavía.';
}

function render() {
  const user = state.user;
  if (!user) return;
  el('loadingState').hidden = true;
  el('gateState').hidden = true;
  el('profileCard').hidden = false;

  el('avatarHolder').innerHTML = avatarMarkup(user);
  el('profileName').textContent = user.displayName || 'Sin nombre';
  el('profileBadges').innerHTML = badgeMarkup(user);
  el('profileEmail').textContent = user.email || '';
  el('profileMeta').textContent = user.bio ? '' : 'Añade una biografía para presentarte.';

  el('displayName').value = user.displayName || '';
  el('bio').value = user.bio || '';
  el('avatarRemoveBtn').disabled = !user.avatarUrl;
  el('avatarStatus').textContent = user.avatarUrl
    ? 'Foto guardada en el servidor.'
    : 'Usas el avatar predeterminado.';
  el('ownerPanel').hidden = !user.founderPending;

  el('accountRole').textContent = roleLabel(user);
  el('accountProvider').textContent =
    user.provider === 'google' ? 'Google' : 'Correo y contraseña';
  el('accountSince').textContent = formatDate(user.createdAt);
  el('panelLink').hidden = !(user.isAdmin || user.isFounder || user.role === 'moderator');

  renderPreview();
}

async function loadFavorites() {
  try {
    const data = await request('/me/favorites');
    const items = Array.isArray(data?.items) ? data.items : [];
    el('accountFavorites').textContent = String(items.length);
  } catch {
    el('accountFavorites').textContent = '—';
  }
}

async function load() {
  try {
    const data = await request('/auth/me');
    state.user = data?.user ?? null;
  } catch {
    state.user = null;
  }
  if (!state.user) {
    el('loadingState').hidden = true;
    el('gateState').hidden = false;
    return;
  }
  render();
  loadFavorites();
}

async function saveProfile(event) {
  event.preventDefault();
  const button = el('saveBtn');
  button.disabled = true;
  setMessage('Guardando…');
  try {
    const data = await sendJson('/me', 'PATCH', {
      displayName: el('displayName').value.trim(),
      bio: el('bio').value.trim(),
    });
    state.user = data.user;
    render();
    setMessage('Perfil actualizado y guardado.', 'ok');
  } catch (error) {
    setMessage(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function uploadAvatar(file) {
  if (!file) return;
  if (!AVATAR_TYPES.includes(file.type)) {
    setMessage('Usa una imagen PNG, JPG o WebP.', 'error');
    return;
  }
  if (file.size > MAX_AVATAR_BYTES) {
    setMessage('La imagen supera 2 MB. Elige una más ligera.', 'error');
    return;
  }
  el('avatarStatus').textContent = 'Subiendo foto…';
  try {
    const data = await request('/me/avatar', {
      method: 'POST',
      headers: { 'Content-Type': file.type },
      body: file,
    });
    state.user = data.user;
    render();
    setMessage('Foto actualizada.', 'ok');
  } catch (error) {
    setMessage(error.message, 'error');
    el('avatarStatus').textContent = '';
  }
}

async function removeAvatar() {
  el('avatarStatus').textContent = 'Quitando foto…';
  try {
    const data = await request('/me/avatar', { method: 'DELETE' });
    state.user = data.user;
    render();
    setMessage('Foto eliminada. Usas el avatar predeterminado.', 'ok');
  } catch (error) {
    setMessage(error.message, 'error');
    el('avatarStatus').textContent = '';
  }
}

async function activateOwner() {
  const button = el('ownerActivateBtn');
  button.disabled = true;
  setMessage('Verificando la clave de activación…');
  try {
    const data = await sendJson('/owner/activate', 'POST', { key: el('ownerKey').value.trim() });
    state.user = data.user;
    el('ownerKey').value = '';
    render();
    setMessage('Insignia FOUNDER / CEO activada.', 'ok');
  } catch (error) {
    setMessage(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function logout() {
  try {
    await sendJson('/auth/logout', 'POST');
  } catch {
    /* la sesión se limpia igualmente en el navegador */
  }
  window.location.href = '/';
}

function bindEvents() {
  el('profileForm').addEventListener('submit', saveProfile);
  el('displayName').addEventListener('input', renderPreview);
  el('bio').addEventListener('input', renderPreview);
  el('avatarRemoveBtn').addEventListener('click', removeAvatar);
  el('ownerActivateBtn').addEventListener('click', activateOwner);
  el('logoutBtn').addEventListener('click', logout);
  el('avatarInput').addEventListener('change', (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    uploadAvatar(file);
  });
}

bindEvents();
load();

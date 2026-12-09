const API = '/api';
const FAVORITES_KEY = 'we-anime:favorites';
const PAGE_SIZE = 24;

const state = {
  q: '',
  genre: 'todos',
  sort: 'title',
  offset: 0,
  total: 0,
  items: [],
  featured: null,
  detail: null,
  loading: false,
  user: null,
  favorites: {},
  authMode: 'login',
  progress: {},
  continueItems: [],
  player: null,
};

const el = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

async function apiFetch(path) {
  const response = await fetch(`${API}${path}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    let message = `Error ${response.status}`;
    try {
      const body = await response.json();
      if (body?.message) message = body.message;
    } catch {
      /* respuesta sin JSON */
    }
    throw new Error(message);
  }
  return response.json();
}

/* ---------- Cuenta y sesión ---------- */

async function apiSend(path, method, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    /* respuesta sin JSON */
  }
  if (!response.ok) throw new Error(data?.message || `Error ${response.status}`);
  return data;
}

function setAuthMessage(text, kind = 'info') {
  const box = el('authMessage');
  if (!box) return;
  box.textContent = text || '';
  box.className = `auth-message${text ? ` ${kind}` : ''}`;
  box.hidden = !text;
}

function renderAuth() {
  const area = el('authArea');
  if (!area) return;
  if (state.user) {
    const staff = Boolean(state.user.isAdmin || state.user.isFounder || state.user.role === 'moderator');
    area.innerHTML = `
      ${staff ? '<a class="btn btn-ghost btn-sm" href="/admin.html">Panel</a>' : ''}
      <button class="user-chip" id="profileBtn" type="button" title="${escapeHtml(state.user.email)}">
        ${avatarMarkup(state.user)}
        <span class="user-name">${escapeHtml(state.user.displayName)}</span>
        ${badgeMarkup(state.user)}
      </button>
      <button class="btn btn-ghost btn-sm" id="logoutBtn" type="button">Salir</button>`;
    el('logoutBtn').addEventListener('click', logout);
    el('profileBtn').addEventListener('click', openProfile);
  } else {
    area.innerHTML =
      '<button class="btn btn-primary btn-sm" id="openAuthBtn" type="button">Entrar</button>';
    el('openAuthBtn').addEventListener('click', () => openAuth('login'));
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isLogin = mode === 'login';
  el('authTitle').textContent = isLogin ? 'Entrar en WE ANIME' : 'Crear tu cuenta';
  el('authSubmit').textContent = isLogin ? 'Entrar' : 'Crear cuenta';
  el('authLoginTab').classList.toggle('active', isLogin);
  el('authRegisterTab').classList.toggle('active', !isLogin);
  el('authLoginTab').setAttribute('aria-selected', String(isLogin));
  el('authRegisterTab').setAttribute('aria-selected', String(!isLogin));
  el('displayNameField').hidden = isLogin;
  el('authPassword').setAttribute('autocomplete', isLogin ? 'current-password' : 'new-password');
  setAuthMessage('');
}

function openAuth(mode = 'login') {
  const dialog = el('authDialog');
  setAuthMode(mode);
  if (!dialog.open) dialog.showModal();
  el('authEmail').focus();
}

async function submitAuth(event) {
  event.preventDefault();
  const isLogin = state.authMode === 'login';
  const email = el('authEmail').value.trim();
  const password = el('authPassword').value;
  const displayName = el('authName').value.trim();
  const submit = el('authSubmit');

  if (!email || password.length < 8) {
    setAuthMessage('Escribe tu correo y una contraseña de al menos 8 caracteres.', 'error');
    return;
  }

  submit.disabled = true;
  setAuthMessage(isLogin ? 'Entrando…' : 'Creando tu cuenta…');
  try {
    await apiSend(
      `/auth/${isLogin ? 'login' : 'register'}`,
      'POST',
      isLogin ? { email, password } : { email, password, displayName }
    );
    await mergeLocalFavorites();
    await loadSession();
    el('authForm').reset();
    el('authDialog').close();
  } catch (error) {
    setAuthMessage(error.message, 'error');
  } finally {
    submit.disabled = false;
  }
}

/* ---------- Foto, insignia y perfil ---------- */

function avatarMarkup(user, size = 'sm') {
  const name = escapeHtml(user.displayName || 'Fan');
  const initial = escapeHtml((user.displayName || '?').trim().charAt(0).toUpperCase() || '?');
  if (user.avatarUrl) {
    return `<img class="avatar avatar-${size}" src="${escapeHtml(user.avatarUrl)}" alt="Foto de ${name}">`;
  }
  return `<span class="avatar avatar-${size} avatar-fallback" aria-hidden="true">${initial}</span>`;
}

function badgeMarkup(user) {
  if (user.isFounder) return '<span class="badge badge-founder">FOUNDER / CEO</span>';
  if (user.role === 'moderator') return '<span class="badge badge-staff">MODERADOR</span>';
  if (user.role === 'admin') return '<span class="badge badge-staff">ADMIN</span>';
  return '';
}

async function loadProviders() {
  const button = el('googleBtn');
  const hint = el('googleHint');
  if (!button) return;
  let providers = { google: false };
  try {
    providers = await apiFetch('/auth/providers');
  } catch {
    /* proveedores no disponibles */
  }
  if (providers && providers.google) {
    button.disabled = false;
    button.addEventListener('click', () => {
      window.location.href = '/api/auth/google/start?next=/'; 
    });
  } else {
    button.disabled = true;
    if (hint) {
      hint.hidden = false;
      hint.textContent =
        'Google se activará cuando el servidor tenga GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET. Mientras tanto puedes entrar con tu correo.';
    }
  }
}

function handleOAuthReturn() {
  const params = new URLSearchParams(window.location.search);
  const result = params.get('google');
  if (!result) return;
  const reason = params.get('reason');
  const reasons = {
    not_configured: 'El acceso con Google no está configurado en el servidor.',
    verification_failed: 'No pudimos verificar tu correo de Google. Intenta de nuevo.',
    cancelled: 'Cancelaste el acceso con Google.',
    exchange_failed: 'Google no completó el inicio de sesión. Intenta de nuevo.',
    unavailable: 'No pudimos contactar a Google en este momento.',
    state_mismatch: 'La solicitud de Google caducó. Intenta de nuevo.',
  };
  params.delete('google');
  params.delete('reason');
  const query = params.toString();
  window.history.replaceState(
    {},
    '',
    `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
  );
  if (result === 'error') {
    openAuth('login');
    setAuthMessage(reasons[reason] || 'No se pudo completar el acceso con Google.', 'error');
  }
}

function setProfileMessage(text, kind = 'info') {
  const box = el('profileMessage');
  if (!box) return;
  box.textContent = text || '';
  box.className = `auth-message${text ? ` ${kind}` : ''}`;
  box.hidden = !text;
}

function renderProfile(user) {
  if (!user) return;
  const holder = el('profileAvatar');
  if (holder) holder.innerHTML = avatarMarkup(user, 'lg');
  el('profileName').textContent = user.displayName;
  el('profileEmail').textContent = user.email;
  el('profileBadges').innerHTML =
    badgeMarkup(user) || '<span class="badge badge-muted">MIEMBRO</span>';
  el('profileDisplayName').value = user.displayName || '';
  el('profileBio').value = user.bio || '';
  el('avatarRemoveBtn').disabled = !user.avatarUrl;
  el('ownerPanel').hidden = !user.founderPending;
  el('avatarStatus').textContent =
    user.provider === 'google' ? 'Cuenta vinculada con Google' : '';
  setProfileMessage('');
}

function openProfile() {
  if (!state.user) return;
  renderProfile(state.user);
  const dialog = el('profileDialog');
  if (dialog && !dialog.open) dialog.showModal();
}

async function saveProfile(event) {
  event.preventDefault();
  const button = el('profileSaveBtn');
  button.disabled = true;
  setProfileMessage('Guardando…');
  try {
    const data = await apiSend('/me', 'PATCH', {
      displayName: el('profileDisplayName').value.trim(),
      bio: el('profileBio').value.trim(),
    });
    state.user = data.user;
    renderAuth();
    renderProfile(state.user);
    setProfileMessage('Perfil actualizado.', 'ok');
  } catch (error) {
    setProfileMessage(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function uploadAvatar(file) {
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    setProfileMessage('Usa una imagen PNG, JPG o WebP.', 'error');
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    setProfileMessage('La imagen supera 2 MB. Elige una más ligera.', 'error');
    return;
  }
  el('avatarStatus').textContent = 'Subiendo foto…';
  try {
    const response = await fetch('/api/me/avatar', {
      method: 'POST',
      headers: { 'Content-Type': file.type },
      body: file,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data?.message || `Error ${response.status}`);
    state.user = data.user;
    renderAuth();
    renderProfile(state.user);
    setProfileMessage('Foto actualizada.', 'ok');
  } catch (error) {
    setProfileMessage(error.message, 'error');
    el('avatarStatus').textContent = '';
  }
}

async function removeAvatar() {
  el('avatarStatus').textContent = 'Quitando foto…';
  try {
    const data = await apiSend('/me/avatar', 'DELETE');
    state.user = data.user;
    renderAuth();
    renderProfile(state.user);
    setProfileMessage('Foto eliminada. Usas el avatar predeterminado.', 'ok');
  } catch (error) {
    setProfileMessage(error.message, 'error');
    el('avatarStatus').textContent = '';
  }
}

async function activateOwner() {
  const button = el('ownerActivateBtn');
  button.disabled = true;
  setProfileMessage('Verificando tu correo autorizado…');
  try {
    const data = await apiSend('/owner/activate', 'POST');
    state.user = data.user;
    renderAuth();
    renderProfile(state.user);
    setProfileMessage('Insignia FOUNDER / CEO activada.', 'ok');
  } catch (error) {
    setProfileMessage(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function mergeLocalFavorites() {
  const slugs = Object.keys(readLocalFavorites());
  if (!slugs.length) return;
  try {
    await apiSend('/me/favorites/sync', 'POST', { slugs });
  } catch {
    /* si falla, los favoritos locales siguen en el navegador */
  }
}

async function logout() {
  try {
    await apiSend('/auth/logout', 'POST');
  } catch {
    /* la sesión local se limpia igualmente */
  }
  state.user = null;
  renderAuth();
  await loadFavorites();
  await loadProgress();
}

/* ---------- Favoritos (servidor si hay sesión, si no este navegador) ---------- */

function readLocalFavorites() {
  try {
    const raw = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function cacheFavorites(favorites) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  } catch {
    /* almacenamiento no disponible */
  }
}

async function loadSession() {
  try {
    const data = await apiFetch('/auth/me');
    state.user = data.user;
  } catch {
    state.user = null;
  }
  renderAuth();
  await loadFavorites();
  await loadProgress();
}

async function loadFavorites() {
  if (state.user) {
    try {
      const { items } = await apiFetch('/me/favorites');
      state.favorites = Object.fromEntries(items.map((item) => [item.slug, item]));
      cacheFavorites(state.favorites);
    } catch {
      state.favorites = readLocalFavorites();
    }
  } else {
    state.favorites = readLocalFavorites();
  }
  renderFavorites();
  updateFavoriteButton();
}

/* ---------- Progreso y reproductor ---------- */

async function loadProgress() {
  if (!state.user) {
    state.continueItems = [];
    state.progress = {};
    renderContinue();
    return;
  }
  try {
    const { items } = await apiFetch('/me/progress');
    state.continueItems = items;
    for (const item of items) {
      state.progress[item.episodeId] = {
        positionSeconds: item.positionSeconds,
        durationSeconds: item.durationSeconds,
        completed: Boolean(item.completed),
      };
    }
  } catch {
    state.continueItems = [];
  }
  renderContinue();
  markWatchedBadges();
}

function renderContinue() {
  const grid = el('continueGrid');
  if (!grid) return;
  const items = state.continueItems;
  grid.innerHTML = items
    .map((item) => {
      const percent = item.durationSeconds
        ? Math.min(100, Math.round((item.positionSeconds / item.durationSeconds) * 100))
        : 0;
      const next = item.completed ? item.nextEpisode : null;
      const target = next
        ? {
            id: next.id,
            number: next.number,
            title: next.title,
            seasonNumber: next.seasonNumber,
            videoUrl: next.videoUrl,
          }
        : {
            id: item.episodeId,
            number: item.episodeNumber,
            title: item.episodeTitle,
            seasonNumber: item.seasonNumber,
            videoUrl: item.videoUrl,
          };
      const label = next
        ? `Visto el ep. ${item.episodeNumber} · sigue con el ep. ${next.number}`
        : item.completed
          ? `Visto el ep. ${item.episodeNumber} · sin más episodios`
          : `T${item.seasonNumber} · Episodio ${item.episodeNumber}`;
      const status = item.completed
        ? next
          ? `Siguiente: ${escapeHtml(next.title)}`
          : 'Serie al día'
        : `${percent}% visto`;
      return `
      <article class="card continue-card" data-slug="${escapeHtml(item.anime.slug)}"
               data-anime-title="${escapeHtml(item.anime.title)}"
               data-episode-id="${target.id}"
               data-episode-number="${target.number}"
               data-season-number="${target.seasonNumber}"
               data-episode-title="${escapeHtml(target.title || '')}"
               data-video-url="${escapeHtml(target.videoUrl || '')}"
               data-duration="${item.completed ? '' : item.durationSeconds ?? ''}"
               tabindex="0" role="button"
               aria-label="Continuar ${escapeHtml(item.anime.title)}, episodio ${target.number}">
        ${posterMarkup(item.anime)}
        <div class="card-body">
          <strong>${escapeHtml(item.anime.title)}</strong>
          <span class="muted small card-genres">${label}</span>
          <div class="progress-bar" role="presentation"><span style="width:${item.completed ? 100 : percent}%"></span></div>
          <span class="muted small">${status}</span>
        </div>
      </article>`;
    })
    .join('');

  el('continueEmpty').hidden = items.length > 0;
  el('continueTag').textContent = state.user
    ? items.length
      ? `${items.length} ${items.length === 1 ? 'título' : 'títulos'} en curso`
      : 'Sin episodios en curso'
    : 'Inicia sesión para sincronizar tu progreso';
}

async function saveProgress(episodeId, positionSeconds, durationSeconds) {
  if (!state.user || !episodeId) return;
  try {
    const result = await apiSend(`/me/progress/${episodeId}`, 'PUT', {
      positionSeconds,
      durationSeconds,
    });
    state.progress[episodeId] = result;
    await loadProgress();
    markWatchedBadges();
  } catch {
    /* el progreso se reintenta en el siguiente avance */
  }
}

function markWatchedBadges() {
  document.querySelectorAll('.episode-btn[data-episode-id]').forEach((button) => {
    const entry = state.progress[Number(button.dataset.episodeId)];
    button.classList.toggle('watched', Boolean(entry?.completed));
    const badge = button.querySelector('.ep-badge');
    if (badge) badge.textContent = entry?.completed ? 'Visto' : '';
  });
}

async function loadAnimeProgress(slug) {
  if (!state.user) return;
  try {
    const { items } = await apiFetch(`/me/progress/anime/${encodeURIComponent(slug)}`);
    for (const item of items) state.progress[item.episodeId] = item;
  } catch {
    /* sin progreso previo */
  }
  markWatchedBadges();
}

function openPlayer(info) {
  state.player = info;
  el('playerAnime').textContent = info.animeTitle || '';
  el('playerTitle').textContent = `T${info.seasonNumber} · Episodio ${info.episodeNumber} · ${info.episodeTitle}`;

  const video = el('playerVideo');
  const notice = el('playerNotice');
  const saved = state.progress[info.episodeId];
  video.pause();

  if (info.videoUrl) {
    video.hidden = false;
    notice.hidden = true;
    video.src = info.videoUrl;
    video.onloadedmetadata = () => {
      if (saved?.positionSeconds) video.currentTime = saved.positionSeconds;
    };
  } else {
    video.hidden = true;
    video.removeAttribute('src');
    video.load();
    notice.hidden = false;
    notice.textContent =
      'Este episodio todavía no tiene un vídeo autorizado cargado. Puedes marcarlo como visto para llevar tu progreso; el material se añadirá desde el panel de administración.';
  }

  el('markWatchedBtn').disabled = !state.user;
  el('playerStatus').textContent = !state.user
    ? 'Inicia sesión para guardar tu progreso.'
    : saved?.completed
      ? 'Ya está marcado como visto.'
      : 'Tu avance se guarda en tu cuenta.';

  const dialog = el('playerDialog');
  if (!dialog.open) dialog.showModal();
}

function closePlayer() {
  const video = el('playerVideo');
  video.pause();
  video.removeAttribute('src');
  video.load();
  state.player = null;
  const dialog = el('playerDialog');
  if (dialog.open) dialog.close();
}

function playerInfoFromCard(card) {
  return {
    animeTitle: card.dataset.animeTitle || state.detail?.anime.title || '',
    episodeId: Number(card.dataset.episodeId),
    episodeNumber: Number(card.dataset.episodeNumber),
    episodeTitle: card.dataset.episodeTitle || '',
    seasonNumber: Number(card.dataset.seasonNumber),
    videoUrl: card.dataset.videoUrl || null,
    durationSeconds: card.dataset.duration ? Number(card.dataset.duration) : null,
  };
}

async function toggleFavorite(item) {
  const saved = Boolean(state.favorites[item.slug]);
  if (saved) delete state.favorites[item.slug];
  else state.favorites[item.slug] = item;
  cacheFavorites(state.favorites);
  renderFavorites();
  updateFavoriteButton();

  if (!state.user) return;
  try {
    await apiSend(`/me/favorites/${encodeURIComponent(item.slug)}`, saved ? 'DELETE' : 'PUT');
  } catch (error) {
    if (saved) state.favorites[item.slug] = item;
    else delete state.favorites[item.slug];
    cacheFavorites(state.favorites);
    renderFavorites();
    updateFavoriteButton();
    el('favoritesTag').textContent = `No se pudo sincronizar: ${error.message}`;
  }
}

/* ---------- Presentación ---------- */

function posterMarkup(item, variant = 'card') {
  const [colorA, colorB] = item.poster?.colors ?? ['#1f2a44', '#0b1020'];
  const style = `--c1:${escapeHtml(colorA)};--c2:${escapeHtml(colorB)}`;
  const inner = item.poster?.url
    ? `<img src="${escapeHtml(item.poster.url)}" alt="" loading="lazy">`
    : `<span>${escapeHtml(item.title)}</span>`;
  return `<div class="poster poster-${variant}" style="${style}">${inner}</div>`;
}

function cardMarkup(item) {
  const genres = item.genres?.length ? item.genres.join(' · ') : 'Sin género';
  return `
    <article class="card" data-slug="${escapeHtml(item.slug)}" tabindex="0" role="button"
             aria-label="Abrir ficha de ${escapeHtml(item.title)}">
      ${posterMarkup(item)}
      <div class="card-body">
        <strong>${escapeHtml(item.title)}</strong>
        <span class="muted small card-genres">${escapeHtml(genres)}</span>
        <span class="card-foot">
          <span>${escapeHtml(item.year ?? '—')}</span>
          <span>${item.seasonCount} temp. · ${item.episodeCount} eps</span>
        </span>
      </div>
    </article>`;
}

function formatDuration(seconds) {
  if (!seconds || seconds < 60) return 'Duración sin definir';
  return `${Math.round(seconds / 60)} min`;
}

/* ---------- Catálogo ---------- */

async function loadGenres() {
  try {
    const { items } = await apiFetch('/genres');
    const chips = [{ slug: 'todos', name: 'Todos' }, ...items.filter((genre) => genre.total > 0)];
    el('genreChips').innerHTML = chips
      .map(
        (genre) => `<button class="chip${genre.slug === state.genre ? ' active' : ''}"
          data-genre="${escapeHtml(genre.slug)}" type="button">${escapeHtml(genre.name)}</button>`
      )
      .join('');
  } catch {
    el('genreChips').innerHTML = '';
  }
}

function catalogQuery() {
  const params = new URLSearchParams({
    limit: String(PAGE_SIZE),
    offset: String(state.offset),
    sort: state.sort,
  });
  if (state.q) params.set('q', state.q);
  if (state.genre && state.genre !== 'todos') params.set('genre', state.genre);
  return params.toString();
}

async function loadCatalog(reset = false) {
  if (state.loading) return;
  state.loading = true;
  const grid = el('catalogGrid');
  grid.setAttribute('aria-busy', 'true');

  if (reset) {
    state.offset = 0;
    grid.innerHTML = Array.from({ length: 6 })
      .map(() => '<div class="card skeleton" aria-hidden="true"></div>')
      .join('');
  }

  try {
    const data = await apiFetch(`/animes?${catalogQuery()}`);
    state.total = data.total;
    state.items = reset ? data.items : [...state.items, ...data.items];

    grid.innerHTML = data.items.map(cardMarkup).join('');
    if (!reset) {
      // Conserva las tarjetas ya visibles y añade las nuevas.
      const previous = grid.querySelectorAll('.card').length;
      if (previous === data.items.length && state.items.length > data.items.length) {
        grid.innerHTML = state.items.map(cardMarkup).join('');
      }
    }

    el('catalogEmpty').hidden = state.items.length > 0;
    el('catalogCount').textContent = state.items.length
      ? `${state.total} ${state.total === 1 ? 'título' : 'títulos'}${state.q ? ` para «${state.q}»` : ''}`
      : 'Sin resultados';

    const loadMore = el('loadMoreBtn');
    loadMore.hidden = !data.hasMore;
    state.offset = state.offset + data.items.length;
  } catch (error) {
    grid.innerHTML = `<p class="empty">No pudimos cargar el catálogo: ${escapeHtml(error.message)}
      <button class="btn btn-ghost" id="retryCatalog" type="button">Reintentar</button></p>`;
    el('catalogCount').textContent = 'Error de conexión';
    el('retryCatalog')?.addEventListener('click', () => loadCatalog(true));
  } finally {
    state.loading = false;
    grid.removeAttribute('aria-busy');
  }
}

async function loadFeatured() {
  try {
    const { items } = await apiFetch('/animes?featured=1&limit=1');
    const featured = items[0];
    if (!featured) return;
    state.featured = featured;
    el('heroTitle').textContent = featured.title;
    el('heroText').textContent = featured.synopsis;
    el('heroMeta').textContent = [featured.year, featured.type, featured.genres.join(' · ')]
      .filter(Boolean)
      .join(' · ');
    const button = el('heroDetailBtn');
    button.hidden = false;
    button.textContent = 'Ver ficha destacada';
  } catch {
    /* el hero mantiene su texto por defecto */
  }
}

async function loadHealth() {
  const grid = el('statusGrid');
  try {
    const health = await apiFetch('/health');
    el('apiStatus').textContent = 'API conectada';
    el('apiStatus').classList.add('ok');
    const rows = [
      ['Catálogo', `${health.catalog.animes} títulos publicados`, 'Operativo'],
      ['Temporadas y episodios', `${health.catalog.seasons} temporadas · ${health.catalog.episodes} episodios`, 'Operativo'],
      ['API y base de datos', 'Express + SQLite propios', 'Operativo'],
      ['Cuentas y sesiones', 'Contraseñas cifradas (scrypt) y sesión con cookie httpOnly', 'Operativo'],
      ['Reproductor y progreso', 'Vídeo autorizado y avance guardado por episodio', 'Operativo'],
      ['Panel de administración', 'Etapa 4', 'Operativo'],
      ['App instalable en Android', 'Etapa 5', 'Manifest y service worker'],
    ];
    grid.innerHTML = rows
      .map(
        ([title, detail, status]) => `
        <article class="status-card">
          <h3>${escapeHtml(title)}</h3>
          <p class="muted small">${escapeHtml(detail)}</p>
          <span class="tag ${status === 'Operativo' ? 'ok' : ''}">${escapeHtml(status)}</span>
        </article>`
      )
      .join('');
  } catch {
    el('apiStatus').textContent = 'API no disponible';
    grid.innerHTML = '<p class="empty">No se pudo consultar el estado del servidor.</p>';
  }
}

/* ---------- Mi lista ---------- */

function renderFavorites() {
  const favorites = Object.values(state.favorites);
  const grid = el('favoritesGrid');
  grid.innerHTML = favorites.map(cardMarkup).join('');
  el('favoritesEmpty').hidden = favorites.length > 0;
  el('favoritesTag').textContent = state.user
    ? `${favorites.length} ${favorites.length === 1 ? 'título' : 'títulos'} en tu cuenta`
    : favorites.length
      ? `${favorites.length} ${favorites.length === 1 ? 'título' : 'títulos'} en este navegador`
      : 'Guardada en este navegador';
}

/* ---------- Ficha ---------- */

function updateFavoriteButton() {
  const button = el('favoriteBtn');
  if (!state.detail) return;
  const saved = Boolean(state.favorites[state.detail.anime.slug]);
  button.textContent = saved ? 'Quitar de mi lista' : 'Añadir a mi lista';
}

async function openDetail(slug) {
  const dialog = el('detailDialog');
  state.detail = null;
  el('detailTitle').textContent = 'Cargando…';
  el('detailMeta').textContent = '';
  el('detailSynopsis').textContent = '';
  el('detailPoster').innerHTML = '';
  el('detailSeasons').innerHTML = '';
  el('favoriteBtn').disabled = true;
  if (!dialog.open) dialog.showModal();

  try {
    const data = await apiFetch(`/animes/${encodeURIComponent(slug)}`);
    state.detail = data;
    const { anime, seasons } = data;
    document.title = `${anime.title} — WE ANIME`;
    el('detailTitle').textContent = anime.title;
    el('detailMeta').textContent = [
      anime.originalTitle && anime.originalTitle !== anime.title ? anime.originalTitle : null,
      anime.year,
      anime.type,
      anime.ageRating,
      anime.studio,
      `${anime.seasonCount} temporadas`,
      `${anime.episodeCount} episodios`,
    ]
      .filter(Boolean)
      .join(' · ');
    el('detailSynopsis').textContent = anime.synopsis;
    el('detailPoster').innerHTML = posterMarkup(anime, 'detail');
    el('detailPoster').className = 'detail-poster';

    el('detailSeasons').innerHTML = seasons.length
      ? seasons
          .map(
            (season) => `
        <details class="season"${season.number === 1 ? ' open' : ''}>
          <summary>
            <span>${escapeHtml(season.title || `Temporada ${season.number}`)}</span>
            <span class="muted small">${season.episodes.length} episodios</span>
          </summary>
          <ul class="episode-list">
            ${season.episodes
              .map(
                (episode) => `
              <li class="episode">
                <button class="episode-btn" type="button"
                        data-episode-id="${episode.id ?? ''}"
                        data-episode-number="${episode.number}"
                        data-episode-title="${escapeHtml(episode.title)}"
                        data-season-number="${season.number}"
                        data-video-url="${escapeHtml(episode.videoUrl || '')}"
                        data-duration="${episode.durationSeconds ?? ''}">
                  <span class="ep-num">${episode.number}</span>
                  <span class="ep-body">
                    <strong>${escapeHtml(episode.title)}</strong>
                    <span class="muted small">${escapeHtml(formatDuration(episode.durationSeconds))}${
                      episode.videoUrl ? '' : ' · Sin vídeo autorizado todavía'
                    }</span>
                  </span>
                  <span class="ep-badge" aria-hidden="true"></span>
                </button>
              </li>`
              )
              .join('')}
          </ul>
        </details>`
          )
          .join('')
      : '<p class="empty">Este título todavía no tiene temporadas ni episodios cargados.</p>';

    el('favoriteBtn').disabled = false;
    updateFavoriteButton();
    if (state.user) loadAnimeProgress(anime.slug);
  } catch (error) {
    el('detailTitle').textContent = 'No se pudo abrir la ficha';
    el('detailSynopsis').textContent = error.message;
  }
}

function closeDetail() {
  const dialog = el('detailDialog');
  if (dialog.open) dialog.close();
  document.title = 'WE ANIME — Tu universo anime';
}

/* ---------- Eventos ---------- */

function bindEvents() {
  let searchTimer;
  el('searchInput').addEventListener('input', (event) => {
    clearTimeout(searchTimer);
    const value = event.target.value.trim();
    searchTimer = setTimeout(() => {
      state.q = value;
      state.items = [];
      loadCatalog(true);
    }, 250);
  });

  el('genreChips').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-genre]');
    if (!chip) return;
    state.genre = chip.dataset.genre;
    el('genreChips')
      .querySelectorAll('.chip')
      .forEach((element) => element.classList.toggle('active', element === chip));
    state.items = [];
    loadCatalog(true);
  });

  el('sortSelect').addEventListener('change', (event) => {
    state.sort = event.target.value;
    state.items = [];
    loadCatalog(true);
  });

  el('loadMoreBtn').addEventListener('click', () => loadCatalog(false));

  for (const gridId of ['catalogGrid', 'favoritesGrid']) {
    const grid = el(gridId);
    grid.addEventListener('click', (event) => {
      const card = event.target.closest('.card[data-slug]');
      if (card) openDetail(card.dataset.slug);
    });
    grid.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const card = event.target.closest('.card[data-slug]');
      if (!card) return;
      event.preventDefault();
      openDetail(card.dataset.slug);
    });
  }

  el('heroDetailBtn').addEventListener('click', () => {
    if (state.featured) openDetail(state.featured.slug);
  });

  el('favoriteBtn').addEventListener('click', () => {
    if (state.detail) toggleFavorite(state.detail.anime);
  });

  el('closeDialogBtn').addEventListener('click', closeDetail);
  el('detailDialog').addEventListener('close', () => {
    document.title = 'WE ANIME — Tu universo anime';
  });
  el('detailDialog').addEventListener('click', (event) => {
    if (event.target === el('detailDialog')) closeDetail();
  });

  el('detailSeasons').addEventListener('click', (event) => {
    const button = event.target.closest('.episode-btn');
    if (!button) return;
    openPlayer(playerInfoFromCard(button));
  });

  const continueGrid = el('continueGrid');
  continueGrid.addEventListener('click', (event) => {
    const card = event.target.closest('.continue-card');
    if (card) openPlayer(playerInfoFromCard(card));
  });
  continueGrid.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('.continue-card');
    if (!card) return;
    event.preventDefault();
    openPlayer(playerInfoFromCard(card));
  });

  el('closePlayerBtn').addEventListener('click', closePlayer);
  el('playerDialog').addEventListener('click', (event) => {
    if (event.target === el('playerDialog')) closePlayer();
  });
  el('playerDialog').addEventListener('close', () => {
    const video = el('playerVideo');
    video.pause();
  });

  el('markWatchedBtn').addEventListener('click', async () => {
    const info = state.player;
    if (!info) return;
    const button = el('markWatchedBtn');
    button.disabled = true;
    const duration = info.durationSeconds || 1440;
    await saveProgress(info.episodeId, duration, duration);
    el('playerStatus').textContent = 'Marcado como visto.';
    button.disabled = false;
  });

  let lastSave = 0;
  el('playerVideo').addEventListener('timeupdate', () => {
    const video = el('playerVideo');
    if (!state.player || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const now = Date.now();
    if (now - lastSave < 10000) return;
    lastSave = now;
    saveProgress(state.player.episodeId, video.currentTime, video.duration);
  });
  el('playerVideo').addEventListener('ended', () => {
    const video = el('playerVideo');
    if (state.player) saveProgress(state.player.episodeId, video.duration, video.duration);
  });

  el('authLoginTab').addEventListener('click', () => setAuthMode('login'));
  el('authRegisterTab').addEventListener('click', () => setAuthMode('register'));
  el('authForm').addEventListener('submit', submitAuth);
  el('authCancelBtn').addEventListener('click', () => el('authDialog').close());
  el('profileForm').addEventListener('submit', saveProfile);
  el('profileCloseBtn').addEventListener('click', () => el('profileDialog').close());
  el('avatarRemoveBtn').addEventListener('click', removeAvatar);
  el('ownerActivateBtn').addEventListener('click', activateOwner);
  el('avatarInput').addEventListener('change', (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    uploadAvatar(file);
  });
  el('authDialog').addEventListener('click', (event) => {
    if (event.target === el('authDialog')) el('authDialog').close();
  });
}

function init() {
  bindEvents();
  loadProviders();
  handleOAuthReturn();
  loadSession();
  loadGenres();
  loadFeatured();
  loadHealth();
  loadCatalog(true);
}

init();

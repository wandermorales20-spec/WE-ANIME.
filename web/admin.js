const API = '/api';

const state = {
  user: null,
  animes: [],
  slug: null,
  seasons: [],
  episodes: [],
};

const el = (id) => document.getElementById(id);

const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );

const STATUS_LABEL = { published: 'Publicado', draft: 'Borrador', hidden: 'Oculto' };

async function api(path, { method = 'GET', body } = {}) {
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
  if (!response.ok) {
    const error = new Error(data?.message || `Error ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function showGuard(title, text) {
  el('adminGuard').hidden = false;
  el('adminContent').hidden = true;
  el('guardTitle').textContent = title;
  el('guardText').innerHTML = text;
}

function message(id, text, kind = 'info') {
  const box = el(id);
  if (!box) return;
  box.textContent = text || '';
  box.className = `admin-message${text ? ` ${kind}` : ''}`;
  box.hidden = !text;
}

/* ---------- Resumen ---------- */

function renderSummary(summary) {
  const tiles = [
    ['Títulos', summary.animes],
    ['Publicados', summary.published],
    ['Sin publicar', summary.drafts],
    ['Temporadas', summary.seasons],
    ['Episodios', summary.episodes],
    ['Con vídeo', summary.episodesWithVideo],
    ['Usuarios', summary.users],
    ['Administradores', summary.admins],
    ['Favoritos', summary.favorites],
    ['Progresos', summary.progress],
    ['Reportes abiertos', summary.openReports],
  ];
  el('adminSummary').innerHTML = tiles
    .map(
      ([label, value]) =>
        `<div class="summary-tile"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`
    )
    .join('');
}

async function loadSummary() {
  try {
    renderSummary(await api('/admin/summary'));
  } catch (error) {
    el('adminSummary').innerHTML = `<p class="admin-empty">${escapeHtml(error.message)}</p>`;
  }
}

/* ---------- Catálogo ---------- */

function renderAnimes(items) {
  state.animes = items;
  el('animeCount').textContent = String(items.length);
  if (!items.length) {
    el('animeList').innerHTML = '<p class="admin-empty">Todavía no hay títulos. Crea el primero arriba.</p>';
    return;
  }
  el('animeList').innerHTML = items
    .map(
      (anime) => `
      <div class="admin-row" data-slug="${escapeHtml(anime.slug)}">
        <div class="admin-row-main">
          <span class="admin-row-title">
            ${escapeHtml(anime.title)}
            <span class="badge ${escapeHtml(anime.status)}">${escapeHtml(STATUS_LABEL[anime.status] || anime.status)}</span>
            ${anime.featured ? '<span class="badge video">Destacado</span>' : ''}
          </span>
          <span class="admin-row-meta">
            ${anime.year ? `${escapeHtml(anime.year)} · ` : ''}${escapeHtml(anime.type || 'TV')}
            · ${anime.seasonCount} temp. · ${anime.episodeCount} ep. · ${anime.videoCount} con vídeo
            · /${escapeHtml(anime.slug)}
          </span>
        </div>
        <div class="admin-row-actions">
          <select data-action="status" aria-label="Estado de ${escapeHtml(anime.title)}">
            <option value="published"${anime.status === 'published' ? ' selected' : ''}>Publicado</option>
            <option value="draft"${anime.status === 'draft' ? ' selected' : ''}>Borrador</option>
            <option value="hidden"${anime.status === 'hidden' ? ' selected' : ''}>Oculto</option>
          </select>
          <label class="admin-hint">
            <input type="checkbox" data-action="featured"${anime.featured ? ' checked' : ''} />
            Destacado
          </label>
          <button class="btn btn-ghost btn-sm" data-action="episodes" type="button">Episodios</button>
        </div>
      </div>`
    )
    .join('');
}

async function loadAnimes() {
  try {
    const { items } = await api('/admin/animes');
    renderAnimes(items);
  } catch (error) {
    el('animeList').innerHTML = `<p class="admin-empty">${escapeHtml(error.message)}</p>`;
  }
}

async function patchAnime(slug, patch) {
  try {
    await api(`/admin/animes/${encodeURIComponent(slug)}`, { method: 'PATCH', body: patch });
    await Promise.all([loadAnimes(), loadSummary()]);
  } catch (error) {
    message('animeMessage', error.message, 'error');
  }
}

/* ---------- Temporadas y episodios ---------- */

function renderEpisodePanel(payload) {
  state.slug = payload.anime.slug;
  state.seasons = payload.seasons;
  state.episodes = payload.episodes;

  el('episodePanel').hidden = false;
  el('episodesHint').hidden = true;
  el('episodeAnimeLabel').textContent = `— ${payload.anime.title}`;
  el('seasonInfo').textContent = payload.seasons.length
    ? `${payload.seasons.length} temporada(s) · ${payload.episodes.length} episodio(s)`
    : 'Sin temporadas todavía: crea la primera.';

  el('epSeason').innerHTML = payload.seasons
    .map(
      (season) =>
        `<option value="${season.id}">T${season.number} — ${escapeHtml(season.title)}</option>`
    )
    .join('');

  if (!payload.episodes.length) {
    el('episodeList').innerHTML = '<p class="admin-empty">Sin episodios en esta serie.</p>';
    return;
  }

  el('episodeList').innerHTML = payload.episodes
    .map(
      (episode) => `
      <div class="admin-row" data-id="${episode.id}">
        <div class="admin-row-main">
          <span class="admin-row-title">
            T${episode.seasonNumber} · Ep. ${episode.number} — ${escapeHtml(episode.title)}
            <span class="badge ${episode.published ? 'published' : 'draft'}">${episode.published ? 'Visible' : 'Oculto'}</span>
            <span class="badge ${episode.videoUrl ? 'video' : 'hidden'}">${episode.videoUrl ? 'Con vídeo' : 'Sin vídeo'}</span>
          </span>
          <input
            class="admin-video-input"
            data-action="video"
            type="url"
            placeholder="https://… URL del vídeo autorizado"
            value="${escapeHtml(episode.videoUrl || '')}"
            aria-label="URL del vídeo del episodio ${episode.number}"
          />
        </div>
        <div class="admin-row-actions">
          <button class="btn btn-ghost btn-sm" data-action="save-video" type="button">Guardar vídeo</button>
          <button class="btn btn-ghost btn-sm" data-action="toggle" type="button">
            ${episode.published ? 'Ocultar' : 'Publicar'}
          </button>
          <button class="btn btn-ghost btn-sm" data-action="delete" type="button">Eliminar</button>
        </div>
      </div>`
    )
    .join('');
}

async function openEpisodes(slug) {
  try {
    const payload = await api(`/admin/animes/${encodeURIComponent(slug)}/seasons`);
    renderEpisodePanel(payload);
    el('episodePanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    el('episodeList').innerHTML = `<p class="admin-empty">${escapeHtml(error.message)}</p>`;
  }
}

async function reloadEpisodes() {
  if (state.slug) await openEpisodes(state.slug);
}

/* ---------- Reportes ---------- */

function renderReports(items) {
  if (!items.length) {
    el('reportList').innerHTML = '<p class="admin-empty">Sin reportes de soporte.</p>';
    return;
  }
  el('reportList').innerHTML = items
    .map(
      (report) => `
      <div class="admin-row" data-id="${report.id}">
        <div class="admin-row-main">
          <span class="admin-row-title">${escapeHtml(report.message)}</span>
          <span class="admin-row-meta">
            ${escapeHtml(report.userEmail || 'anónimo')}
            ${report.animeSlug ? ` · ${escapeHtml(report.animeSlug)}` : ''}
            ${report.episodeNumber ? ` · ep. ${escapeHtml(report.episodeNumber)}` : ''}
            ${report.device ? ` · ${escapeHtml(report.device)}` : ''}
            · ${escapeHtml(report.createdAt)}
          </span>
        </div>
        <div class="admin-row-actions">
          <select data-action="report-status" aria-label="Estado del reporte ${report.id}">
            <option value="open"${report.status === 'open' ? ' selected' : ''}>Abierto</option>
            <option value="in_review"${report.status === 'in_review' ? ' selected' : ''}>En revisión</option>
            <option value="closed"${report.status === 'closed' ? ' selected' : ''}>Cerrado</option>
          </select>
        </div>
      </div>`
    )
    .join('');
}

async function loadReports() {
  try {
    const { items } = await api('/admin/reports');
    renderReports(items);
  } catch (error) {
    el('reportList').innerHTML = `<p class="admin-empty">${escapeHtml(error.message)}</p>`;
  }
}

/* ---------- Usuarios y auditoría ---------- */

const ROLE_LABEL = {
  founder: 'FOUNDER / CEO',
  admin: 'Administrador',
  moderator: 'Moderador',
  user: 'Usuario',
};

const AUDIT_LABEL = {
  register: 'Registro con correo',
  login: 'Inicio de sesión',
  logout: 'Cierre de sesión',
  google_login: 'Inicio con Google',
  google_registered: 'Registro con Google',
  google_linked: 'Cuenta vinculada con Google',
  role_changed: 'Cambio de rol',
  founder_granted: 'Insignia FOUNDER concedida',
  profile_updated: 'Perfil actualizado',
  avatar_uploaded: 'Foto de perfil actualizada',
  avatar_removed: 'Foto de perfil eliminada',
  user_deleted: 'Usuario eliminado',
  founder_activation_denied: 'Activación de insignia rechazada',
};

function renderUsers(items) {
  if (!items.length) {
    el('userList').innerHTML = '<p class="admin-empty">Todavía no hay usuarios.</p>';
    return;
  }
  el('userList').innerHTML = items
    .map((user) => {
      const locked = user.role === 'founder';
      const options = ['user', 'moderator', 'admin']
        .map(
          (role) =>
            `<option value="${role}"${user.role === role ? ' selected' : ''}>${ROLE_LABEL[role]}</option>`
        )
        .join('');
      return `
      <div class="admin-row" data-id="${user.id}">
        <div class="admin-row-main">
          <span class="admin-row-title">
            ${escapeHtml(user.displayName)}
            ${user.role === 'founder' ? '<span class="badge">FOUNDER / CEO</span>' : ''}
          </span>
          <span class="admin-row-meta">
            ${escapeHtml(user.email)}
            · ${ROLE_LABEL[user.role] || escapeHtml(user.role)}
            · ${user.provider === 'google' ? 'Google' : 'correo'}
            ${user.avatarUrl ? ' · con foto' : ''}
          </span>
        </div>
        <div class="admin-row-actions">
          ${
            locked
              ? '<span class="admin-hint">Rol protegido</span>'
              : `<select data-action="user-role" aria-label="Rol de ${escapeHtml(user.email)}">${options}</select>
                 <button class="admin-btn-danger" type="button" data-action="user-delete" data-name="${escapeHtml(user.displayName)}">Eliminar</button>`
          }
        </div>
      </div>`;
    })
    .join('');
  el('userList')
    .querySelectorAll('select[data-action="user-role"]')
    .forEach((select) => select.addEventListener('change', () => changeUserRole(select)));
  el('userList')
    .querySelectorAll('button[data-action="user-delete"]')
    .forEach((button) => button.addEventListener('click', () => deleteUser(button)));
}

async function deleteUser(button) {
  const row = button.closest('.admin-row');
  const id = row?.dataset.id;
  const name = button.dataset.name || 'este usuario';
  if (!window.confirm(`¿Eliminar la cuenta de ${name}? Esta acción no se puede deshacer.`)) return;
  button.disabled = true;
  try {
    await api(`/admin/users/${id}`, { method: 'DELETE' });
    message('userMessage', `${name} fue eliminado.`, 'ok');
    await Promise.all([loadUsers(), loadAudit(), loadSummary()]);
  } catch (error) {
    message('userMessage', error.message, 'error');
    button.disabled = false;
  }
}

async function changeUserRole(select) {
  const row = select.closest('.admin-row');
  const id = row?.dataset.id;
  select.disabled = true;
  try {
    const { user } = await api(`/admin/users/${id}`, {
      method: 'PATCH',
      body: { role: select.value },
    });
    message('userMessage', `${user.displayName} ahora es ${ROLE_LABEL[user.role] || user.role}.`, 'ok');
    await Promise.all([loadUsers(), loadAudit(), loadSummary()]);
  } catch (error) {
    message('userMessage', error.message, 'error');
    select.disabled = false;
    await loadUsers();
  }
}

async function loadUsers() {
  try {
    const { items } = await api('/admin/users');
    renderUsers(items);
  } catch (error) {
    el('userList').innerHTML = `<p class="admin-empty">${escapeHtml(error.message)}</p>`;
  }
}

function renderAudit(items) {
  if (!items.length) {
    el('auditList').innerHTML = '<p class="admin-empty">Sin actividad registrada.</p>';
    return;
  }
  el('auditList').innerHTML = items
    .map(
      (entry) => `
      <div class="admin-row">
        <div class="admin-row-main">
          <span class="admin-row-title">${escapeHtml(AUDIT_LABEL[entry.action] || entry.action)}</span>
          <span class="admin-row-meta">
            ${escapeHtml(entry.userEmail || 'sistema')}
            ${entry.detail ? ` · ${escapeHtml(entry.detail)}` : ''}
            · ${escapeHtml(entry.createdAt)}
          </span>
        </div>
      </div>`
    )
    .join('');
}

async function loadAudit() {
  try {
    const { items } = await api('/admin/audit');
    renderAudit(items);
  } catch (error) {
    el('auditList').innerHTML = `<p class="admin-empty">${escapeHtml(error.message)}</p>`;
  }
}

/* ---------- Eventos ---------- */

el('animeForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = el('animeSubmit');
  const title = el('animeTitle').value.trim();
  if (title.length < 2) {
    message('animeMessage', 'Escribe un título de al menos 2 caracteres.', 'error');
    return;
  }
  submit.disabled = true;
  message('animeMessage', 'Guardando…');
  try {
    const genres = el('animeGenres')
      .value.split(',')
      .map((genre) => genre.trim())
      .filter(Boolean);
    const year = el('animeYear').value.trim();
    const { anime } = await api('/admin/animes', {
      method: 'POST',
      body: {
        title,
        year: year ? Number(year) : null,
        type: el('animeType').value,
        status: el('animeStatus').value,
        synopsis: el('animeSynopsis').value.trim(),
        genres,
      },
    });
    message('animeMessage', `«${anime.title}» guardado como ${STATUS_LABEL[anime.status]}.`, 'ok');
    el('animeForm').reset();
    await Promise.all([loadAnimes(), loadSummary()]);
  } catch (error) {
    message('animeMessage', error.message, 'error');
  } finally {
    submit.disabled = false;
  }
});

el('animeList').addEventListener('change', (event) => {
  const row = event.target.closest('[data-slug]');
  if (!row) return;
  const action = event.target.dataset.action;
  if (action === 'status') patchAnime(row.dataset.slug, { status: event.target.value });
  if (action === 'featured') patchAnime(row.dataset.slug, { featured: event.target.checked });
});

el('animeList').addEventListener('click', (event) => {
  const button = event.target.closest('[data-action="episodes"]');
  if (!button) return;
  const row = button.closest('[data-slug]');
  if (row) openEpisodes(row.dataset.slug);
});

el('newSeasonBtn').addEventListener('click', async () => {
  if (!state.slug) return;
  try {
    await api(`/admin/animes/${encodeURIComponent(state.slug)}/seasons`, {
      method: 'POST',
      body: {},
    });
    await Promise.all([reloadEpisodes(), loadSummary()]);
  } catch (error) {
    message('epMessage', error.message, 'error');
  }
});

el('episodeForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const seasonId = Number(el('epSeason').value);
  if (!seasonId) {
    message('epMessage', 'Crea una temporada antes de añadir episodios.', 'error');
    return;
  }
  const submit = el('epSubmit');
  submit.disabled = true;
  message('epMessage', 'Guardando…');
  try {
    const number = el('epNumber').value.trim();
    const duration = el('epDuration').value.trim();
    const { episode } = await api(`/admin/seasons/${seasonId}/episodes`, {
      method: 'POST',
      body: {
        number: number ? Number(number) : undefined,
        title: el('epTitle').value.trim(),
        videoUrl: el('epVideoUrl').value.trim(),
        durationSeconds: duration ? Number(duration) : undefined,
      },
    });
    message('epMessage', `Episodio ${episode.number} añadido.`, 'ok');
    el('episodeForm').reset();
    await Promise.all([reloadEpisodes(), loadSummary()]);
  } catch (error) {
    message('epMessage', error.message, 'error');
  } finally {
    submit.disabled = false;
  }
});

el('episodeList').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const row = button.closest('[data-id]');
  if (!row) return;
  const id = row.dataset.id;
  const action = button.dataset.action;
  try {
    if (action === 'save-video') {
      const input = row.querySelector('[data-action="video"]');
      await api(`/admin/episodes/${id}`, { method: 'PATCH', body: { videoUrl: input.value.trim() } });
      message('epMessage', 'Vídeo actualizado.', 'ok');
    } else if (action === 'toggle') {
      const visible = button.textContent.trim() === 'Ocultar';
      await api(`/admin/episodes/${id}`, { method: 'PATCH', body: { published: !visible } });
      message('epMessage', visible ? 'Episodio oculto.' : 'Episodio publicado.', 'ok');
    } else if (action === 'delete') {
      await api(`/admin/episodes/${id}`, { method: 'DELETE' });
      message('epMessage', 'Episodio eliminado.', 'ok');
    } else {
      return;
    }
    await Promise.all([reloadEpisodes(), loadSummary()]);
  } catch (error) {
    message('epMessage', error.message, 'error');
  }
});

el('reportList').addEventListener('change', async (event) => {
  if (event.target.dataset.action !== 'report-status') return;
  const row = event.target.closest('[data-id]');
  if (!row) return;
  try {
    await api(`/admin/reports/${row.dataset.id}`, {
      method: 'PATCH',
      body: { status: event.target.value },
    });
    await loadSummary();
  } catch (error) {
    el('reportList').insertAdjacentHTML(
      'afterbegin',
      `<p class="admin-empty">${escapeHtml(error.message)}</p>`
    );
  }
});

/* ---------- Arranque ---------- */

async function boot() {
  try {
    const { user } = await api('/auth/me');
    state.user = user;
  } catch {
    state.user = null;
  }

  if (!state.user) {
    showGuard(
      'Necesitas una cuenta',
      'Inicia sesión o crea una cuenta en <a href="/">la portada de WE ANIME</a>. ' +
        'El primer usuario registrado recibe permisos de administrador.'
    );
    return;
  }
  if (!state.user.isAdmin && state.user.role !== 'moderator' && !state.user.isFounder) {
    showGuard(
      'Sin permisos de administrador',
      `La cuenta ${escapeHtml(state.user.email)} no es administradora. ` +
        'Pide a un administrador que revise los roles o usa la cuenta que registró la instalación.'
    );
    return;
  }

  el('adminGuard').hidden = true;
  el('adminContent').hidden = false;
  el('adminUser').innerHTML = `${escapeHtml(state.user.displayName)}${
    state.user.isFounder ? ' <span class="badge">FOUNDER / CEO</span>' : ''
  }`;
  await Promise.all([loadSummary(), loadAnimes(), loadReports(), loadUsers(), loadAudit()]);
}

boot();

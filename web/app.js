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

/* ---------- Favoritos (local, hasta que existan las cuentas) ---------- */

function readFavorites() {
  try {
    const raw = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function writeFavorites(favorites) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  } catch {
    /* almacenamiento no disponible */
  }
}

function toggleFavorite(item) {
  const favorites = readFavorites();
  if (favorites[item.slug]) {
    delete favorites[item.slug];
  } else {
    favorites[item.slug] = {
      slug: item.slug,
      title: item.title,
      year: item.year,
      genres: item.genres,
      poster: item.poster,
      seasonCount: item.seasonCount,
      episodeCount: item.episodeCount,
    };
  }
  writeFavorites(favorites);
  renderFavorites();
  updateFavoriteButton();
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
      ['Cuentas y sesiones', 'Etapa 2', 'Pendiente'],
      ['Reproductor y progreso', 'Etapa 3', 'Pendiente'],
      ['Panel de administración', 'Etapa 4', 'Pendiente'],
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
  const favorites = Object.values(readFavorites());
  const grid = el('favoritesGrid');
  grid.innerHTML = favorites.map(cardMarkup).join('');
  el('favoritesEmpty').hidden = favorites.length > 0;
  el('favoritesTag').textContent = favorites.length
    ? `${favorites.length} ${favorites.length === 1 ? 'título' : 'títulos'} en este navegador`
    : 'Guardada en este navegador';
}

/* ---------- Ficha ---------- */

function updateFavoriteButton() {
  const button = el('favoriteBtn');
  if (!state.detail) return;
  const saved = Boolean(readFavorites()[state.detail.anime.slug]);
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
                <span class="ep-num">${episode.number}</span>
                <span class="ep-body">
                  <strong>${escapeHtml(episode.title)}</strong>
                  <span class="muted small">${escapeHtml(formatDuration(episode.durationSeconds))}${
                    episode.videoUrl ? '' : ' · Sin vídeo autorizado todavía'
                  }</span>
                </span>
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
}

function init() {
  bindEvents();
  renderFavorites();
  loadGenres();
  loadFeatured();
  loadHealth();
  loadCatalog(true);
}

init();

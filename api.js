/**
* Club de Futsal · Agenda y clima (Entregable 3)
*
* Qué hace: consume tres APIs públicas REST con fetch y las integra con los datos del club.
*   1. Open-Meteo   -> pronóstico del tiempo de la sede (sin clave).
*   2. Nager.Date   -> festivos de Colombia (sin clave).
*   3. TheSportsDB  -> búsqueda de equipos de referencia (clave pública de pruebas "3").
*
* Organización: 1 Constantes · 2 DOM · 3 Utilidades · 4 Capa de datos (fetch + caché)
*               5 Pronóstico · 6 Agenda · 7 Equipos · 8 Inicio
*
* Es independiente de app.js: solo LEE la clave 'futsal-club' de localStorage para contar
* los jugadores convocados por categoría; nunca la modifica.
*/
(() => {
 'use strict';
 /* ============================================================================
  * 1. CONSTANTES
  * ========================================================================== */
 const CLUB_KEY = 'futsal-club'; // datos del club (los escribe app.js)
 const AGENDA_KEY = 'futsal-agenda'; // entrenamientos programados (localStorage)
 const CITY_KEY = 'futsal-sede'; // ciudad elegida (localStorage)
 const CACHE_PREFIX = 'futsal-cache:'; // respuestas de las APIs guardadas con su hora
 const TODAY = new Date().toLocaleDateString('en-CA'); // AAAA-MM-DD en hora local
 const CURRENT_MONTH = TODAY.slice(0, 7);
 // Red
 const TIMEOUT_MS = 8000; // tiempo máximo de espera por petición
 const RETRIES = 2; // reintentos tras el primer intento (solo si el error es de red o 5xx)
 const RETRY_BASE_MS = 400; // espera inicial entre reintentos (crece con cada intento)
 const SEARCH_DEBOUNCE_MS = 400; // espera tras la última tecla en la búsqueda de equipos
 const TTL = { clima: 30 * 60 * 1000, festivos: 24 * 3600 * 1000, equipos: 24 * 3600 * 1000 }; // vigencia de la caché
 const MESSAGE_MS = 3000;
 // Pronóstico
 const FORECAST_DAYS = 16; // máximo que ofrece Open-Meteo; permite programar con dos semanas de margen
 const SHOWN_DAYS = 8; // días que se dibujan en las tarjetas
 const RAIN_LIMIT = 50; // % de probabilidad de lluvia desde el cual se recomienda entrenar bajo techo
 const CITIES = {
   bogota: { nombre: 'Bogotá', lat: 4.711, lon: -74.072 },
   medellin: { nombre: 'Medellín', lat: 6.244, lon: -75.581 },
   cali: { nombre: 'Cali', lat: 3.452, lon: -76.532 },
   barranquilla: { nombre: 'Barranquilla', lat: 10.964, lon: -74.796 },
   bucaramanga: { nombre: 'Bucaramanga', lat: 7.119, lon: -73.123 },
 };
 const DEFAULT_CITY = 'bogota';
 // Reglas del formulario
 const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/; // HH:MM de 24 horas
 const TEAM_RE = /^[\p{L}\p{N} .'&-]{2,40}$/u; // letras de cualquier idioma, números y signos simples
 const OPEN_HOUR = '06:00';
 const CLOSE_HOUR = '20:00';
 const TEAM_KEYS = ['3', '123']; // claves públicas de pruebas de TheSportsDB (la documentación menciona ambas)
 const DEFAULT_TEAM = 'Millonarios';
 const DESCRIPTION_CHARS = 180;
 // Código de clima WMO -> [emoji, texto]
 const WEATHER = (code) => {
   if (code === 0) return ['☀️', 'Despejado'];
   if (code <= 2) return ['⛅', 'Parcialmente nublado'];
   if (code === 3) return ['☁️', 'Nublado'];
   if (code === 45 || code === 48) return ['🌫️', 'Niebla'];
   if (code >= 51 && code <= 57) return ['🌦️', 'Llovizna'];
   if (code >= 61 && code <= 67) return ['🌧️', 'Lluvia'];
   if (code >= 80 && code <= 82) return ['🌧️', 'Chubascos'];
   if (code >= 95) return ['⛈️', 'Tormenta'];
   return ['🌥️', 'Variable'];
 };
 /* ============================================================================
  * 2. REFERENCIAS AL DOM
  * ========================================================================== */
 const $ = (selector) => document.querySelector(selector);
 const dom = {
   form: $('#f-age'),
   category: $('#s-age-cat'),
   msg: $('#m-age'),
   body: $('#t-age-b'),
   city: $('#s-ciudad'),
   forecast: $('#pronostico'),
   forecastNote: $('#pron-pie'),
   teamForm: $('#f-eq'),
   teamInput: $('#q-eq'),
   teamError: $('#e-eq'),
   teams: $('#equipos'),
 };
 if (!dom.form) return; // la página no tiene la sección de agenda
 /* ============================================================================
  * 3. UTILIDADES
  * ========================================================================== */
 /** Escapa texto externo antes de usar innerHTML (evita inyección de código desde una API). */
 const escapeHtml = (text) =>
   String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
 const newId = () => Math.random().toString(36).slice(2, 9);
 const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
 const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
 /** Convierte 'AAAA-MM-DD' en Date local (new Date('AAAA-MM-DD') usaría UTC y podría mostrar el día anterior). */
 const localDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
 const formatDay = (iso) => localDate(iso).toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'short' });
 const addDays = (iso, n) => { const d = localDate(iso); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
 const LAST_DAY = addDays(TODAY, FORECAST_DAYS - 1); // último día con pronóstico
 function flash(text, isError = false) {
   dom.msg.textContent = text;
   dom.msg.style.color = isError ? 'var(--bad)' : '';
   setTimeout(() => { if (dom.msg.textContent === text) dom.msg.textContent = ''; }, MESSAGE_MS * (isError ? 2 : 1));
 }
 /** Lectura/escritura segura de localStorage: si el navegador lo bloquea, el sitio sigue funcionando. */
 function readJson(key, fallback) {
   try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (error) { return fallback; }
 }
 function writeJson(key, value) {
   try { localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* sin almacenamiento */ }
 }
 /* ============================================================================
  * 4. CAPA DE DATOS
  * Una sola función (getJson) hace todas las peticiones: caché con vigencia, tiempo máximo
  * (AbortController), reintentos con espera creciente y errores con significado.
  * ========================================================================== */
 const memory = new Map(); // caché en memoria (la más rápida, vive mientras la pestaña esté abierta)
 /** Error de la capa de datos: kind = 'red' | 'servidor' | 'cliente' | 'datos'. */
 class ApiError extends Error {
   constructor(kind, message, status) { super(message); this.kind = kind; this.status = status; }
 }
 /**
  * GET que devuelve JSON.
  * @param {string} url
  * @param {number} ttl Vigencia de la caché en ms
  * @returns {Promise<any>}
  */
 async function getJson(url, ttl) {
   const hit = memory.get(url);
   if (hit && Date.now() - hit.t < ttl) return hit.d;
   const stored = readJson(CACHE_PREFIX + url, null);
   if (stored && Date.now() - stored.t < ttl) { memory.set(url, stored); return stored.d; }
   let lastError;
   for (let attempt = 0; attempt <= RETRIES; attempt++) {
     const controller = new AbortController();
     const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
     try {
       const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
       if (response.status >= 500) throw new ApiError('servidor', `El servicio respondió ${response.status}.`, response.status);
       if (!response.ok) throw new ApiError('cliente', `Solicitud rechazada (${response.status}).`, response.status);
       let data;
       try { data = await response.json(); } catch (error) { throw new ApiError('datos', 'La respuesta no es JSON válido.'); }
       const entry = { t: Date.now(), d: data };
       memory.set(url, entry);
       writeJson(CACHE_PREFIX + url, entry);
       return data;
     } catch (error) {
       lastError = error instanceof ApiError ? error : new ApiError('red', error.name === 'AbortError' ? 'Tiempo de espera agotado.' : 'Sin conexión con el servicio.');
       // Deja el motivo real en la consola (F12) para poder diagnosticar: bloqueo del navegador, CORS, tiempo agotado, etc.
       console.warn(`[api] intento ${attempt + 1} falló (${lastError.kind}): ${lastError.message} · ${url}`, error);
       if (lastError.kind === 'cliente' || lastError.kind === 'datos') break; // reintentar no ayuda
       if (attempt < RETRIES) await pause(RETRY_BASE_MS * (attempt + 1));
     } finally {
       clearTimeout(timer);
     }
   }
   // Último recurso: si hay datos viejos guardados, es mejor mostrarlos que nada.
   if (stored) return stored.d;
   throw lastError;
 }
 /** Mensaje para el usuario según el tipo de error. */
 const friendly = (error) => (error.kind === 'red'
   ? 'No se pudo conectar. Revise su internet e intente de nuevo.'
   : error.kind === 'servidor' ? 'El servicio no está disponible por ahora. Intente más tarde.'
   : 'No se pudo leer la información del servicio.');
 const api = {
   /** Pronóstico diario de 16 días para unas coordenadas. */
   forecast: (city) => getJson('https://api.open-meteo.com/v1/forecast'
     + `?latitude=${city.lat}&longitude=${city.lon}`
     + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
     + `&timezone=America%2FBogota&forecast_days=${FORECAST_DAYS}`, TTL.clima),
   /** Festivos de Colombia de un año. */
   holidays: (year) => getJson(`https://date.nager.at/api/v3/PublicHolidays/${year}/CO`, TTL.festivos),
   /** Equipos cuyo nombre coincide con el texto buscado. Prueba las claves públicas en orden: si una falla por red, usa la siguiente. */
   teams: async (name) => {
     let lastError;
     for (const key of TEAM_KEYS) {
       try { return await getJson(`https://www.thesportsdb.com/api/v1/json/${key}/searchteams.php?t=${encodeURIComponent(name)}`, TTL.equipos); }
       catch (error) { lastError = error; if (error.kind === 'datos') break; }
     }
     throw lastError;
   },
 };
 /* ============================================================================
  * 5. PRONÓSTICO Y FESTIVOS
  * ========================================================================== */
 /** Datos ya procesados: { days: [{fec, code, max, min, rain}], holidays: {fec: nombre} } */
 let outlook = null;
 /** Reduce la respuesta de Open-Meteo a una lista de días y valida que tenga la forma esperada. */
 function parseForecast(data) {
   const d = data?.daily;
   if (!d || !Array.isArray(d.time)) throw new ApiError('datos', 'Pronóstico con formato inesperado.');
   return d.time.map((fec, i) => ({
     fec,
     code: d.weather_code?.[i] ?? 0,
     max: Math.round(d.temperature_2m_max?.[i] ?? 0),
     min: Math.round(d.temperature_2m_min?.[i] ?? 0),
     rain: d.precipitation_probability_max?.[i] ?? 0,
   }));
 }
 /** Recomendación según el clima del día. */
 const verdict = (day) => (day.rain >= RAIN_LIMIT || day.code >= 95
   ? { ok: false, text: 'Bajo techo' } : { ok: true, text: 'Cancha abierta' });
 /** Tarjetas de carga mientras llegan los datos (se ve el diseño antes que el contenido). */
 function renderForecastLoading() {
   dom.forecast.setAttribute('aria-busy', 'true');
   dom.forecast.innerHTML = Array.from({ length: SHOWN_DAYS }, () => '<div class="col"><div class="dia cargando" aria-hidden="true"></div></div>').join('');
 }
 function renderForecast() {
   if (!outlook) return;
   dom.forecast.setAttribute('aria-busy', 'false');
   dom.forecast.innerHTML = outlook.days.slice(0, SHOWN_DAYS).map((day) => {
     const [icon, label] = WEATHER(day.code);
     const v = verdict(day);
     const holiday = outlook.holidays[day.fec];
     return `<div class="col"><div class="dia${day.fec === TODAY ? ' hoy' : ''}">
<small>${escapeHtml(formatDay(day.fec))}</small>
<span class="ico-clima" role="img" aria-label="${escapeHtml(label)}">${icon}</span>
<b>${day.max}° <small>/ ${day.min}°</small></b>
<small>Lluvia ${day.rain}%</small>
<span class="pill ${v.ok ? 'ok' : 'mora'}">${v.text}</span>
       ${holiday ? `<small class="festivo">Festivo: ${escapeHtml(holiday)}</small>` : ''}
</div></div>`;
   }).join('');
 }
 function renderForecastError(error) {
   dom.forecast.setAttribute('aria-busy', 'false');
   dom.forecast.innerHTML = `<div class="col-12"><div class="aviso" role="alert">${escapeHtml(friendly(error))}
<button type="button" class="ed" data-retry="forecast">Reintentar</button></div></div>`;
   dom.forecastNote.textContent = '';
 }
 /** Carga pronóstico y festivos en paralelo. Si los festivos fallan, el pronóstico se muestra igual. */
 async function loadOutlook() {
   const city = CITIES[dom.city.value] ?? CITIES[DEFAULT_CITY];
   renderForecastLoading();
   const years = [...new Set([TODAY.slice(0, 4), LAST_DAY.slice(0, 4)])]; // el rango puede cruzar de año
   const [weather, ...holidayLists] = await Promise.allSettled([api.forecast(city), ...years.map((y) => api.holidays(y))]);
   if (weather.status === 'rejected') { outlook = null; renderForecastError(weather.reason); renderAgenda(); return; }
   try {
     const holidays = {};
     holidayLists.filter((r) => r.status === 'fulfilled' && Array.isArray(r.value))
       .forEach((r) => r.value.forEach((h) => { holidays[h.date] = h.localName; }));
     outlook = { days: parseForecast(weather.value), holidays, city: city.nombre, partialHolidays: holidayLists.some((r) => r.status === 'rejected') };
     dom.forecastNote.textContent = `Sede: ${city.nombre}. Se recomienda entrenar bajo techo si la lluvia es de ${RAIN_LIMIT}% o más.`
       + (outlook.partialHolidays ? ' No se pudieron cargar los festivos.' : '');
     renderForecast();
   } catch (error) { outlook = null; renderForecastError(error); }
   renderAgenda();
 }
 /* ============================================================================
  * 6. AGENDA DE ENTRENAMIENTOS
  * Cada entrenamiento guarda categoría, fecha y hora. El clima, el festivo y los convocados
  * se calculan al dibujar, así siempre reflejan los datos más recientes.
  * ========================================================================== */
 let agenda = readJson(AGENDA_KEY, []);
 if (!Array.isArray(agenda)) agenda = [];
 /** Jugadores de la categoría y cuántos tienen la pensión del mes pendiente (lee los datos de app.js). */
 function squadOf(category) {
   const club = readJson(CLUB_KEY, { jugadores: [], pagos: [] });
   const players = (club.jugadores ?? []).filter((j) => j.cat === category);
   const pending = players.filter((j) => !(club.pagos ?? []).some((p) => p.jug === j.id && p.mes === CURRENT_MONTH)).length;
   return { total: players.length, pending };
 }
 /** Copia en el selector las categorías que ya existen en el filtro de jugadores (una sola fuente de verdad). */
 function fillCategories() {
   const options = [...document.querySelectorAll('#fcat option')].filter((o) => o.value);
   dom.category.innerHTML = '<option value="">Seleccione</option>' + options.map((o) => `<option>${escapeHtml(o.value)}</option>`).join('');
 }
 function renderAgenda() {
   const sorted = [...agenda].sort((a, b) => (a.fec + a.hor).localeCompare(b.fec + b.hor));
   dom.body.innerHTML = sorted.length ? sorted.map((s) => {
     const day = outlook?.days.find((d) => d.fec === s.fec);
     const holiday = outlook?.holidays[s.fec];
     const squad = squadOf(s.cat);
     const v = day ? verdict(day) : null;
     return `<tr>
<td>${escapeHtml(formatDay(s.fec))}<br><small>${escapeHtml(s.hor)}</small></td>
<td>${escapeHtml(s.cat)}</td>
<td>${day ? `${WEATHER(day.code)[0]} ${day.max}° · <span class="pill ${v.ok ? 'ok' : 'mora'}">${v.text}</span>` : '<small>Sin pronóstico</small>'}
         ${holiday ? `<br><small class="festivo">Festivo: ${escapeHtml(holiday)}</small>` : ''}
<br><small>${squad.total} jugadores${squad.pending ? ` · ${squad.pending} con pensión pendiente` : ''}</small></td>
<td><button type="button" class="sec" data-agenda-del="${escapeHtml(s.id)}" aria-label="Quitar entrenamiento de ${escapeHtml(s.cat)} del ${escapeHtml(s.fec)}">Quitar</button></td>
</tr>`;
   }).join('') : '<tr><td colspan="4">No hay entrenamientos programados. Use el formulario.</td></tr>';
 }
 /* --- Validación del formulario (mismo estilo que los demás: mensaje bajo cada campo) --- */
 /** Devuelve el mensaje de error de un campo o '' si es válido. */
 function validateAgendaField(name, value) {
   if (name === 'cat') return value ? '' : 'Seleccione una categoría.';
   if (name === 'fec') {
     if (!value) return 'Elija una fecha.';
     if (value < TODAY) return 'La fecha no puede ser anterior a hoy.';
     if (value > LAST_DAY) return `Solo se puede programar hasta el ${formatDay(LAST_DAY)} (límite del pronóstico).`;
     return '';
   }
   if (name === 'hor') {
     if (!TIME_RE.test(value)) return 'Use el formato HH:MM de 24 horas.';
     if (value < OPEN_HOUR || value > CLOSE_HOUR) return `La cancha atiende de ${OPEN_HOUR} a ${CLOSE_HOUR}.`;
     return '';
   }
   return '';
 }
 /** Muestra u oculta el error bajo un campo y marca su estado visual y para lectores de pantalla. */
 function showFieldError(field, message) {
   let out = field.parentElement.querySelector('.err');
   if (!out) {
     out = document.createElement('span');
     out.className = 'err';
out.id = `err-f-age-${field.name}`;
     out.setAttribute('aria-live', 'polite');
     field.parentElement.append(out);
     field.setAttribute('aria-describedby', out.id);
   }
   out.textContent = message;
   field.classList.toggle('campo-error', Boolean(message));
   field.classList.toggle('campo-ok', !message && field.value !== '');
   field.setAttribute('aria-invalid', message ? 'true' : 'false');
 }
 function checkField(field) {
   const message = validateAgendaField(field.name, field.value);
   showFieldError(field, message);
   return !message;
 }
 function onAgendaSubmit(event) {
   event.preventDefault();
   const fields = [...dom.form.elements].filter((el) => el.name);
   const allValid = fields.map(checkField).every(Boolean); // map (no some): se revisan todos para mostrar todos los errores
   if (!allValid) { flash('Revise los campos marcados.', true); return; }
   const data = Object.fromEntries(new FormData(dom.form));
   if (agenda.some((s) => s.cat === data.cat && s.fec === data.fec && s.hor === data.hor)) {
     showFieldError(dom.form.elements.hor, 'Ya hay un entrenamiento de esa categoría a esa hora.');
     return;
   }
   agenda.push({ id: newId(), cat: data.cat, fec: data.fec, hor: data.hor });
   writeJson(AGENDA_KEY, agenda);
   renderAgenda();
   // Aviso con lo que la API sabe de ese día (festivo o lluvia); el entrenamiento se guarda de todos modos.
   const day = outlook?.days.find((d) => d.fec === data.fec);
   const holiday = outlook?.holidays[data.fec];
   flash(holiday ? `Programado. Atención: ese día es festivo (${holiday}).`
     : day && !verdict(day).ok ? 'Programado. Se espera lluvia: reserve cancha bajo techo.' : 'Entrenamiento programado.');
   dom.form.elements.cat.value = '';
   dom.form.elements.fec.value = '';
   fields.forEach((f) => { f.classList.remove('campo-ok', 'campo-error'); const o = f.parentElement.querySelector('.err'); if (o) o.textContent = ''; });
 }
 /* ============================================================================
  * 7. EQUIPOS DE REFERENCIA (TheSportsDB)
  * ========================================================================== */
 /** Reduce un equipo de la API a los campos que se muestran (los nombres varían entre versiones de la API). */
 const parseTeam = (t) => ({
   id: t.idTeam,
   nombre: t.strTeam,
   liga: t.strLeague,
   pais: t.strCountry,
   estadio: t.strStadium,
   anio: t.intFormedYear,
   escudo: t.strBadge || t.strTeamBadge || '',
   texto: t.strDescriptionES || t.strDescriptionEN || '',
 });
 function renderTeams(list) {
   if (!list.length) { dom.teams.innerHTML = '<div class="col-12"><p class="vacio">No se encontraron equipos con ese nombre.</p></div>'; return; }
   dom.teams.innerHTML = list.slice(0, 6).map((t) => {
     const text = t.texto.length > DESCRIPTION_CHARS ? `${t.texto.slice(0, DESCRIPTION_CHARS).trimEnd()}…` : t.texto;
     const badge = /^https:\/\//.test(t.escudo) ? `<img src="${escapeHtml(t.escudo)}/tiny" alt="Escudo de ${escapeHtml(t.nombre)}" width="56" height="56" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : '<span class="ico" aria-hidden="true">⚽</span>';
     return `<div class="col"><article class="ficha equipo h-100">
<div class="d-flex align-items-center gap-3">${badge}<div><b>${escapeHtml(t.nombre)}</b><br><small>${escapeHtml([t.liga, t.pais].filter(Boolean).join(' · '))}</small></div></div>
<small>${t.estadio ? `Estadio: ${escapeHtml(t.estadio)}` : ''}${t.anio ? ` · Fundado en ${escapeHtml(t.anio)}` : ''}</small>
       ${text ? `<p class="m-0">${escapeHtml(text)}</p>` : ''}
</article></div>`;
   }).join('');
 }
 let teamRequest = 0; // número de la última búsqueda: descarta respuestas que llegan tarde y desordenadas
 async function searchTeams(name) {
   const mine = ++teamRequest;
   dom.teams.setAttribute('aria-busy', 'true');
   dom.teams.innerHTML = '<div class="col-12"><p class="vacio">Buscando…</p></div>';
   try {
     const data = await api.teams(name);
     if (mine !== teamRequest) return;
     renderTeams(Array.isArray(data?.teams) ? data.teams.map(parseTeam) : []);
   } catch (error) {
     if (mine !== teamRequest) return;
     dom.teams.innerHTML = `<div class="col-12"><div class="aviso" role="alert">${escapeHtml(friendly(error))}
<button type="button" class="ed" data-retry="teams">Reintentar</button></div></div>`;
   } finally {
     if (mine === teamRequest) dom.teams.setAttribute('aria-busy', 'false');
   }
 }
 /** Valida el texto y, si es válido, busca. Devuelve false si no se buscó. */
 function onTeamQuery() {
   const name = dom.teamInput.value.trim();
   const bad = !TEAM_RE.test(name);
   dom.teamError.textContent = bad ? 'Escriba entre 2 y 40 letras o números.' : '';
   dom.teamInput.classList.toggle('campo-error', bad);
   dom.teamInput.setAttribute('aria-invalid', bad ? 'true' : 'false');
   if (!bad) searchTeams(name);
 }
 /* ============================================================================
  * 8. INICIO
  * ========================================================================== */
 function init() {
   // Ciudades y selección recordada
   dom.city.innerHTML = Object.entries(CITIES).map(([key, c]) => `<option value="${key}">${c.nombre}</option>`).join('');
   const savedCity = readJson(CITY_KEY, DEFAULT_CITY);
   dom.city.value = CITIES[savedCity] ? savedCity : DEFAULT_CITY;
   dom.city.addEventListener('change', () => { writeJson(CITY_KEY, dom.city.value); loadOutlook(); });
   // Formulario: límites de fecha y validación en vivo
   fillCategories();
   dom.form.elements.fec.min = TODAY;
   dom.form.elements.fec.max = LAST_DAY;
   [...dom.form.elements].filter((el) => el.name).forEach((field) => {
     field.addEventListener('input', () => checkField(field));
     field.addEventListener('blur', () => checkField(field));
   });
   dom.form.addEventListener('submit', onAgendaSubmit);
   // Quitar entrenamientos y reintentos (delegación de eventos: un solo "click" en la sección)
   $('#agenda').addEventListener('click', (event) => {
     const del = event.target.closest('[data-agenda-del]');
     if (del) {
       agenda = agenda.filter((s) => s.id !== del.dataset.agendaDel);
       writeJson(AGENDA_KEY, agenda);
       renderAgenda();
       return;
     }
     const retry = event.target.closest('[data-retry]');
     if (retry?.dataset.retry === 'forecast') loadOutlook();
     if (retry?.dataset.retry === 'teams') onTeamQuery();
   });
   // Equipos
   dom.teamInput.value = DEFAULT_TEAM;
   dom.teamForm.addEventListener('submit', (event) => { event.preventDefault(); onTeamQuery(); });
   dom.teamInput.addEventListener('input', debounce(onTeamQuery, SEARCH_DEBOUNCE_MS));
   // Si otra pestaña cambia la agenda o los datos del club, se redibuja
   window.addEventListener('storage', (event) => {
     if (event.key === AGENDA_KEY) { agenda = readJson(AGENDA_KEY, []); renderAgenda(); }
     if (event.key === CLUB_KEY) renderAgenda();
   });
   renderAgenda();
   loadOutlook();
   // Los equipos se piden cuando la sección se acerca a la pantalla (no gasta red si el usuario no baja hasta ahí)
   if ('IntersectionObserver' in window) {
     const watcher = new IntersectionObserver((entries) => {
       if (entries.some((e) => e.isIntersecting)) { watcher.disconnect(); onTeamQuery(); }
     }, { rootMargin: '300px 0px' });
     watcher.observe($('#agenda'));
   } else onTeamQuery();
 }
 init();
})();

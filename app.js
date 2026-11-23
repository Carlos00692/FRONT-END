/**
 * Club de Futsal · Panel administrativo
 *
 * Qué hace: administra jugadores por categoría, pensiones y estadísticas deportivas,
 * con un dashboard de indicadores. No usa librerías ni servidor.
 *
 * Cómo está organizado (de arriba hacia abajo):
 *   1 Constantes · 2 Referencias al DOM · 3 Estado y persistencia · 4 Utilidades
 *   5 Renderizado · 6 Dashboard · 7 Edición · 8 Envío · 9 Acciones de tablas
 *   10 Interfaz (validación, tema, menú) · 11 Inicio
 *
 * Flujo de datos:  evento -> manejador -> modifica state -> saveState() -> render() -> DOM
 *
 */
(() => {
  'use strict';

  /* ============================================================================
   * 1. CONSTANTES
   * Todo valor fijo tiene nombre: nada de números sueltos ("mágicos") en el código.
   * Cambiar una cifra aquí la cambia en toda la aplicación.
   * ========================================================================== */
  // Claves de almacenamiento
  const STORAGE_KEY = 'futsal-club'; // datos del club (localStorage)
  const THEME_KEY = 'futsal-tema'; // tema elegido (localStorage)
  const UI_KEY = 'futsal-ui'; // filtros de la sesión (sessionStorage)

  // Fechas en hora local (toISOString usa UTC y podría adelantar el mes a ciertas horas)
  const TODAY = new Date().toLocaleDateString('en-CA'); // AAAA-MM-DD
  const CURRENT_MONTH = TODAY.slice(0, 7); // AAAA-MM
  const CURRENT_YEAR = new Date().getFullYear();

  // Negocio
  const MONTHLY_FEE = 60000; // pensión mensual de referencia (COP) para la meta de recaudo

  // Tiempos de interfaz (milisegundos)
  const MESSAGE_MS = 3000; // duración de un mensaje de estado
  const CONFIRM_MS = 3000; // tiempo para confirmar "¿Seguro?"
  const SEARCH_DEBOUNCE_MS = 200; // espera tras la última tecla en la búsqueda
  const COUNT_UP_MS = 600; // duración de los contadores animados

  // Dashboard
  const MONTHS_IN_TREND = 6; // meses de la minigráfica de recaudo
  const DEFAULT_MATCHES = 8; // partidos que muestra la gráfica por defecto
  const TOP_LIST_SIZE = 5; // jugadores en cada ranking
  const RECENT_PAYMENTS = 6; // filas en "Pagos recientes"
  const PALETTE_SIZE = 6; // colores disponibles para segmentos (seg0 a seg5)
  const CHART = { W: 600, H: 200, P: 24 }; // viewBox del SVG y margen interior

  /**
   * @typedef {{id:string, nombre:string, doc:string, nac:string, cat:string, acu:string, tel:string}} Jugador
   * @typedef {{id:string, jug:string, mes:string, val:number, fec:string, med:string}} Pago
   * @typedef {{id:string, jug:string, fec:string, g:number, a:number, r:number, s:number, seg:number}} Estadistica
   * @typedef {{jugadores:Jugador[], pagos:Pago[], stats:Estadistica[]}} Estado
   */

  /**
   * Datos de ejemplo para el primer uso (cuando no hay nada guardado).
   * @returns {Estado}
   */
  const createSeedState = () => ({
    jugadores: [
      { id: 'a1', nombre: 'Santiago Ramírez', doc: '1020304050', nac: '2014-03-12', cat: 'Sub-12', acu: 'Laura Gómez', tel: '3001234567' },
      { id: 'a2', nombre: 'Mateo Rojas', doc: '1098765432', nac: '2012-07-21', cat: 'Sub-14', acu: 'Carlos Rojas', tel: '3109876543' },
    ],
    pagos: [],
    stats: [],
  });

  /* ============================================================================
   * 2. REFERENCIAS AL DOM
   * Los elementos se buscan una sola vez y se guardan en el objeto dom.
   * ========================================================================== */
  /** Atajo para document.querySelector. */
  const $ = (selector) => document.querySelector(selector);

  /**
   * Referencias a los elementos del DOM, buscadas una sola vez al iniciar.
   * Así no se repite querySelector y, si falta un id en el HTML, el error aparece de inmediato.
   */
  const dom = {
    main: $('main'),
    cards: $('#cards'),
    categoryFilter: $('#fcat'),
    playersBody: $('#t-jug-b'),
    paymentsBody: $('#t-pag-b'),
    statsBody: $('#t-est-b'),
    matchesBody: $('#t-par-b'),
    matchBar: $('#par-filtro'),
    matchName: $('#par-nombre'),
    showAllMatches: $('#par-todos'),
    paymentSelect: $('#s-pag'),
    statSelect: $('#s-est'),
    playerForm: $('#f-jug'),
    paymentForm: $('#f-pag'),
    statForm: $('#f-est'),
    search: $('#fq'),
    nav: $('#nav'),
    orbit: $('.orbit'),
    resSub: $('#res-sub'),
    cards2: $('#cards2'),
    pipeline: $('#pipeline'),
    chart: $('#chart'),
    donut: $('#donut'),
    mini: $('#mini'),
    chips: $('#chips'),
    recent: $('#ultimos'),
    tops: $('#tops'),
    catDonut: $('#catdonut'),
    fichas: $('#fichas'),
    catBars: $('#catbars'),
    themeBtn: $('#theme'),
  };

  /* ============================================================================
   * 3. ESTADO Y PERSISTENCIA
   * El estado es la única fuente de verdad: la pantalla siempre se dibuja desde él.
   * Cada cambio se guarda en localStorage para que sobreviva al cierre del navegador.
   * ========================================================================== */
  /**
   * ESTADO de la aplicación: única fuente de verdad.
   * Todo lo que se ve en pantalla se dibuja a partir de este objeto (ver render).
   */
  let state = loadState();
  /** Jugador cuyos partidos se muestran en el historial (null = todos). */
  let matchFilter = null;

  /**
   * Lee el estado guardado en localStorage; si no existe o está dañado, usa los datos de ejemplo.
   * También migra datos antiguos: el tiempo se guardaba en minutos (m) y ahora en segundos (seg).
   * @returns {Estado}
   */
  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (saved && Array.isArray(saved.jugadores)) {
        // Migración: los datos antiguos guardaban minutos (m); ahora se guardan segundos (seg).
        (saved.stats ?? []).forEach((e) => {
          if (e.seg === undefined) { e.seg = Math.round((e.m ?? 0) * 60); delete e.m; }
        });
        return saved;
      }
    } catch (error) {
      console.warn('No se pudo leer el almacenamiento local:', error);
    }
    return createSeedState();
  }

  /**
   * Guarda el estado completo como JSON. Se llama después de cada cambio.
   * El try/catch evita que la app se rompa si el navegador bloquea el almacenamiento.
   */
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      console.warn('No se pudo guardar en el almacenamiento local:', error);
    }
  }

  /* ============================================================================
   * 4. UTILIDADES
   * Funciones pequeñas y reutilizables, con un solo propósito cada una.
   * ========================================================================== */
  /** Identificador corto y aleatorio para cada registro nuevo. */
  const newId = () => Math.random().toString(36).slice(2, 9);

  /**
   * Convierte caracteres especiales en entidades HTML. Obligatorio antes de insertar texto
   * escrito por el usuario con innerHTML, para evitar inyección de código (XSS).
   * @param {string} text
   * @returns {string}
   */
  const escapeHtml = (text) =>
    String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** Da formato de pesos colombianos: 60000 se muestra como $60.000. */
  const formatCop = (value) => `$${value.toLocaleString('es-CO')}`;
  /** Convierte los campos de un formulario en un objeto { nombreDelCampo: valor }. */
  const readForm = (form) => Object.fromEntries(new FormData(form));
  /** Nombre del jugador a partir de su id, o '(eliminado)' si ya no existe. */
  const playerName = (id) => state.jugadores.find((j) => j.id === id)?.nombre ?? '(eliminado)';
  /** Indica si el jugador tiene un pago registrado para el mes actual. */
  const isPaidUp = (id) => state.pagos.some((p) => p.jug === id && p.mes === CURRENT_MONTH);
  /** Fila de tabla con un mensaje para cuando no hay datos que mostrar. */
  const emptyRow = (cols, text) => `<tr><td colspan="${cols}">${text}</td></tr>`;

  /**
   * Muestra un mensaje temporal (MESSAGE_MS) en el elemento indicado y luego lo borra.
   * @param {string} selector Selector CSS del elemento de mensaje
   * @param {string} text
   */
  function flash(selector, text) {
    const el = $(selector);
    el.textContent = text;
    setTimeout(() => { el.textContent = ''; }, MESSAGE_MS);
  }

  /**
   * Botones Editar y Eliminar de una fila. Llevan atributos data-* (kind, action, id)
   * que permiten resolver todos los clics con un único manejador (delegación de eventos).
   * @param {string} kind Tabla de origen: player, payment, stat o agg
   */
  const rowActions = (kind, id, label) => `<div class="acc">
    <button type="button" class="ed" data-kind="${kind}" data-action="edit" data-id="${id}" aria-label="Editar ${escapeHtml(label)}">Editar</button>
    <button type="button" class="sec" data-kind="${kind}" data-action="delete" data-id="${id}" aria-label="Eliminar ${escapeHtml(label)}">Eliminar</button>
  </div>`;

  /**
   * Confirmación en dos pasos dentro del propio botón: el primer clic pide '¿Seguro?' y el segundo ejecuta.
   * Se evita window.confirm(), que los navegadores bloquean en páginas incrustadas.
   * @returns {boolean} true si ya estaba armado (segundo clic)
   */
  function confirmed(button) {
    if (button.dataset.armed) return true;
    button.dataset.armed = '1';
    button.textContent = '¿Seguro?';
    setTimeout(() => {
      if (!button.isConnected) return;
      delete button.dataset.armed;
      button.textContent = 'Eliminar';
    }, CONFIRM_MS);
    return false;
  }

  /* ============================================================================
   * 5. RENDERIZADO
   * Funciones render*: leen el estado y escriben el HTML de tablas y listas. No modifican el estado.
   * ========================================================================== */
  /** Dibuja la tabla de jugadores aplicando el filtro de categoría y la búsqueda por nombre o documento. */
  function renderPlayers() {
    const category = dom.categoryFilter.value;
    const query = dom.search.value.trim().toLowerCase();
    const players = state.jugadores.filter((j) => (!category || j.cat === category)
      && (!query || j.nombre.toLowerCase().includes(query) || j.doc.includes(query)));
    dom.playersBody.innerHTML = players.length
      ? players.map((j) => {
          const paid = isPaidUp(j.id);
          return `<tr${rowClass(j.id)}>
            <td>${escapeHtml(j.nombre)}</td>
            <td>${j.cat}</td>
            <td>${escapeHtml(j.acu)}<br><small>${escapeHtml(j.tel)}</small></td>
            <td><span class="pill ${paid ? 'ok' : 'mora'}">${paid ? 'Al día' : 'Pendiente'}</span></td>
            <td>${rowActions('player', j.id, j.nombre)}</td>
          </tr>`;
        }).join('')
      : emptyRow(5, 'No hay jugadores en esta categoría. Registre el primero.');
  }

  /** Rellena las listas de jugadores de los formularios de pagos y estadísticas, conservando la selección actual. */
  function renderPlayerSelects() {
    const options = state.jugadores.map((j) => `<option value="${j.id}">${escapeHtml(j.nombre)} (${j.cat})</option>`).join('');
    [dom.paymentSelect, dom.statSelect].forEach((select) => {
      const previous = select.value;
      select.innerHTML = options;
      if (previous) select.value = previous;
    });
  }

  /** Dibuja el historial de pagos (el más reciente primero). */
  function renderPayments() {
    dom.paymentsBody.innerHTML = state.pagos.length
      ? [...state.pagos].reverse().map((p) => `<tr${rowClass(p.id)}>
          <td>${escapeHtml(playerName(p.jug))}</td><td>${p.mes}</td><td>${formatCop(p.val)}</td><td>${p.fec}</td><td>${p.med}</td>
          <td>${rowActions('payment', p.id, `pago de ${playerName(p.jug)} (${p.mes})`)}</td>
        </tr>`).join('')
      : emptyRow(6, 'Aún no hay pagos registrados.');
  }

  /**
   * Suma las estadísticas de todos los partidos de cada jugador.
   * @returns {Object<string, {pj:number, g:number, a:number, r:number, s:number, seg:number}>} Totales por id de jugador (pj = partidos jugados)
   */
  function aggregateStats() {
    const totals = {};
    state.stats.forEach((e) => {
      const t = (totals[e.jug] ??= { pj: 0, g: 0, a: 0, r: 0, s: 0, seg: 0 });
      t.pj += 1;
      ['g', 'a', 'r', 's', 'seg'].forEach((key) => { t[key] += e[key]; });
    });
    return totals;
  }

  /** Dibuja la tabla acumulada por jugador (con el tiempo en formato mm:ss). */
  function renderStats() {
    const entries = Object.entries(aggregateStats());
    dom.statsBody.innerHTML = entries.length
      ? entries.map(([id, t]) => `<tr>
          <td>${escapeHtml(playerName(id))}</td><td>${t.pj}</td><td>${t.g}</td><td>${t.a}</td><td>${t.r}</td><td>${t.s}</td><td>${formatTime(t.seg)}</td>
          <td>${rowActions('agg', id, `estadísticas de ${playerName(id)}`)}</td>
        </tr>`).join('')
      : emptyRow(8, 'Aún no hay estadísticas. Registre el primer partido.');
  }

  /** Dibuja el historial partido a partido, con filtro opcional por jugador. Cada fila se puede editar o eliminar. */
  function renderMatches() {
    const matches = state.stats
      .filter((e) => !matchFilter || e.jug === matchFilter)
      .sort((x, y) => y.fec.localeCompare(x.fec));
    dom.matchBar.hidden = !matchFilter;
    if (matchFilter) dom.matchName.textContent = `Partidos de ${playerName(matchFilter)}`;
    dom.matchesBody.innerHTML = matches.length
      ? matches.map((e) => `<tr${rowClass(e.id)}>
          <td>${escapeHtml(playerName(e.jug))}</td><td>${e.fec}</td><td>${e.g}</td><td>${e.a}</td><td>${e.r}</td><td>${e.s}</td><td>${formatTime(e.seg)}</td>
          <td>${rowActions('stat', e.id, `partido de ${playerName(e.jug)} (${e.fec})`)}</td>
        </tr>`).join('')
      : emptyRow(8, 'No hay partidos registrados.');
  }

  /**
   * Redibuja toda la interfaz a partir del estado. Es el único camino del estado hacia el DOM,
   * por eso la pantalla nunca queda desincronizada. Al final limpia highlightId para que
   * la animación de la fila nueva ocurra una sola vez.
   */
  function render() {
    renderDashboard();
    renderPlayers();
    renderPlayerSelects();
    renderPayments();
    renderStats();
    renderMatches();
    highlightId = null;
  }

  /* ============================================================================
   * 6. DASHBOARD
   * Indicadores, gráficas SVG, donas y vistas. Todo se calcula con los datos guardados.
   * Las gráficas se arman como texto SVG para no depender de librerías externas.
   * ========================================================================== */
  /** Segundos a texto mm:ss. Ejemplo: 260 se muestra como '4:20'. */
  const formatTime = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  /** Texto mm:ss a segundos. Ejemplo: '4:20' devuelve 260. Se asume ya validado con RULES.m. */
  const parseTime = (text) => { const [min, sec] = text.split(':').map(Number); return min * 60 + sec; };
  /** Valores anteriores de cada grupo de tarjetas KPI, para animar el contador desde donde estaba. */
  const prevKpis = new Map();
  /** Comparador para ordenar registros por fecha, del más reciente al más antiguo. */
  const byDateDesc = (a, b) => b.fec.localeCompare(a.fec);
  /** Suma un campo numérico (g, a, r, s o seg) de todas las estadísticas. */
  const sumBy = (key) => state.stats.reduce((total, e) => total + e[key], 0);
  /** Estado de la interfaz del dashboard: tipo de gráfica ('linea' o 'barras'). */
  let chartType = 'linea';
  /** Cuántos partidos recientes muestra la gráfica (0 = todos). */
  let chartRange = DEFAULT_MATCHES;
  /** Filtro de medio de pago en 'Pagos recientes' ('' = todos). */
  let payFilter = '';
  /** Datos que está dibujando la gráfica; los usa el tooltip para saber qué mostrar. */
  let chartData = [];
  /** Posición horizontal (en unidades del viewBox) del punto i de la gráfica. Reparte los puntos de forma uniforme. */
  const chartX = (i) => CHART.P + (i * (CHART.W - 2 * CHART.P)) / (chartData.length - 1);

  /**
   * Agrupa las estadísticas por fecha de partido.
   * @param {number} limit Cuántas fechas recientes devolver (0 = todas)
   */
  function matchTotals(limit = DEFAULT_MATCHES) {
    const byDate = {};
    state.stats.forEach((e) => {
      const day = (byDate[e.fec] ??= { fec: e.fec, g: 0, a: 0, r: 0, s: 0, seg: 0 });
      ['g', 'a', 'r', 's', 'seg'].forEach((key) => { day[key] += e[key]; });
    });
    const days = Object.values(byDate).sort((x, y) => x.fec.localeCompare(y.fec));
    return limit > 0 ? days.slice(-limit) : days;
  }

  /**
   * Recaudo de los últimos MONTHS_IN_TREND meses, del más antiguo al más reciente (el último es el mes actual).
   * Alimenta la minigráfica y la variación respecto al mes anterior.
   */
  function monthlySeries() {
    return Array.from({ length: MONTHS_IN_TREND }, (_, k) => {
      const d = new Date();
      d.setDate(1);
      d.setMonth(d.getMonth() - (MONTHS_IN_TREND - 1 - k));
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      return state.pagos.filter((p) => p.mes === month).reduce((sum, p) => sum + p.val, 0);
    });
  }

  /** Meta mensual (jugadores x cuota), lo recaudado y el porcentaje cumplido (máximo 100). */
  function monthGoal() {
    const goal = state.jugadores.length * MONTHLY_FEE;
    const paid = state.pagos.filter((p) => p.mes === CURRENT_MONTH).reduce((sum, p) => sum + p.val, 0);
    return { goal, paid, pct: goal ? Math.min(Math.round((paid / goal) * 100), 100) : 0 };
  }

  /**
   * Minigráfica de tendencia en SVG. Escala los valores al alto del viewBox. Devuelve '' si hay menos de 2 datos.
   * @param {number[]|null} values
   */
  function spark(values) {
    if (!values || values.length < 2) return '';
    const max = Math.max(...values, 1);
    const points = values.map((v, i) => `${(i * 100) / (values.length - 1)},${28 - (v * 26) / max}`).join(' ');
    return `<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polyline points="${points}"/></svg>`;
  }

  /**
   * Dona en SVG. Cada arco es un círculo con pathLength=100, así stroke-dasharray se expresa directamente en porcentaje.
   * @param {Array<[number, string]>} parts Pares [valor, claseDeColor]
   * @param {string} center Texto del centro
   * @param {number} total Valor que equivale al 100 %
   */
  function donut(parts, center, total = parts.reduce((sum, [v]) => sum + v, 0) || 1) {
    let used = 0; // porcentaje ya dibujado: desplaza el inicio de cada arco (dashoffset negativo)
    const arcs = parts.map(([value, cls]) => {
      const pct = (value / total) * 100;
      const arc = `<circle class="arco ${cls}" cx="60" cy="60" r="48" pathLength="100" stroke-dasharray="${pct} ${100 - pct}" stroke-dashoffset="${-used}" transform="rotate(-90 60 60)"/>`;
      used += pct;
      return arc;
    }).join('');
    return `<svg viewBox="0 0 120 120" role="img" aria-label="${center}"><circle class="d-bg" cx="60" cy="60" r="48"/>${arcs}<text x="60" y="68" text-anchor="middle">${center}</text></svg>`;
  }

  /**
   * Dibuja tarjetas KPI y anima sus números desde el valor anterior.
   * @param {HTMLElement} container
   * @param {Array} items Cada uno: [icono, título, valor, formato, serie, insignia, subtítulo]
   */
  function renderKpis(container, items) {
    container.innerHTML = items.map(([icon, label, , , series, badge, sub]) =>
      `<div class="kpi"><div class="kpi-top"><i class="ico" aria-hidden="true">${icon}</i><span>${label}</span>${badge ? `<em class="badge${badge.startsWith('−') ? ' baja' : ''}">${badge}</em>` : ''}</div><b></b><small>${sub}</small>${spark(series)}</div>`).join('');
    const before = prevKpis.get(container) ?? [];
    container.querySelectorAll('b').forEach((el, i) => countUp(el, before[i] ?? 0, items[i][2], items[i][3]));
    prevKpis.set(container, items.map((item) => item[2]));
  }

  /** Dibuja las cuatro etapas de pensiones del mes: inscritos, pendientes, al día y recaudado. */
  function renderPipeline(total, ok) {
    const { goal, paid } = monthGoal();
    const stages = [
      ['Inscritos', total, total, total, 'jugadores en el club'],
      ['Pendientes', total - ok, total - ok, total, 'sin pago este mes'],
      ['Al día', ok, ok, total, 'pensión pagada'],
      ['Recaudado', formatCop(paid), paid, goal, 'de la meta mensual'],
    ];
    dom.pipeline.innerHTML = stages.map(([label, shown, value, max, sub], i) =>
      `<div class="etapa${i === 2 ? ' sel' : ''}"><span>${label}</span><b>${shown}</b><progress max="${max || 1}" value="${value}" aria-label="${label}"></progress><small>${sub}</small></div>`).join('');
  }

  /** Dibuja la gráfica de goles y asistencias (líneas o barras) en SVG. Necesita al menos 2 fechas. */
  function renderChart() {
    chartData = matchTotals(chartRange);
    if (chartData.length < 2) {
      dom.chart.innerHTML = '<p class="vacio">Registre al menos dos fechas de partido para ver la gráfica.</p>';
      return;
    }
    const { W, H, P } = CHART;
    const max = Math.max(1, ...chartData.flatMap((d) => [d.g, d.a]));
    const y = (v) => H - P - (v * (H - 2 * P)) / max;
    const line = (key) => chartData.map((d, i) => `${chartX(i)},${y(d[key])}`).join(' ');
    const bw = Math.min(16, ((W - 2 * P) / (chartData.length - 1)) * 0.28);
    const marks = chartType === 'barras'
      ? chartData.map((d, i) => `<rect class="b-g" x="${chartX(i) - bw - 1}" y="${y(d.g)}" width="${bw}" height="${H - P - y(d.g)}" rx="3"/><rect class="b-a" x="${chartX(i) + 1}" y="${y(d.a)}" width="${bw}" height="${H - P - y(d.a)}" rx="3"/>`).join('')
      : `<polyline class="l-g" points="${line('g')}"/><polyline class="l-a" points="${line('a')}"/>`
        + chartData.map((d, i) => `<circle class="p-g" cx="${chartX(i)}" cy="${y(d.g)}" r="4"/><circle class="p-a" cx="${chartX(i)}" cy="${y(d.a)}" r="4"/>`).join('');
    const labels = chartData.map((d, i) => `<text class="eje" x="${chartX(i)}" y="${H - 6}" text-anchor="middle">${d.fec.slice(5)}</text>`).join('');
    dom.chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Goles y asistencias por partido">
      <line class="cursor" x1="0" x2="0" y1="${P / 2}" y2="${H - P}"/>${marks}${labels}</svg><div class="tt"></div>
      <p class="leyenda"><span class="k-g">Goles</span><span class="k-a">Asistencias</span></p>`;
  }

  /** Tooltip de la gráfica: busca el partido más cercano al puntero, mueve la guía vertical y muestra sus valores. */
  function onChartMove(event) {
    const svg = dom.chart.querySelector('svg');
    if (!svg || chartData.length < 2) return;
    const box = svg.getBoundingClientRect();
    const ratio = Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1);
    const i = Math.round(ratio * (chartData.length - 1));
    const cx = chartX(i);
    const cursor = svg.querySelector('.cursor');
    cursor.setAttribute('x1', cx);
    cursor.setAttribute('x2', cx);
    cursor.classList.add('on');
    const tip = dom.chart.querySelector('.tt');
    tip.innerHTML = `<b>${chartData[i].fec}</b><br>Goles: ${chartData[i].g} · Asistencias: ${chartData[i].a}`;
    tip.style.left = `${(cx / CHART.W) * 100}%`;
    tip.classList.add('on');
  }

  /** Oculta la guía y el tooltip cuando el puntero sale de la gráfica. */
  function hideChartTip() {
    dom.chart.querySelectorAll('.on').forEach((el) => el.classList.remove('on'));
  }

  /** Dibuja la dona de meta del mes y los cuatro datos de apoyo (recaudado, restante, meta y al día). */
  function renderGoal(ok, total) {
    const { goal, paid, pct } = monthGoal();
    dom.donut.innerHTML = donut([[Math.min(paid, goal), 'seg0']], `${pct}%`, goal || 1);
    const mini = [['Recaudado', formatCop(paid)], ['Restante', formatCop(Math.max(goal - paid, 0))], ['Meta', formatCop(goal)], ['Al día', `${ok}/${total}`]];
    dom.mini.innerHTML = mini.map(([key, value]) => `<div><small>${key}</small><b>${value}</b></div>`).join('');
  }

  /** Dibuja los chips de filtro por medio de pago y la tabla de pagos recientes. */
  function renderRecent() {
    const count = (medio) => state.pagos.filter((p) => !medio || p.med === medio).length;
    dom.chips.innerHTML = ['', 'Efectivo', 'Transferencia', 'Nequi'].map((medio) =>
      `<button type="button" class="chip" data-chip="${medio}" aria-pressed="${payFilter === medio}">${medio || 'Todos'} <i>${count(medio)}</i></button>`).join('');
    const rows = state.pagos.filter((p) => !payFilter || p.med === payFilter).sort(byDateDesc).slice(0, RECENT_PAYMENTS);
    dom.recent.innerHTML = rows.length
      ? rows.map((p) => `<tr><td>${escapeHtml(playerName(p.jug))}</td><td>${p.mes}</td><td>${formatCop(p.val)}</td><td>${p.fec}</td><td><span class="pill ok">${p.med}</span></td></tr>`).join('')
      : emptyRow(5, 'No hay pagos para este filtro.');
  }

  /**
   * Lista de barras con los TOP_LIST_SIZE mejores jugadores según un campo (goles, asistencias o recuperaciones).
   * @param {string} title
   * @param {string} key Campo de la estadística a sumar
   */
  function barList(title, key) {
    const totals = {};
    state.stats.forEach((e) => { totals[e.jug] = (totals[e.jug] ?? 0) + e[key]; });
    const top = Object.entries(totals).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, TOP_LIST_SIZE);
    const rows = top.map(([id, v]) => `<div class="fila"><span>${escapeHtml(playerName(id))}</span><progress max="${top[0][1]}" value="${v}" aria-label="${escapeHtml(playerName(id))}"></progress><b>${v}</b></div>`).join('');
    return `<h4>${title}</h4>${rows || '<p class="vacio">Sin datos todavía.</p>'}`;
  }

  /** Dibuja los rankings de jugadores y la dona de goles por categoría. */
  function renderTops() {
    dom.tops.innerHTML = barList('Top goleadores', 'g') + barList('Top asistentes', 'a') + barList('Más recuperaciones', 'r');
    const byCat = {};
    state.stats.forEach((e) => {
      const cat = state.jugadores.find((j) => j.id === e.jug)?.cat;
      if (cat) byCat[cat] = (byCat[cat] ?? 0) + e.g;
    });
    const parts = Object.entries(byCat).filter(([, v]) => v > 0);
    dom.catDonut.innerHTML = parts.length
      ? `${donut(parts.map(([, v], i) => [v, `seg${i % PALETTE_SIZE}`]), String(sumBy('g')))}<ul class="leyenda2">${parts.map(([cat, v], i) => `<li><i class="pto seg${i % PALETTE_SIZE}"></i>${cat}<b>${v}</b></li>`).join('')}</ul>`
      : '<p class="vacio">Aún no hay goles registrados.</p>';
  }

  /** Dibuja una ficha por jugador (tono cálido si debe la pensión) y el avance de pensión por categoría. */
  function renderFichas() {
    dom.fichas.innerHTML = state.jugadores.length
      ? state.jugadores.map((j) => {
          const paid = isPaidUp(j.id);
          const last = state.pagos.filter((p) => p.jug === j.id).sort(byDateDesc)[0];
          return `<article class="ficha${paid ? '' : ' pend'}"><small>${j.cat}</small><b>${escapeHtml(j.nombre)}</b><span class="pill ${paid ? 'ok' : 'mora'}">${paid ? 'Al día' : 'Pendiente'}</span><small>${last ? `Último pago: ${last.fec}` : 'Sin pagos registrados'}</small></article>`;
        }).join('')
      : '<p class="vacio">Sin jugadores registrados.</p>';
    const cats = [...new Set(state.jugadores.map((j) => j.cat))].sort((a, b) => parseInt(a.slice(4), 10) - parseInt(b.slice(4), 10));
    dom.catBars.innerHTML = cats.map((cat) => {
      const list = state.jugadores.filter((j) => j.cat === cat);
      const ok = list.filter((j) => isPaidUp(j.id)).length;
      return `<div class="fila"><span>${cat}</span><progress max="${list.length}" value="${ok}" aria-label="${cat}: ${ok} de ${list.length} al día"></progress><b>${ok}/${list.length}</b></div>`;
    }).join('') || '<p class="vacio">Sin jugadores registrados.</p>';
  }

  /** Calcula los indicadores y dibuja todas las vistas del dashboard. */
  function renderDashboard() {
    const total = state.jugadores.length;
    const ok = state.jugadores.filter((j) => isPaidUp(j.id)).length;
    dom.resSub.textContent = `${total} jugadores · ${ok} con pensión al día · ${CURRENT_MONTH}`;
    const revenue = monthlySeries();
    const [prev, cur] = revenue.slice(-2);
    const delta = prev ? Math.round(((cur - prev) / prev) * 100) : null;
    const days = matchTotals();
    const games = matchTotals(0).length;
    renderKpis(dom.cards, [
      ['👥', 'Jugadores', total, String, null, '', `${ok} con pensión al día`],
      ['💰', 'Recaudo del mes', cur, formatCop, revenue, delta === null ? '' : `${delta >= 0 ? '+' : '−'}${Math.abs(delta)}%`, 'vs. mes anterior'],
      ['⚽', 'Goles', sumBy('g'), String, days.map((d) => d.g), '', `${games} partidos`],
      ['🎯', 'Asistencias', sumBy('a'), String, days.map((d) => d.a), '', 'por fecha de partido'],
    ]);
    renderKpis(dom.cards2, [
      ['🥅', 'Remates al arco', sumBy('s'), String, days.map((d) => d.s), '', 'acumulados'],
      ['🛡️', 'Recuperaciones', sumBy('r'), String, days.map((d) => d.r), '', 'acumuladas'],
      ['⏱️', 'Tiempo jugado', sumBy('seg'), formatTime, days.map((d) => d.seg), '', 'mm:ss acumulado'],
      ['📅', 'Partidos', games, String, null, '', 'fechas registradas'],
    ]);
    renderPipeline(total, ok);
    renderChart();
    renderGoal(ok, total);
    renderRecent();
    renderTops();
    renderFichas();
  }

  /**
   * Cambia de vista: marca la pestaña activa, muestra solo su panel y reinicia la animación de entrada.
   * @param {string} name resumen, rendimiento o pensiones
   */
  function showView(name) {
    document.querySelectorAll('.orbit [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.vista === name)));
    document.querySelectorAll('.orbit .vista').forEach((view) => {
      const active = view.dataset.vista === name;
      view.hidden = !active;
      if (active) {
        // Quitar la clase, forzar un reflow (offsetWidth) y volver a ponerla reinicia la animación CSS.
        view.classList.remove('entra');
        void view.offsetWidth;
        view.classList.add('entra');
      }
    });
  }

  /** Marca con aria-pressed el botón activo de un grupo (tipo de gráfica o rango de partidos). */
  const syncPressed = (attr, value) => document.querySelectorAll(`[data-${attr}]`).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === value)));

  /** Descarga los jugadores como archivo CSV: arma el texto, lo convierte en Blob y simula un clic en un enlace temporal. */
  function exportCsv() {
    const rows = [['Nombre', 'Documento', 'Categoría', 'Acudiente', 'Teléfono', 'Pensión del mes'],
      ...state.jugadores.map((j) => [j.nombre, j.doc, j.cat, j.acu, j.tel, isPaidUp(j.id) ? 'Al día' : 'Pendiente'])];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    // Enlace temporal que se pulsa por código para descargar el Blob.
    // El BOM (\ufeff) al inicio hace que Excel reconozca los acentos.
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' }));
    link.download = 'jugadores.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  }

  /**
   * Un único manejador de clics para todo el dashboard (delegación de eventos):
   * decide por atributos data-* qué botón se pulsó.
   */
  function onDashClick(event) {
    const el = event.target.closest('button');
    if (!el) return;
    if (el.matches('[role="tab"]')) showView(el.dataset.vista);
    else if (el.dataset.tipo) { chartType = el.dataset.tipo; syncPressed('tipo', chartType); renderChart(); }
    else if (el.dataset.rango) { chartRange = Number(el.dataset.rango); syncPressed('rango', el.dataset.rango); renderChart(); }
    else if (el.dataset.chip !== undefined) { payFilter = el.dataset.chip; renderRecent(); }
    else if (el.id === 'csv') exportCsv();
  }

  /* ============================================================================
   * 7. EDICIÓN DE FORMULARIOS
   * Un mismo formulario sirve para crear y para editar: en modo edición guarda el id en data-edit-id.
   * ========================================================================== */
  /** Botón de envío del formulario. */
  const submitButton = (form) => form.querySelector('[type="submit"]');

  /**
   * Pasa un registro al formulario y activa el modo edición (guarda su id en data-edit-id).
   * @param {HTMLFormElement} form
   * @param {Object} record Jugador, pago o estadística a editar
   */
  function startEdit(form, record) {
    Object.entries(record).forEach(([key, value]) => {
      const field = form.elements[key];
      if (field && key !== 'id') field.value = value;
    });
    form.dataset.editId = record.id;
    if (record.seg !== undefined) form.elements.m.value = formatTime(record.seg);
    validateForm(form);
    submitButton(form).textContent = 'Guardar cambios';
    form.querySelector('[data-cancel]').hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    form.querySelector('input, select').focus({ preventScroll: true });
  }

  /** Vuelve el formulario a modo 'nuevo registro': limpia campos y errores, quita el modo edición y restaura el texto del botón. */
  function resetForm(form) {
    form.reset();
    clearValidation(form);
    delete form.dataset.editId;
    submitButton(form).textContent = submitButton(form).dataset.label;
    form.querySelector('[data-cancel]').hidden = true;
    if (form === dom.paymentForm) form.elements.mes.value = CURRENT_MONTH;
  }

  /** Cancela la edición de formularios cuyo registro ya no existe (por ejemplo, se eliminó desde otra pestaña). */
  function syncEdits() {
    [[dom.playerForm, state.jugadores], [dom.paymentForm, state.pagos], [dom.statForm, state.stats]].forEach(([form, list]) => {
      if (form.dataset.editId && !list.some((item) => item.id === form.dataset.editId)) resetForm(form);
    });
  }

  /**
   * Crea o actualiza (update + insert). Con editId modifica el registro existente; sin él, agrega uno con id nuevo.
   * Guarda en highlightId el registro afectado para resaltar su fila.
   * @param {Array} list Lista del estado a modificar
   * @param {Object} fields Campos del registro (sin id)
   * @param {string} [editId]
   */
  function upsert(list, fields, editId) {
    if (editId) {
      Object.assign(list.find((item) => item.id === editId), fields);
      highlightId = editId;
    } else {
      highlightId = newId();
      list.push({ id: highlightId, ...fields });
    }
  }

  /** Cierra un guardado: persiste, limpia el formulario, redibuja y avisa al usuario. */
  function finishSave(form, messageSelector, text) {
    saveState();
    resetForm(form);
    render();
    flash(messageSelector, text);
  }

  /* ============================================================================
   * 8. ENVÍO DE FORMULARIOS
   * Cada manejador valida (la validación HTML corre antes del submit), guarda y redibuja.
   * ========================================================================== */
  /** Envío del formulario de jugadores: valida, comprueba documento repetido y crea o actualiza. */
  function onPlayerSubmit(event) {
    event.preventDefault();
    const form = event.target;
    if (!validateForm(form)) {
      form.querySelector('.campo-error')?.focus();
      return;
    }
    const data = readForm(form);
    const editId = form.dataset.editId;
    if (state.jugadores.some((j) => j.doc === data.doc && j.id !== editId)) {
      flash('#m-jug', 'Ya existe un jugador con ese documento.');
      return;
    }
    upsert(state.jugadores, {
      nombre: data.nombre.trim(), doc: data.doc, nac: data.nac, cat: data.cat, acu: data.acu.trim(), tel: data.tel,
    }, editId);
    finishSave(form, '#m-jug', editId ? 'Jugador actualizado.' : 'Jugador registrado.');
  }

  /** Envío del formulario de pagos: valida, impide pagar dos veces el mismo mes y crea o actualiza. */
  function onPaymentSubmit(event) {
    event.preventDefault();
    const form = event.target;
    if (!validateForm(form)) {
      form.querySelector('.campo-error')?.focus();
      return;
    }
    const data = readForm(form);
    const editId = form.dataset.editId;
    if (state.pagos.some((p) => p.jug === data.jug && p.mes === data.mes && p.id !== editId)) {
      flash('#m-pag', 'Ese mes ya está pagado.');
      return;
    }
    upsert(state.pagos, { jug: data.jug, mes: data.mes, val: Number(data.val), fec: data.fec, med: data.med }, editId);
    finishSave(form, '#m-pag', editId ? 'Pago actualizado.' : 'Pago guardado.');
  }

  /** Envío del formulario de estadísticas: valida y guarda; el tiempo mm:ss se convierte a segundos. */
  function onStatSubmit(event) {
    event.preventDefault();
    const form = event.target;
    if (!validateForm(form)) {
      form.querySelector('.campo-error')?.focus();
      return;
    }
    const data = readForm(form);
    const editId = form.dataset.editId;
    upsert(state.stats, {
      jug: data.jug, fec: data.fec,
      g: Number(data.g), a: Number(data.a), r: Number(data.r), s: Number(data.s), seg: parseTime(data.m),
    }, editId);
    finishSave(form, '#m-est', editId ? 'Estadística actualizada.' : 'Estadística guardada.');
  }

  /* ============================================================================
   * 9. ACCIONES DE LAS TABLAS
   * Editar y eliminar usan delegación de eventos: un solo manejador para todas las filas,
   * incluso las que se crean después de cargar la página.
   * ========================================================================== */
  /** Busca un registro por id dentro de una lista. */
  const findById = (list, id) => list.find((item) => item.id === id);

  /**
   * Mapa tabla -> acción -> función. Evita una cadena de if/else: onActionClick solo busca aquí lo que debe hacer.
   * En 'agg' (acumulado), editar abre sus partidos y eliminar borra todas sus estadísticas.
   */
  const actionHandlers = {
    player: {
      edit: (id) => startEdit(dom.playerForm, findById(state.jugadores, id)),
      delete: (id) => {
        state.jugadores = state.jugadores.filter((j) => j.id !== id);
        state.pagos = state.pagos.filter((p) => p.jug !== id);
        state.stats = state.stats.filter((s) => s.jug !== id);
        if (matchFilter === id) matchFilter = null;
      },
    },
    payment: {
      edit: (id) => startEdit(dom.paymentForm, findById(state.pagos, id)),
      delete: (id) => { state.pagos = state.pagos.filter((p) => p.id !== id); },
    },
    stat: {
      edit: (id) => startEdit(dom.statForm, findById(state.stats, id)),
      delete: (id) => { state.stats = state.stats.filter((s) => s.id !== id); },
    },
    // Fila acumulada: "editar" abre sus partidos; "eliminar" borra todos sus partidos.
    agg: {
      edit: (id) => {
        matchFilter = id;
        renderMatches();
        dom.matchBar.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
      delete: (id) => {
        state.stats = state.stats.filter((s) => s.jug !== id);
        if (matchFilter === id) matchFilter = null;
      },
    },
  };

  /**
   * Manejador único de Editar/Eliminar para todas las tablas (delegación de eventos).
   * Eliminar exige confirmación en dos pasos antes de modificar el estado.
   */
  function onActionClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const { kind, action, id } = button.dataset;
    if (action === 'delete') {
      if (!confirmed(button)) return;
      actionHandlers[kind].delete(id);
      saveState();
      syncEdits();
      render();
    } else {
      actionHandlers[kind].edit(id);
    }
  }

  /* ============================================================================
   * 10. INTERFAZ
   * Animaciones, validación en vivo, tema, filtros de sesión, sincronización entre pestañas y la linterna del menú.
   * ========================================================================== */
  /** True si el usuario pidió reducir el movimiento en su sistema; en ese caso se omiten las animaciones de JavaScript. */
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** Id del último registro creado o editado, para resaltar su fila con una animación. */
  let highlightId = null;

  /** Añade la clase de animación a la fila recién guardada. */
  const rowClass = (id) => (id === highlightId ? ' class="nueva"' : '');
  /**
   * Retrasa fn hasta que pasen ms sin nuevas llamadas. Evita filtrar en cada tecla.
   * @param {Function} fn
   * @param {number} ms
   */
  const debounce = (fn, ms = SEARCH_DEBOUNCE_MS) => {
    let timer;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
  };

  /**
   * Anima un número de `from` a `to` en COUNT_UP_MS. Sin animación si se prefiere menos movimiento.
   * @param {HTMLElement} el
   * @param {Function} fmt Formato del número mostrado
   */
  function countUp(el, from, to, fmt = String) {
    if (reduceMotion || from === to) { el.textContent = fmt(to); return; }
    const start = performance.now(); // requestAnimationFrame sincroniza cada paso con el refresco de pantalla
    const step = (now) => {
      const progress = Math.min((now - start) / COUNT_UP_MS, 1);
      el.textContent = fmt(Math.round(from + (to - from) * progress));
      if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /* --- Validación avanzada ---
   * Expresiones regulares, reglas cruzadas entre campos y mensajes en tiempo real. */
  /** Regla para nombres: solo letras (con tildes y ñ), espacios y apóstrofe, entre 5 y 60 caracteres. */
  const NAME_RULE = { re: /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ' ]{5,60}$/, msg: 'Use solo letras y espacios (5 a 60 caracteres).' };
  /**
   * Reglas de formato por nombre de campo: una expresión regular y su mensaje de error.
   * Al ser datos y no código, agregar una regla nueva no exige tocar la lógica de validación.
   */
  const RULES = {
    nombre: NAME_RULE,
    acu: NAME_RULE,
    doc: { re: /^\d{6,12}$/, msg: 'Solo dígitos, entre 6 y 12.' },
    tel: { re: /^3\d{9}$/, msg: 'Celular de 10 dígitos que empiece por 3.' },
    m: { re: /^(?:[0-5]?\d:[0-5]\d|60:00)$/, msg: 'Use el formato mm:ss, por ejemplo 4:20 (máximo 60:00).' },
  };
  /** Campos que deben revalidarse cuando cambia otro (regla cruzada): al cambiar nac se revisa cat; al cambiar g se revisa s. */
  const LINKED = { nac: 'cat', g: 's' };
  /** Reglas que dependen de otros datos. Cada función recibe el valor y el formulario, y devuelve '' si es válido o el mensaje de error. */
  const CROSS = {
    cat: (value, form) => {
      const born = form.elements.nac.value;
      if (!born || !value) return '';
      const age = CURRENT_YEAR - Number(born.slice(0, 4));
      const max = Number(value.slice(4));
      return age > max || age < max - 3 ? `Con ${age} años no corresponde a ${value} (${max - 3} a ${max} años).` : '';
    },
    doc: (value, form) => (state.jugadores.some((j) => j.doc === value && j.id !== form.dataset.editId)
      ? 'Ya existe un jugador con ese documento.' : ''),
    s: (value, form) => (Number(value) < Number(form.elements.g.value)
      ? 'Los remates al arco no pueden ser menos que los goles.' : ''),
    fec: (value) => (value > TODAY ? 'La fecha no puede ser futura.' : ''),
  };

  /**
   * Valida un campo, muestra el mensaje y marca el campo como válido o inválido.
   * @param {HTMLInputElement|HTMLSelectElement} field
   * @param {HTMLFormElement} form
   * @returns {boolean} true si es válido
   */
  function validateField(field, form) {
    field.setCustomValidity(''); // limpiar el error anterior; si no, el campo seguiría contándose como inválido
    const value = field.value.trim();
    const rule = RULES[field.name];
    let message = '';
    // Orden de comprobación: 1) obligatorio, 2) formato con regex, 3) atributos HTML (min, max, pattern), 4) reglas cruzadas
    if (field.required && !value) message = 'Este campo es obligatorio.';
    else if (rule && !rule.re.test(value)) message = rule.msg;
    else if (!field.validity.valid) message = field.validationMessage;
    else message = CROSS[field.name]?.(value, form) ?? '';
    field.setCustomValidity(message);
    showError(field, message);
    return message === '';
  }

  /** Refleja el resultado de la validación: texto de error, clase de color y aria-invalid para lectores de pantalla. */
  function showError(field, message) {
    field.parentElement.querySelector('.err').textContent = message;
    field.classList.toggle('campo-error', message !== '');
    field.classList.toggle('campo-ok', message === '' && field.value !== '');
    field.setAttribute('aria-invalid', String(message !== ''));
  }

  /** Controles del formulario que tienen name (excluye botones). */
  const namedFields = (form) => [...form.elements].filter((el) => el.name);
  /** Valida todos los campos (todos, para que aparezcan todos los errores a la vez). @returns {boolean} true si el formulario es válido */
  const validateForm = (form) => namedFields(form).map((f) => validateField(f, form)).every(Boolean);

  /** Quita errores y marcas de validación de un formulario (al reiniciarlo). */
  function clearValidation(form) {
    namedFields(form).forEach((field) => {
      field.setCustomValidity('');
      field.classList.remove('campo-error', 'campo-ok');
      field.removeAttribute('aria-invalid');
      field.parentElement.querySelector('.err').textContent = '';
    });
  }

  /**
   * Prepara un formulario: crea el contenedor de error de cada campo (createElement), enlaza aria-describedby
   * y activa la validación en vivo (input y blur). Con noValidate los mensajes los controla JavaScript.
   */
  function setupValidation(form) {
    form.noValidate = true; // los mensajes los gestiona JavaScript
    namedFields(form).forEach((field) => {
      const out = document.createElement('small');
      out.className = 'err';
      out.id = `err-${form.id}-${field.name}`;
      out.setAttribute('aria-live', 'polite');
      field.parentElement.append(out);
      field.setAttribute('aria-describedby', out.id);
      const check = () => {
        validateField(field, form);
        const linked = form.elements[LINKED[field.name]];
        if (linked && linked.value !== '') validateField(linked, form);
      };
      field.addEventListener('input', check);
      field.addEventListener('blur', check);
    });
  }

  /* --- Tema (auto / claro / oscuro) ---
   * La elección se guarda en localStorage para recordarla en la próxima visita. */
  /** Orden en que el botón recorre los temas. */
  const THEMES = ['auto', 'light', 'dark'];
  /** Texto que muestra el botón de tema. */
  const THEME_LABEL = { auto: 'Auto', light: 'Claro', dark: 'Oscuro' };

  /** Aplica el tema: auto quita data-theme (manda el sistema); claro u oscuro lo fuerzan. Actualiza el texto del botón. */
  function applyTheme(theme) {
    if (theme === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    dom.themeBtn.dataset.theme = theme;
    dom.themeBtn.textContent = `Tema: ${THEME_LABEL[theme]}`;
  }

  /** Lee el tema guardado, lo aplica y conecta el botón para cambiarlo y guardarlo en localStorage. */
  function initTheme() {
    let saved = 'auto';
    try { saved = localStorage.getItem(THEME_KEY) || 'auto'; } catch (error) { /* sin almacenamiento */ }
    applyTheme(THEMES.includes(saved) ? saved : 'auto');
    dom.themeBtn.addEventListener('click', () => {
      const next = THEMES[(THEMES.indexOf(dom.themeBtn.dataset.theme) + 1) % THEMES.length];
      applyTheme(next);
      try { localStorage.setItem(THEME_KEY, next); } catch (error) { /* sin almacenamiento */ }
    });
  }

  /* --- Filtros de sesión ---
   * sessionStorage guarda lo mismo que localStorage pero se borra al cerrar la pestaña. */
  /** Guarda en sessionStorage el filtro de categoría y el texto de búsqueda (duran lo que dure la pestaña). */
  function saveUi() {
    try { sessionStorage.setItem(UI_KEY, JSON.stringify({ cat: dom.categoryFilter.value, q: dom.search.value })); } catch (error) { /* ignorar */ }
  }

  /** Recupera de sessionStorage los filtros de la sesión. */
  function restoreUi() {
    try {
      const ui = JSON.parse(sessionStorage.getItem(UI_KEY)) || {};
      dom.categoryFilter.value = ui.cat ?? '';
      dom.search.value = ui.q ?? '';
    } catch (error) { /* ignorar */ }
  }

  /* --- Sincronización entre pestañas ---
   * El evento storage avisa a las demás pestañas del mismo sitio cuando cambian los datos. */
  /**
   * Sincronización entre pestañas: el evento storage se dispara en las demás pestañas cuando una guarda.
   * Aquí se recarga el estado y se redibuja.
   */
  function onStorageSync(event) {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    state = loadState();
    syncEdits();
    render();
  }

  /* --- Menú: sección activa --- */
  /** Resalta en el menú la sección visible usando IntersectionObserver (no necesita escuchar el scroll). */
  function initScrollSpy() {
    const links = [...document.querySelectorAll('nav a[href^="#"]')];
    const observer = new IntersectionObserver((entries) => {
      entries.filter((e) => e.isIntersecting).forEach((e) => {
        links.forEach((a) => a.classList.toggle('activo', a.hash === `#${e.target.id}`));
        if (!dom.nav.matches(':hover')) aimAtLink(dom.nav.querySelector('a.activo'));
      });
    }, { rootMargin: '-40% 0px -55% 0px' });
    document.querySelectorAll('main section[id]').forEach((section) => observer.observe(section));
  }

  /* --- Linterna del menú ---
   * El haz de luz apunta al enlace activo o sigue al puntero. */
  /** Medidas de la lámpara: pivotY (punto de giro), reach (distancia hasta la lente), minDy (distancia vertical mínima) y maxAngle (giro máximo). */
  const LAMP = { pivotY: 14, reach: 34, minDy: 24, maxAngle: 70 };

  /**
   * Gira la lámpara y alarga el haz hacia el punto (x, y) relativo al menú.
   * JavaScript solo calcula; CSS anima con las variables --ang y --len.
   * @param {number} x
   * @param {number} y
   */
  function aimAt(x, y) {
    const dx = x - dom.nav.clientWidth / 2;
    const dy = Math.max(y - LAMP.pivotY, LAMP.minDy);
    // Math.atan2(dx, dy) da el ángulo hacia el objetivo; el signo se invierte porque en CSS rotate() positivo gira en sentido horario.
    // Se limita a +-maxAngle para que la lámpara no se voltee.
    const angle = Math.max(-LAMP.maxAngle, Math.min(LAMP.maxAngle, (-Math.atan2(dx, dy) * 180) / Math.PI));
    dom.nav.style.setProperty('--ang', `${angle}deg`);
    dom.nav.style.setProperty('--len', `${Math.max(Math.hypot(dx, dy) - LAMP.reach, 20)}px`);
  }

  /** Apunta la lámpara al centro de un enlace del menú. */
  function aimAtLink(link) {
    if (!link) return;
    const nav = dom.nav.getBoundingClientRect();
    const box = link.getBoundingClientRect();
    aimAt(box.left + box.width / 2 - nav.left, box.top + box.height / 2 - nav.top);
  }

  /** Conecta la linterna: sigue al puntero sobre el menú y vuelve al enlace activo al salir (también con foco de teclado). */
  function initSpotlight() {
    const active = () => dom.nav.querySelector('a.activo') ?? dom.nav.querySelector('a');
    dom.nav.addEventListener('pointermove', (event) => {
      const nav = dom.nav.getBoundingClientRect();
      aimAt(event.clientX - nav.left, event.clientY - nav.top);
    });
    dom.nav.addEventListener('pointerleave', () => aimAtLink(active()));
    dom.nav.addEventListener('focusin', (event) => { if (event.target.matches('a')) aimAtLink(event.target); });
    dom.nav.addEventListener('focusout', () => aimAtLink(active()));
    window.addEventListener('resize', debounce(() => aimAtLink(active()), 100));
    aimAtLink(active());
  }

  /* ============================================================================
   * 11. INICIO
   * Conecta los eventos y dibuja por primera vez.
   * ========================================================================== */
  /**
   * Punto de entrada: conecta eventos, restaura preferencias y dibuja por primera vez.
   * Se llama al final del archivo, cuando todas las funciones ya están definidas.
   */
  function init() {
    [dom.playerForm, dom.paymentForm, dom.statForm].forEach((form) => {
      setupValidation(form);
      submitButton(form).dataset.label = submitButton(form).textContent;
      form.addEventListener('click', (event) => { if (event.target.matches('[data-cancel]')) resetForm(form); });
    });
    dom.paymentForm.elements.mes.value = CURRENT_MONTH; // el mes de pago empieza en el mes actual
    dom.playerForm.addEventListener('submit', onPlayerSubmit);
    dom.paymentForm.addEventListener('submit', onPaymentSubmit);
    dom.statForm.addEventListener('submit', onStatSubmit);
    const onFilter = () => { saveUi(); renderPlayers(); };
    dom.categoryFilter.addEventListener('change', onFilter);
    dom.search.addEventListener('input', debounce(onFilter));
    dom.showAllMatches.addEventListener('click', () => { matchFilter = null; renderMatches(); });
    dom.main.addEventListener('click', onActionClick);
    window.addEventListener('storage', onStorageSync);
    initTheme();
    initScrollSpy();
    initSpotlight();
    dom.chart.addEventListener('pointermove', onChartMove);
    dom.chart.addEventListener('pointerleave', hideChartTip);
    dom.orbit.addEventListener('click', onDashClick);
    restoreUi();
    render();
  }

  init();
})();

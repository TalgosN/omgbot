const tg = window.Telegram?.WebApp;

function localIsoDate(value = new Date()) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function storedManagerFiltersCollapsed() {
  try {
    return localStorage.getItem('omg-kpi-manager-filters') !== 'expanded';
  } catch (_error) {
    return true;
  }
}

function storedKpiExplanationOpen() {
  try {
    const saved = localStorage.getItem('omg-kpi-explanation');
    if (saved) return saved === 'open';
    return window.matchMedia('(min-width: 1024px)').matches;
  } catch (_error) {
    return window.matchMedia('(min-width: 1024px)').matches;
  }
}

const state = {
  me: null,
  dataRequest: 0,
  day: localIsoDate(),
  month: localIsoDate().slice(0, 7),
  employees: [],
  penalties: [],
  myKpi: null,
  freshness: null,
  selected: null,
  analytics: null,
  analyticsEmployees: new Set(),
  settings: null,
  sort: 'rating',
  managerFiltersCollapsed: storedManagerFiltersCollapsed(),
  filters: {
    club: '',
    zone: '',
    attention: false,
  },
};

const analyticsCache = new Map();
const chartColors = ['#9b72ff', '#5ee7c4', '#ff78aa', '#ffd166', '#5ab8ff'];
const metricLabels = {
  reviews: 'Отзывы',
  forms: 'Анкеты',
  extensions: 'Продления',
  certificates: 'Сертификаты',
  subscriptions: 'Абонементы',
  initiatives: 'Инициативы',
  shifts: 'Смены',
};
const settingsMetricUnits = {
  'Отзывы': 'на одну смену',
  'Анкеты': 'на одну смену',
  'Продления': 'на одну смену',
  'Сертификаты': 'на одну смену',
  'Абонементы': 'на одну смену',
  'Инициативы': '% к итоговому KPI за одну инициативу',
};
const customGoalTypeHints = {
  per_unit: {
    hint: 'Каждая записанная единица сразу добавляет указанный вклад. Например: 2 × 5 п.п. = 10 п.п.',
    value: 'Служебная норма (обычно 1)',
    contribution: 'Вклад за одну единицу, процентных пунктов',
  },
  monthly_target: {
    hint: 'Вклад растёт пропорционально выполнению месячной цели. Например: 5 из 10 при вкладе 20 п.п. = 10 п.п.',
    value: 'Месячная цель',
    contribution: 'Вклад при выполнении цели, процентных пунктов',
  },
  per_shift_target: {
    hint: 'Цель равна норме × профильные смены. Итоговый вклад пропорционален выполнению этой цели.',
    value: 'Норма на одну профильную смену',
    contribution: 'Вклад при выполнении цели, процентных пунктов',
  },
  threshold: {
    hint: 'Указанный вклад начисляется целиком только после достижения порога.',
    value: 'Порог количества',
    contribution: 'Бонус за достижение, процентных пунктов',
  },
};

const $ = (selector) => document.querySelector(selector);
const employeeList = $('#employeeList');
const employeeDialog = $('#employeeDialog');
const employeeDesktopViewport = window.matchMedia('(min-width: 1024px)');

function markEmployeeSelection() {
  document.querySelectorAll('#employeeList [data-login]').forEach((card) => {
    card.classList.toggle('selected', employeeDialog.open && card.dataset.login === state.selected?.login);
  });
}

function presentEmployeeDialog() {
  const inline = employeeDesktopViewport.matches && document.querySelector('.view-tab.active')?.dataset.view === 'rating';
  const parent = inline ? $('#kpiEmployeePane') : document.body;
  if (employeeDialog.parentElement !== parent) {
    if (employeeDialog.open) employeeDialog.close();
    parent.appendChild(employeeDialog);
  }
  if (!employeeDialog.open) {
    if (inline) employeeDialog.show();
    else employeeDialog.showModal();
  }
  $('#kpiEmployeeEmpty').hidden = inline;
  markEmployeeSelection();
}

function syncEmployeePresentation() {
  if (employeeDialog.open && !document.querySelector('dialog:modal:not(#employeeDialog)')) presentEmployeeDialog();
}
function syncKpiDesktopPresentation() {
  const activeView = document.querySelector('.view-tab.active')?.dataset.view || 'my';
  const period = document.querySelector('.period-panel');
  const freshness = $('#freshness');
  const myView = $('#myView');
  const desktop = employeeDesktopViewport.matches;
  const header = $('.topbar');
  if (!desktop && period.parentElement !== header) header.append(period);
  if (desktop && period.parentElement === header) $('.view-tabs').after(period);
  if (desktop && $('#filterSheet').open) $('#filterSheet').close();
  if (state.me) $('#kpiUserName').textContent = desktop ? `Команда OMG VR · ${state.me.name}` : state.me.name;
  const contextOnly = (activeView === 'analytics' && !hasPulse()) || activeView === 'settings';
  const labels = {
    my: state.me?.can_edit_settings ? 'Команда на дату' : 'Мой KPI на дату',
    rating: 'Рейтинг на дату',
    analytics: hasPulse() ? 'Аналитика на дату' : 'Аналитика KPI',
    settings: 'Настройки KPI',
  };
  const contextTitles = {
    analytics: 'Динамика и сравнение',
    settings: 'Цели и нормы',
  };

  period.hidden = !desktop && contextOnly;
  period.classList.toggle('context-only', desktop && contextOnly);
  $('#kpiContextLabel').textContent = labels[activeView];
  $('#dateDisplay').textContent = contextOnly && desktop
    ? contextTitles[activeView]
    : numericDayLabel(state.day);
  $('#datePicker').disabled = contextOnly && desktop;

  if (desktop && activeView === 'my') {
    if (freshness.parentElement !== period) period.append(freshness);
  } else if (freshness.parentElement !== myView) {
    myView.prepend(freshness);
  }
  freshness.hidden = activeView !== 'my';
}
employeeDesktopViewport.addEventListener('change', () => {
  syncEmployeePresentation();
  syncKpiDesktopPresentation();
});
document.addEventListener('close', (event) => {
  if (event.target !== employeeDialog) syncEmployeePresentation();
}, true);
employeeDialog.addEventListener('close', () => {
  if (employeeDialog.open) return;
  $('#kpiEmployeeEmpty').hidden = false;
  markEmployeeSelection();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !employeeDialog.open || !employeeDesktopViewport.matches || document.querySelector('dialog:modal')) return;
  event.preventDefault();
  const card = [...document.querySelectorAll('#employeeList [data-login]')].find((item) => item.dataset.login === state.selected?.login);
  employeeDialog.close();
  card?.focus();
});
const penaltyDialog = $('#penaltyDialog');
const entriesDialog = $('#entriesDialog');
const customGoalDialog = $('#customGoalDialog');

tg?.ready();
tg?.expand();
if (tg) {
  tg.setHeaderColor('#01032b');
  tg.setBackgroundColor('#01032b');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  }[char]));
}

function percent(value) {
  return `${Math.round(Number(value || 0) * 100)}%`;
}

function signedPercent(value) {
  const rounded = Math.round(Number(value || 0) * 100);
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

function number(value, digits = 1) {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: digits })
    .format(Number(value || 0));
}

function dayLabel(day, options = {}) {
  const [year, month, date] = day.split('-').map(Number);
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: options.year ? 'numeric' : undefined,
  }).format(new Date(year, month - 1, date));
}

function numericDayLabel(day) {
  const [year, month, date] = day.split('-');
  return `${date}.${month}.${year}`;
}

function monthLabel(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric' })
    .format(new Date(year, monthNumber - 1, 1));
}

function visibleMonthLabel(month) {
  if (!month) return 'Выберите месяц';
  const label = monthLabel(month).replace(/\s*г\.$/, '');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function syncMonthDisplay(inputSelector, displaySelector) {
  $(displaySelector).textContent = visibleMonthLabel($(inputSelector).value);
}

function showToast(message, error = false) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.className = `toast visible${error ? ' error' : ''}`;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.className = 'toast'; }, 2600);
}

async function api(path, options = {}) {
  const response = await OmgApp.request(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Telegram-Init-Data': tg?.initData || '',
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Ошибка сервера');
  return payload;
}

function activePenalties(login) {
  return state.penalties.filter((item) => (
    item.employee_login.toLowerCase() === login.toLowerCase()
    && item.status === 'active'
  ));
}

function renderSummary() {
  const participants = state.employees.filter((item) => item.shifts > 0);
  const average = participants.length
    ? participants.reduce((sum, item) => sum + item.total_pct, 0) / participants.length
    : 0;
  const penalties = state.penalties.filter((item) => item.status === 'active').length;
  const me = state.me.can_edit_settings ? null : state.myKpi;
  if (state.me.can_manage) {
    $('#summary').innerHTML = `
      <section class="team-pulse">
        <div class="team-score"><span>Средний KPI<strong>${percent(average)}</strong></span>
          ${me ? `<button id="findMe">Моё место · ${me.rank ?? '—'} ↓</button>` : '<span>Команда</span>'}
        </div>
        <div class="team-shortcuts">
          <button data-team-filter="all">В рейтинге<b>${participants.length}</b></button>
          <button data-team-filter="red">Красная зона<b>${participants.filter(item => item.zone === '🔴').length}</b></button>
          <button data-team-filter="attention">Внимание<b>${state.employees.filter(item => item.needs_attention).length}</b></button>
          ${penalties ? `<button data-team-filter="penalty">Штрафы<b>${penalties}</b></button>` : ''}
        </div>
      </section>`;
    return;
  }
  $('#summary').innerHTML = `
    ${me ? `<button id="myPosition" class="pulse-position"><span>Твоё место<strong>${me.rank == null ? '—' : String(me.rank).padStart(2,'0')} <small>/ ${participants.length}</small></strong></span><span>Мой KPI<strong>${percent(me.total_pct)}</strong></span>
      <small class="mobile-only">Средний KPI · ${percent(average)} <b>Найти себя ↓</b></small></button>` :
      `<div class="pulse-position mobile-only"><span>В рейтинге<strong>${participants.length}</strong></span><span>Средний KPI<strong>${percent(average)}</strong></span>
      <small>Красная зона · ${participants.filter(item => item.zone === '🔴').length}${penalties ? ' · Штрафов: '+penalties : ''}</small></div>`}
    <div class="summary-card"><span>В рейтинге</span><strong>${participants.length}</strong></div>
    <div class="summary-card"><span>Средний KPI</span><strong>${percent(average)}</strong></div>
    ${penalties ? `<div class="summary-card"><span>Штрафов</span><strong>${penalties}</strong></div>` : ''}
    ${me ? '<button id="findMe" class="secondary-button">Найти себя ↓</button>' : ''}
  `;
}

function rankMovement(item) {
  if (!item.rank_change) return '';
  const direction = item.rank_change > 0 ? 'up' : 'down';
  const arrow = item.rank_change > 0 ? '↑' : '↓';
  return `<small class="movement ${direction}">${arrow}${Math.abs(item.rank_change)} за день</small>`;
}

function kpiMovement(item) {
  if (!item.kpi_change) return '';
  const direction = item.kpi_change > 0 ? 'up' : 'down';
  return `<small class="movement ${direction}">${signedPercent(item.kpi_change)}</small>`;
}

function renderFreshness() {
  const freshness = state.freshness || {};
  const calculated = freshness.calculated_at
    ? new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(freshness.calculated_at))
    : '—';
  const recordDate = (value) => (value ? numericDayLabel(value) : 'записей нет');
  $('#freshness').innerHTML = `
    <div>
      <span class="freshness-dot"></span>
      <details>
        <summary><strong>${freshness.calculated_at ? 'Обновлено · ' + calculated : 'Данные'}</strong></summary>
        <small>Запись: ${recordDate(freshness.latest_metric_date)}
          · смена: ${recordDate(freshness.latest_shift_date)}</small>
      </details>
    </div>
    <button id="refreshKpi" type="button" aria-label="Обновить KPI">↻</button>
  `;
}

function personalExtras(bonuses, explanation) {
  const employee = state.myKpi;
  const penalties = activePenalties(employee.login);
  const icon = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  const rows = bonuses.map(item => `
    <button data-metric="${escapeHtml(item.key)}">
      ${icon(item.key === 'initiatives' ? 'M14 2 4 14h7l-1 8 10-12h-7Z' : 'M10 4 6 20M18 4l-4 16M4 9h17M3 15h17')}
      <span>${escapeHtml(item.label)}</span>
      <small>${number(item.fact, 2)} ${escapeHtml(item.unit_label || '')}</small>
      <b class="${item.contribution_pct > 0 ? 'gain' : ''}">${signedPercent(item.contribution_pct)}</b>
    </button>`).join('');
  const stream = explanation.stream_bonus_pct ? `
    <div>${icon('M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M12 11v2')}
      <span>Трансляция</span><b class="gain">${signedPercent(explanation.stream_bonus_pct)}</b></div>` : '';
  const penalty = explanation.penalty_impact_pct ? `
    <details><summary>${icon('M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12h8')}
      <span>Штрафы ⌄</span><small>${penalties.length || ''}</small><b>−${percent(explanation.penalty_impact_pct)}</b></summary>
      ${penalties.map(item => `<p>${escapeHtml(item.reason)}${item.created_by_login ? ` <small>· ${escapeHtml(item.created_by_login)}</small>` : ''}</p>`).join('')}
    </details>` : '';
  return rows || stream || penalty ? `<h2>Дополнительно</h2><div class="pulse-extra">${rows}${stream}${penalty}</div>` : '';
}

function pulseGoals(metrics, explanation) {
  const primary = ['reviews', 'forms', 'extensions'];
  const progress = (item) => Math.min(100, Math.max(0, (item.ratio || 0) * 100));
  const amount = (item) => number(item.fact, 2);
  const target = (item) => number(item.target, 2);
  const status = (item) => !item.target ? 'Нет нормы'
    : item.needed > 0 ? 'Ещё ' + number(item.needed, 2)
    : percent(item.ratio);
  const rings = metrics.filter(item => primary.includes(item.key)).map(item => `
    <button data-metric="${escapeHtml(item.key)}" class="pulse-ring ${item.ratio >= 1 ? 'done' : ''}">
      <span style="--progress:${progress(item)}%"><b>${amount(item)}<small>/ ${target(item)}</small></b></span>
      ${escapeHtml(item.label)}<small>${status(item)}</small>
    </button>`).join('');
  const plans = metrics.filter(item => !primary.includes(item.key) && item.target != null);
  const bonuses = metrics.filter(item => item.target == null);
  return `<section class="pulse-goals">
    <h2>Цели месяца</h2>
    <div class="pulse-rings">${rings}</div>
    <div class="pulse-plans">${plans.map(item => `
      <button data-metric="${escapeHtml(item.key)}">
        ${escapeHtml(item.label)}
        <strong>${amount(item)} <small>/ ${target(item)} ${escapeHtml(item.unit_label)}</small></strong>
        <span class="pulse-track"><i style="width:${progress(item)}%"></i></span>
        <small>План <b>${item.target ? percent(item.ratio) : '—'}</b></small>
        <small>Вклад <b class="gain">${signedPercent(item.contribution_pct)}</b></small>
      </button>`).join('')}</div>
    ${personalExtras(bonuses, explanation)}
  </section>`;
}

let pulseMode = 'kpi';
let pulseSeries;
let expandedAnalytics = false;

function pulseDays() {
  const first = pulseSeries.points.findIndex(point => point.label === state.day);
  if (first < 0) return [];
  const weekday = (new Date(state.day + 'T12:00:00').getDay() + 6) % 7;
  return pulseSeries.points.slice(Math.max(0, first - weekday), first + 7 - weekday).map(point => {
    const own = point.employees.find(row => row.login.toLowerCase() === state.myKpi.login.toLowerCase());
    const selected = point.label === state.day;
    return {
      date: point.label, selected, team: point.team.kpi,
      kpi: selected ? state.myKpi.total_pct : own?.kpi,
      rank: selected ? state.myKpi.rank : own?.rank,
      shifts: selected ? state.myKpi.shifts : own?.shifts,
    };
  });
}

function pulseChart(days, mode) {
  const count = days.length;
  if (!count) return '<p class="pulse-note">Нет истории на эту дату</p>';
  const values = days.map(day => day[mode === 'trend' ? 'kpi' : mode]);
  const valid = values.filter(value => value != null);
  if (!valid.length) return '<p class="pulse-note">Нет данных за неделю</p>';
  const low = Math.min(...valid);
  const high = Math.max(...valid);
  const x = i => (i + 0.5) * 350 / count;
  const y = v => high === low ? 52 : 94 - (v - low) * 80 / (high - low);
  const buttons = days.map((day,i) => `<button data-pulse-day="${day.date}" style="--day-left:${100*i/count}%;--day-width:${100/count}%"
    aria-label="${dayLabel(day.date)}: ${values[i] == null ? 'нет данных' : ['kpi','trend'].includes(mode) ? percent(values[i]) : number(values[i])}"
    aria-pressed="${day.selected}">${Number(day.date.slice(-2))}</button>`).join('');
  let chart;
  if (mode === 'trend') {
    const line = values.map((v,i) => v == null ? '' : `${values[i-1] == null ? 'M' : 'L'}${x(i)} ${y(v)}`).join(' ');
    const active = days.findIndex(day => day.selected);
    chart = `<svg viewBox="0 0 350 110" aria-hidden="true">
      <defs><linearGradient id="pulseFill" x2="0" y2="1"><stop stop-color="#aa79ff" stop-opacity=".65"/><stop offset="1" stop-color="#7940fe" stop-opacity=".02"/></linearGradient></defs>
      <path d="M0 26H350 M0 63H350 M0 100H350" stroke="#ffffff25" stroke-dasharray="3 4"/>
      ${valid.length === count ? `<path d="${line} L${x(count-1)} 110 L${x(0)} 110Z" fill="url(#pulseFill)"/>` : ''}
      <path d="${line}" stroke="#c3a2ff" stroke-width="3" stroke-linejoin="round" fill="none"/>
      <path d="M${x(active)} ${y(values[active])} V110" stroke="#ffca84" stroke-dasharray="3 3"/>
      ${values.map((v,i) => v == null ? '' : `<circle cx="${x(i)}" cy="${y(v)}" r="${i===active?7:4}" fill="${i===active?'#ffca84':'#dfceff'}" stroke="#161133" stroke-width="2"/>`).join('')}
    </svg>`;
  } else {
    const ceiling = Math.max(1, high, ...days.map(day => mode === 'kpi' ? day.team : 0));
    const base = Math.min(0, low, ...days.map(day => mode === 'kpi' ? day.team : 0));
    const bar = value => {
      if (value == null) return '';
      const height = mode === 'rank' ? (ceiling + 1 - value) / ceiling : Math.abs(value) / (ceiling-base);
      return `<i style="height:${height*100}%;bottom:${(Math.min(0,value)-base)*100/(ceiling-base)}%"></i>`;
    };
    chart = `<div class="pulse-bars">${days.map(day => `<span class="${day.selected?'chosen':''}">${bar(day[mode])}${mode==='kpi'?bar(day.team):''}</span>`).join('')}</div>`;
  }
  return `<div class="pulse-chart">${chart}<div class="pulse-days">${buttons}</div></div>`;
}

function renderPulseCharts() {
  const overview = $('#pulseOverview');
  if (!overview || !state.myKpi) return;
  const days = pulseSeries?.points ? pulseDays() : [];
  const fallback = pulseSeries?.failed
    ? '<button class="secondary-button" id="retryPulse">Повторить загрузку графика</button>'
    : '<div class="pulse-note">Загружаем неделю…</div>';
  overview.innerHTML = pulseSeries?.points ? pulseChart(days, 'trend') : fallback;
  const me = state.myKpi;
  const current = days.find(day => day.selected);
  const modes = { kpi: 'KPI', rank: 'Место', shifts: 'Смены' };
  const value = { kpi: percent(me.total_pct), rank: me.rank ?? '—', shifts: number(me.shifts) };
  $('#pulseAnalytics').innerHTML = `
    <div class="pulse-panel">
      <div class="pulse-switch">${Object.entries(modes).map(([key,label]) =>
        `<button data-pulse-mode="${key}" aria-pressed="${pulseMode===key}">${label}</button>`).join('')}</div>
      <div class="pulse-score"><strong>${value[pulseMode]}</strong><span class="desktop-only">${dayLabel(state.day)}</span>
        <small class="mobile-only">${pulseMode === 'kpi' && current ? 'Команда · '+percent(current.team) : 'С начала месяца'}</small></div>
      ${pulseSeries?.points ? pulseChart(days, pulseMode) : fallback.replace('retryPulse','retryAnalytics')}
      ${pulseMode==='kpi' ? '<p class="pulse-legend">Мой KPI <span>Среднее по команде</span></p>' : ''}
    </div>
    <div class="pulse-panel">
      <h2>За месяц</h2>
      <div class="pulse-lines">
        <div class="${pulseMode === 'kpi' ? 'desktop-only' : ''}">Мой KPI <b>${percent(me.total_pct)}</b></div>
        <div>Взвешенный KPI <b>${percent(me.weighted_pct)}</b></div>
        ${current ? `<div class="${pulseMode === 'kpi' ? 'desktop-only' : ''}">Средний KPI <b>${percent(current.team)}</b></div>
        <div>К среднему <b>${signedPercent(me.total_pct-current.team).replace('%',' п.п.')}</b></div>` : ''}
      </div>
      <button class="secondary-button" id="advancedAnalytics" aria-expanded="${expandedAnalytics}">Расширенная аналитика ${expandedAnalytics?'⌃':'⌄'}</button>
    </div>`;
}

async function loadPulseSeries() {
  if (!state.myKpi || state.me.can_edit_settings) return;
  const month = state.month;
  if (pulseSeries?.month === month && !pulseSeries.failed && Date.now() - pulseSeries.created < 60000) {
    renderPulseCharts();
    return;
  }
  const request = { month, created: Date.now() };
  pulseSeries = request;
  renderPulseCharts();
  try {
    const data = await api('/api/kpi/analytics?' + new URLSearchParams({ mode: 'daily', month }));
    if (!Array.isArray(data.points)) throw new Error('Нет данных для графика');
    request.points = data.points;
    const lastDate = data.points.at(-1)?.label;
    if (pulseSeries === request && lastDate) analyticsCache.set(`daily:${month}:${lastDate}`, data);
  } catch {
    request.failed = true;
  }
  if (pulseSeries === request && state.month === month) renderPulseCharts();
}

function explanationMetric(item, compact = false) {
  const target = item.calculation_type ? escapeHtml(item.calculation_type_label) : item.target == null
    ? `${percent(item.bonus_per_item)} за инициативу`
    : `Норма · ${number(item.target)}`;
  const needed = item.target != null && item.needed > 0
    ? `<small class="metric-gap">До нормы: ${number(item.needed)}</small>`
    : '';
  return `
    <button class="explanation-metric${compact ? ' compact' : ''}" type="button"
      data-metric="${escapeHtml(item.key)}">
      <div>
        <span>${escapeHtml(item.label)}</span>
        <small>${target}</small>
      </div>
      <div class="explanation-values">
        <strong>${number(item.fact, 2)}${item.target == null ? "" : " · "+percent(item.ratio)}</strong>
        <em>Вклад ${signedPercent(item.contribution_pct)}</em>
        ${item.target == null ? '' : needed}
      </div>
    </button>
  `;
}

function renderMyKpi() {
  const container = $('#myKpi');
  if (state.me?.can_edit_settings) {
    const participants = state.employees.filter((item) => Number(item.shifts || 0) > 0);
    const average = participants.length
      ? participants.reduce((sum, item) => sum + Number(item.total_pct || 0), 0)
        / participants.length
      : 0;
    const activePenaltiesCount = state.penalties.filter(
      (item) => item.status === 'active',
    ).length;
    const redZone = participants.filter((item) => item.zone === '🔴').length;
    const noShifts = state.employees.length - participants.length;
    const movements = participants
      .filter((item) => item.kpi_change_7d != null)
      .sort((a, b) => Number(b.kpi_change_7d) - Number(a.kpi_change_7d));
    const growth = movements.find((item) => Number(item.kpi_change_7d) > 0);
    const decline = [...movements].reverse().find(
      (item) => Number(item.kpi_change_7d) < 0,
    );
    const movementCard = (label, employee, tone) => `
      <div class="owner-movement ${tone}">
        <span>${label}</span>
        <strong>${employee ? escapeHtml(employee.nickname) : 'Нет данных'}</strong>
        ${employee ? `<small>${signedPercent(employee.kpi_change_7d)}</small>` : ''}
      </div>
    `;
    container.innerHTML = `
      <article class="owner-dashboard">
        <div class="owner-summary-grid">
          <div><span>В рейтинге</span><strong>${participants.length}</strong></div>
          <div><span>Средний KPI</span><strong>${percent(average)}</strong></div>
          <div><span>Красная зона</span><strong>${redZone}</strong></div>
          ${activePenaltiesCount ? `<div><span>Штрафы</span><strong>${activePenaltiesCount}</strong></div>` : ''}
          <div><span>Без смен</span><strong>${noShifts}</strong></div>
        </div>
        ${growth || decline ? `<div class="owner-movements">
          ${growth ? movementCard('Рост · 7 дней', growth, 'positive') : ''}
          ${decline ? movementCard('Спад · 7 дней', decline, 'negative') : ''}
        </div>` : ''}
        <button class="secondary-button open-owner-settings owner-settings-button" type="button">
          <span>Настройки KPI</span><span>→</span>
        </button>
      </article>
    `;
    return;
  }
  const employee = state.myKpi;
  if (!employee) {
    container.innerHTML = `
      <div class="empty my-empty">
        KPI-профиль не найден. Проверьте Telegram-логин в разделе «Аккаунт».
      </div>
    `;
    return;
  }
  const explanation = employee.explanation || {};
  const metrics = explanation.metrics || [];
  const cancelled = state.penalties.filter(item => item.employee_login.toLowerCase() === employee.login.toLowerCase() && item.status === 'cancelled');
  container.innerHTML = `
    <article class="my-hero pulse-panel">
      <div class="pulse-score">
        <div><small class="desktop-only">Мой KPI</small>
          <strong>${percent(employee.total_pct)}</strong></div>
        <div>
          ${employee.kpi_change == null ? '' : `<small class="${employee.kpi_change < 0?'negative':'positive'}">${signedPercent(employee.kpi_change).replace('%',' п.п.')} за день</small>`}
        </div>
      </div>
      <div id="pulseOverview"></div>
      <div class="pulse-quick">
        <button id="pulseRating">Рейтинг <b>${employee.rank ?? '—'} из ${state.employees.filter(e=>e.shifts>0).length} ›</b></button>
        <button data-metric="shifts">Смены <b>${number(employee.shifts)} ›</b></button>
      </div>
    </article>
    ${pulseGoals(metrics, explanation)}
    <details id="kpiExplanation" class="explanation-card"${storedKpiExplanationOpen() ? ' open' : ''}>
      <summary class="explanation-heading">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v1"/></svg>
        Как рассчитан KPI
        <span class="explanation-summary-value"><b aria-hidden="true">⌄</b></span>
      </summary>
      <div class="explanation-body">
        <div class="explanation-list">
          ${metrics.map((item) => explanationMetric(item)).join('')}
        </div>
        <div class="formula-total">
          <span>Вклад показателей</span><strong>${percent(explanation.metric_contribution_pct)}</strong>
        </div>
        ${explanation.stream_bonus_pct ? `<div class="formula-total">Трансляция <strong>${signedPercent(explanation.stream_bonus_pct)}</strong></div>` : ''}
        ${explanation.penalty_impact_pct ? `<div class="formula-total">Штрафы <strong>−${percent(explanation.penalty_impact_pct)}</strong></div>` : ''}
        <div class="formula-total">Итого <strong>${employee.zone} ${percent(employee.total_pct)}</strong></div>
        <div class="formula-total">Взвешенные смены / KPI <strong>${number(employee.weighted_shifts)} / ${percent(employee.weighted_pct)}</strong></div>
        ${hashtagChips(employee, true)}
        ${cancelled.map(item => `<p class="pulse-note">Штраф отменён · ${escapeHtml(item.reason)}</p>`).join('')}
        ${state.me.can_manage ? '<button class="secondary-button manage-self">Управление KPI →</button>' : ''}
      </div>
    </details>
  `;
  const explanationCard = document.querySelector('#kpiExplanation');
  explanationCard?.addEventListener('toggle', () => {
    try {
      localStorage.setItem('omg-kpi-explanation', explanationCard.open ? 'open' : 'closed');
    } catch {
      // Private browsing may block localStorage.
    }
  });
}

function renderManagerFilters() {
  const panel = $('#managerFilters');
  const toggle = $('#managerFiltersToggle');
  if (!state.me?.can_manage) {
    panel.hidden = true;
    toggle.hidden = true;
    return;
  }
  toggle.hidden = false;
  const expanded = employeeDesktopViewport.matches ? !state.managerFiltersCollapsed : $('#filterSheet').open;
  panel.hidden = !expanded;
  $('#managerFilterContent').hidden = false;
  toggle.setAttribute(
    'aria-expanded', String(expanded),
  );
  const clubs = [...new Set(
    state.employees.flatMap((employee) => employee.clubs || []),
  )].sort((a, b) => a.localeCompare(b, 'ru'));
  $('#clubFilter').innerHTML = [
    '<option value="">Все клубы</option>',
    ...clubs.map((club) => (
      `<option value="${escapeHtml(club)}">${escapeHtml(club)}</option>`
    )),
  ].join('');
  $('#clubFilter').value = state.filters.club;
  $('#zoneFilter').value = state.filters.zone;
  const attentionCount = state.employees.filter((item) => item.needs_attention).length;
  $('#attentionCount').textContent = attentionCount;
  $('#attentionToggle').classList.toggle('active', state.filters.attention);
  $('#penaltyToggle').classList.toggle('active', !!state.filters.penalty);
  $('#penaltyToggle').setAttribute('aria-pressed', String(!!state.filters.penalty));
  const activeFilterCount = [
    state.filters.club,
    state.filters.zone,
    state.filters.attention,
    state.filters.penalty,
  ].filter(Boolean).length;
  $('#managerFiltersCount').textContent = activeFilterCount || '';
  document.querySelectorAll('button[data-team-filter]').forEach(button => {
    const key = button.dataset.teamFilter;
    const active = key === 'all' ? !activeFilterCount : key === 'red' ? state.filters.zone === '🔴' : !!state.filters[key];
    button.setAttribute('aria-pressed', String(active));
  });
  $('#ratingTitle').textContent = state.filters.attention
    ? 'Требует внимания'
    : 'Рейтинг команды';
}

const shiftForms = new Intl.PluralRules('ru');
const shiftLabels = {one: 'смена', few: 'смены', many: 'смен', other: 'смены'};
function renderEmployees() {
  const query = $('#searchInput').value.trim().toLowerCase();
  const rows = state.employees
    .filter((item) => `${item.nickname} ${item.login}`.toLowerCase().includes(query))
    .filter((item) => (
      !state.me?.can_manage
      || (
        (!state.filters.attention || item.needs_attention)
        && (!state.filters.penalty || activePenalties(item.login).length)
        && (!state.filters.club || (item.clubs || []).includes(state.filters.club))
        && (!state.filters.zone || item.zone === state.filters.zone)
      )
    ))
    .sort((a, b) => {
      if (state.sort === 'name') return a.nickname.localeCompare(b.nickname, 'ru');
      if (state.sort === 'shifts') {
        const shiftDifference = Number(b.shifts || 0) - Number(a.shifts || 0);
        if (shiftDifference) return shiftDifference;
      }
      if (a.rank == null && b.rank == null) return a.nickname.localeCompare(b.nickname, 'ru');
      if (a.rank == null) return 1;
      if (b.rank == null) return -1;
      return a.rank - b.rank;
    });

  $('#resultCount').textContent = `${rows.length} из ${state.employees.length}`;
  $('#resultCount').classList.toggle('desktop-only', !query);
  $('#showRating').textContent = `Показать · ${rows.length}`;
  if (!rows.length) {
    employeeList.innerHTML = '<div class="empty">Ничего не найдено</div>';
    return;
  }
  employeeList.innerHTML = rows.map((item) => {
    const penaltyCount = activePenalties(item.login).length;
    const attention = state.me?.can_manage
      ? (item.attention_reasons || []).map((reason) => (
        `<span>${escapeHtml(reason.label)}</span>`
      )).join('')
      : '';
    return `
      <article class="employee-card ${item.login === state.myKpi?.login ? 'is-me' : ''}" data-login="${escapeHtml(item.login)}" role="button" tabindex="0" aria-label="Карточка ${escapeHtml(item.nickname)}">
        <div class="employee-head">
          <div>
            <div class="employee-name">${escapeHtml(item.nickname)}</div>
            <div class="employee-login">${escapeHtml(item.login)}</div>
          </div>
          <span class="zone-badge" title="Положение относительно среднего">${item.zone}</span>
        </div>
        <div class="employee-stats">
          <div class="employee-stat">
            <span>Рейтинг</span>
            <strong data-zone="${escapeHtml(item.zone)}">${item.rank ?? '—'}</strong>
            ${rankMovement(item)}
          </div>
          <div class="employee-stat featured">
            <span>KPI</span>
            <strong>${percent(item.total_pct)} <em>(${percent(item.weighted_pct)})</em></strong>
            ${kpiMovement(item)}
          </div>
          <div class="employee-stat">
            <span>Смен</span>
            <strong>${number(item.shifts)} <em>(${number(item.weighted_shifts)})</em></strong>
            <small class="mobile-only">${shiftLabels[shiftForms.select(item.shifts)]}</small>
            ${penaltyCount ? `<small class="mobile-only penalty-flag">−${penaltyCount * 10}%</small>` : ''}
          </div>
        </div>
        ${hashtagChips(item)}
        ${penaltyCount ? `<div class="employee-alert">−${penaltyCount * 10}% · штрафов: ${penaltyCount}</div>` : ''}
        ${attention ? `<div class="attention-reasons">${attention}</div>` : ''}
      </article>
    `;
  }).join('');
  markEmployeeSelection();
}

function hashtagValue(item) {
  if (item.total_value == null) return `×${item.count}`;
  const units = {
    hours: 'ч',
    hour: 'ч',
  };
  return `×${item.count} · ${number(item.total_value)} ${units[item.value_unit] || item.value_unit}`;
}

function hashtagChips(employee, clickable = false) {
  const hashtags = employee.extra_hashtags || [];
  if (!hashtags.length) return '';
  return `
    <div class="employee-hashtags">
      ${hashtags.map((item) => (
        clickable
          ? `<button type="button" data-hashtag="${escapeHtml(item.hashtag)}">
              ${escapeHtml(item.hashtag)} <b>${escapeHtml(hashtagValue(item))}</b>
            </button>`
          : `<span>${escapeHtml(item.hashtag)} <b>${escapeHtml(hashtagValue(item))}</b></span>`
      )).join('')}
    </div>
  `;
}

function metric(label, key, fact, ratio, explanation = null) {
  let details = '';
  if (explanation?.calculation_type) {
    const rule = explanation.calculation_type === 'per_unit'
      ? `${percent(explanation.bonus_per_item)} за единицу`
      : `цель ${number(explanation.target)}`;
    const profile = explanation.shift_share < 1
      ? ` · доля смен ${percent(explanation.shift_share)}` : '';
    details = `${rule}${profile} · вклад ${signedPercent(explanation.contribution_pct)}`;
  } else if (explanation) {
    details = `Норма: ${explanation.target == null ? `${percent(explanation.bonus_per_item)} за инициативу` : number(explanation.target)}
       · вклад ${signedPercent(explanation.contribution_pct)}`;
  }
  return `
    <button class="metric-row" type="button" data-metric="${escapeHtml(key)}">
      <span>${escapeHtml(label)}${details ? `<small>${details}</small>` : ''}</span>
      <strong>${number(fact)} · ${percent(ratio)}</strong>
      <b aria-hidden="true">›</b>
    </button>
  `;
}

function renderDialog(employee) {
  state.selected = employee;
  $('#dialogLogin').textContent = `${employee.login} · на ${dayLabel(state.day)}`;
  $('#dialogName').textContent = employee.nickname;
  const penalties = state.penalties.filter(
    (item) => item.employee_login.toLowerCase() === employee.login.toLowerCase(),
  );
  const explanation = Object.fromEntries(
    (employee.explanation?.metrics || []).map((item) => [item.key, item]),
  );
  $('#dialogContent').innerHTML = `
    <div class="detail-grid">
      <button class="detail-card clickable" type="button" data-metric="shifts">
        <span>Смены</span>
        <strong>${number(employee.shifts)} <em>(${number(employee.weighted_shifts)})</em></strong>
        <small aria-hidden="true">→</small>
      </button>
      <div class="detail-card">
        <span>Рейтинг</span>
        <strong>${employee.rank ?? '—'} ${rankMovement(employee)}</strong>
      </div>
      <div class="detail-card detail-kpi">
        <span>Итоговый KPI</span>
        <strong>${employee.zone} ${percent(employee.total_pct)} <em>(${percent(employee.weighted_pct)})</em></strong>
        ${kpiMovement(employee)}
      </div>
    </div>
    <p class="weighted-note">Значения в скобках — взвешенные.</p>
    <h3 class="section-title">Показатели</h3>
    ${metric('Отзывы', 'reviews', employee.reviews, employee.reviews_pct, explanation.reviews)}
    ${metric('Анкеты', 'forms', employee.forms, employee.forms_pct, explanation.forms)}
    ${metric('Продления', 'extensions', employee.extensions, employee.extensions_pct, explanation.extensions)}
    ${metric('Сертификаты', 'certificates', employee.certificates, employee.certificates_pct, explanation.certificates)}
    ${metric('Абонементы', 'subscriptions', employee.subscriptions, employee.subscriptions_pct, explanation.subscriptions)}
    ${metric('Инициативы', 'initiatives', employee.initiatives, employee.initiatives_pct, explanation.initiatives)}
    ${(employee.custom_goals || []).map((goal) => metric(
      goal.name,
      `hashtag:${goal.hashtag}`,
      goal.fact,
      goal.ratio == null ? goal.actual_contribution_pct : goal.ratio,
      explanation[`hashtag:${goal.hashtag}`],
    )).join('')}
    ${(employee.extra_hashtags || []).length ? `
      <h3 class="section-title">Другие активности</h3>
      ${hashtagChips(employee, true)}
    ` : ''}
    ${state.me.can_manage ? '<section class="manager-panel"><h3>Управление KPI</h3>' : ''}
    ${penalties.length ? `<h3 class="section-title">Штрафы</h3>
    <div class="penalty-list">
      ${penalties.map((item) => `
        <div class="penalty-item ${item.status === 'cancelled' ? 'cancelled' : ''}">
          <span class="penalty-meta">${item.status === 'active' ? '−10% KPI' : 'Отменён'} · ${escapeHtml(item.created_by_login || '—')}</span>
          <p>${escapeHtml(item.reason)}</p>
          ${state.me.can_manage && item.status === 'active'
            ? `<button class="danger-button cancel-penalty" data-id="${item.id}">Отменить</button>`
            : ''}
        </div>
      `).join('')}
    </div>` : ''}
    ${state.me.can_manage ? `
      <div class="manager-actions">
        <label class="stream-toggle">
          <span>Трансляция +5%</span>
          <input id="streamToggle" type="checkbox" ${employee.stream ? 'checked' : ''}>
        </label>
        <button id="addPenalty" class="danger-button">Добавить штраф</button>
      </div>
      </section>
    ` : ''}
  `;
  presentEmployeeDialog();
}

async function showMetricEntries(metricKey) {
  const hashtag = metricKey.startsWith('hashtag:')
    ? metricKey.slice('hashtag:'.length)
    : '';
  const label = hashtag || metricLabels[metricKey] || metricKey;
  $('#entriesEmployee').textContent = state.selected.nickname;
  $('#entriesTitle').textContent = label;
  $('#entriesPeriod').textContent = `С начала ${monthLabel(state.month)} по ${dayLabel(state.day, { year: true })}`;
  $('#entriesContent').innerHTML = '<div class="loading-card entries-loading"></div>';
  entriesDialog.showModal();
  try {
    const params = new URLSearchParams({
      month: state.month,
      date: state.day,
      employee_login: state.selected.login,
      metric: metricKey,
    });
    const payload = await api(`/api/kpi/details?${params}`);
    $('#entriesContent').innerHTML = payload.entries.length
      ? payload.entries.map((item) => `
        <article class="entry">
          <div class="entry-head">
            <time>${dayLabel(item.date, { year: true })}</time>
            ${item.value == null ? '' : `<strong>${number(item.value)}${
              item.value_unit === 'hours' ? ' ч' : ''
            }</strong>`}
          </div>
          ${item.description ? `<p>${escapeHtml(item.description)}</p>` : ''}
          ${(item.club || item.status) ? `
            <small>${[item.club, item.status].filter(Boolean).map(escapeHtml).join(' · ')}</small>
          ` : ''}
          ${item.source ? `<small>Источник: ${escapeHtml(item.source)}</small>` : ''}
        </article>
      `).join('')
      : '<div class="empty">До выбранной даты записей нет</div>';
  } catch (error) {
    $('#entriesContent').innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
  }
}

async function loadData() {
  const requestId = ++state.dataRequest;
  const selectedLogin = employeeDialog.open ? state.selected?.login : null;
  if (selectedLogin) employeeDialog.close();
  employeeList.innerHTML = '<div class="loading-card"></div><div class="loading-card"></div>';
  try {
    const params = new URLSearchParams({ month: state.month, date: state.day });
    const payload = await api(`/api/kpi?${params}`);
    if (requestId !== state.dataRequest) return;
    state.day = payload.date;
    state.month = payload.month;
    state.employees = payload.employees;
    state.penalties = payload.penalties;
    state.myKpi = payload.my_kpi;
    state.freshness = payload.freshness;
    $('#datePicker').value = state.day;
    $('#dateDisplay').textContent = numericDayLabel(state.day);
    renderSummary();
    renderFreshness();
    renderMyKpi();
    syncPulseVisibility();
    loadPulseSeries();
    if (!$('#analyticsView').hidden && !state.analytics) loadAnalytics();
    renderManagerFilters();
    renderEmployees();
    const selected = selectedLogin && state.employees.find(item => item.login === selectedLogin);
    if (selected && !$('#ratingView').hidden) renderDialog(selected);
  } catch (error) {
    if (requestId !== state.dataRequest) return;
    $('#summary').replaceChildren();
    $('#pulseAnalytics').textContent = error.message;
    employeeList.innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
    $('#myKpi').innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
    showToast(error.message, true);
  }
}

async function exportKpiExcel() {
  const button = $('#exportKpiExcel');
  const label = button.querySelector('strong');
  button.disabled = true;
  label.textContent = 'Формирую файл…';
  try {
    const params = new URLSearchParams({ month: state.month });
    await api(`/api/kpi/export?${params}`, { method: 'POST' });
    showToast(`Excel за ${monthLabel(state.month)} отправлен в чат`);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
    label.textContent = 'Отправить Excel';
  }
}

function chartOptions() {
  const individual = $('#analyticsScope').value === 'individual';
  return individual
    ? [
      ['kpi', 'KPI'],
      ['rank', 'Место в рейтинге'],
      ['shifts', 'Смены'],
      ['metric', 'Показатель'],
    ]
    : [
      ['kpi', 'Средний KPI'],
      ['shifts', 'Смены команды'],
      ['metric', 'Показатель команды'],
      ['zones', 'Зоны рейтинга'],
      ['top', 'Топ сотрудников'],
    ];
}

function updateChartOptions() {
  const select = $('#analyticsChart');
  const previous = select.value;
  const options = chartOptions();
  select.innerHTML = options
    .map(([value, label]) => `<option value="${value}">${label}</option>`)
    .join('');
  if (options.some(([value]) => value === previous)) select.value = previous;
  $('#employeePicker').hidden = $('#analyticsScope').value !== 'individual';
  renderAnalytics();
}

function analyticsLabel(value, mode) {
  if (mode === 'daily') {
    const [, month, day] = value.split('-');
    return `${day}.${month}`;
  }
  const [year, month] = value.split('-');
  return `${month}.${year.slice(2)}`;
}

function employeeAt(point, login) {
  return point.employees.find((employee) => employee.login === login);
}

function selectedAnalyticsEmployees() {
  return state.analytics?.employees.filter(
    (employee) => state.analyticsEmployees.has(employee.login),
  ) || [];
}

function renderEmployeeChips() {
  const employees = state.analytics?.employees || [];
  if (!state.analyticsEmployees.size && employees.length) {
    const ownLogin = String(state.me?.login || '').toLowerCase();
    const initial = employees.find((employee) => employee.login === ownLogin) || employees[0];
    state.analyticsEmployees.add(initial.login);
  }
  $('#employeeChips').innerHTML = employees.map((employee) => `
    <button
      type="button"
      class="employee-chip${state.analyticsEmployees.has(employee.login) ? ' selected' : ''}"
      data-login="${escapeHtml(employee.login)}"
    >${escapeHtml(employee.nickname)}</button>
  `).join('');
}

function lineChart(series, labels, options = {}) {
  const width = 720;
  const height = 310;
  const pad = { left: 48, right: 18, top: 20, bottom: 38 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const values = series.flatMap((item) => item.values)
    .filter((value) => value != null && Number.isFinite(Number(value)))
    .map(Number);
  if (!values.length) return '<div class="empty">За период нет данных</div>';

  let min = options.rank ? Math.min(...values) : Math.min(0, ...values);
  let max = Math.max(...values);
  if (min === max) {
    min = options.rank ? Math.max(0, min - 1) : 0;
    max += 1;
  }
  const x = (index) => pad.left + (
    labels.length > 1 ? index * plotWidth / (labels.length - 1) : plotWidth / 2
  );
  const y = (value) => {
    const ratio = (Number(value) - min) / (max - min);
    return options.rank
      ? pad.top + ratio * plotHeight
      : pad.top + (1 - ratio) * plotHeight;
  };
  const format = options.percent ? percent : (value) => number(value);

  const grid = Array.from({ length: 5 }, (_, index) => {
    const ratio = index / 4;
    const gridY = pad.top + ratio * plotHeight;
    const value = options.rank
      ? min + ratio * (max - min)
      : max - ratio * (max - min);
    return `
      <line x1="${pad.left}" y1="${gridY}" x2="${width - pad.right}" y2="${gridY}" />
      <text x="${pad.left - 8}" y="${gridY + 4}" text-anchor="end">${escapeHtml(format(value))}</text>
    `;
  }).join('');

  const paths = series.map((item, seriesIndex) => {
    const points = item.values
      .map((value, index) => (
        value == null ? null : `${x(index)},${y(value)}`
      ))
      .filter(Boolean);
    if (!points.length) return '';
    const lastIndex = [...item.values].map((value, index) => (
      value == null ? null : index
    )).filter((value) => value != null).at(-1);
    const color = chartColors[seriesIndex % chartColors.length];
    const flags = (item.flags || []).map((flag, index) => {
      if (!flag || item.values[index] == null) return '';
      return `
        ${flag.penalties ? `<circle cx="${x(index)}" cy="${y(item.values[index])}" r="8" fill="none" stroke="#ff5c8a" stroke-width="2" />` : ''}
        ${flag.stream ? `<circle cx="${x(index)}" cy="${y(item.values[index])}" r="11" fill="none" stroke="#6ef2b2" stroke-width="2" />` : ''}
      `;
    }).join('');
    return `
      <polyline points="${points.join(' ')}" fill="none" stroke="${color}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
      ${flags}
      <circle cx="${x(lastIndex)}" cy="${y(item.values[lastIndex])}" r="5" fill="${color}" stroke="#08083b" stroke-width="3" />
    `;
  }).join('');

  const labelIndexes = [...new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1])];
  const xLabels = labelIndexes.map((index) => `
    <text x="${x(index)}" y="${height - 10}" text-anchor="${index === 0 ? 'start' : index === labels.length - 1 ? 'end' : 'middle'}">
      ${escapeHtml(labels[index])}
    </text>
  `).join('');

  return `
    <svg class="analytics-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(options.title || 'График')}">
      <g class="chart-grid">${grid}${xLabels}</g>
      <g>${paths}</g>
    </svg>
  `;
}

function barChart(items) {
  const max = Math.max(...items.map((item) => item.value), 0.01);
  return `
    <div class="ranking-bars">
      ${items.map((item, index) => `
        <div class="ranking-bar">
          <div><span>#${index + 1} ${escapeHtml(item.name)}</span><strong>${percent(item.value)}</strong></div>
          <i><b style="width:${Math.max(2, item.value / max * 100)}%"></b></i>
        </div>
      `).join('')}
    </div>
  `;
}

function renderChartLegend(series, showFlags = false) {
  const flags = showFlags ? `
    <span><i class="penalty-ring"></i>штраф</span>
    <span><i class="stream-ring"></i>трансляция</span>
  ` : '';
  $('#chartLegend').innerHTML = series.map((item, index) => `
    <span><i style="background:${chartColors[index % chartColors.length]}"></i>${escapeHtml(item.name)}</span>
  `).join('') + flags;
}

function renderAnalyticsSummary(scope, latest, selected) {
  if (!latest) {
    $('#analyticsSummary').innerHTML = '';
    return;
  }
  if (scope === 'team') {
    $('#analyticsSummary').innerHTML = `
      <div><span>Сотрудников</span><strong>${latest.team.employees}</strong></div>
      <div><span>Средний KPI</span><strong>${percent(latest.team.kpi)}</strong></div>
      <div><span>Смен</span><strong>${number(latest.team.shifts)}</strong></div>
      <div><span>Зоны</span><strong>🟢 ${latest.team.zones['🟢']} · 🟡 ${latest.team.zones['🟡']} · 🔴 ${latest.team.zones['🔴']}</strong></div>
    `;
    return;
  }
  const cards = selected.map((employee) => {
    const row = employeeAt(latest, employee.login);
    if (!row) return '';
    const controls = [
      row.penalties ? `−${row.penalties * 10}%` : '',
      row.stream ? '+5% трансляция' : '',
    ].filter(Boolean).join(' · ');
    return `
      <div>
        <span>${escapeHtml(employee.nickname)}</span>
        <strong>${percent(row.kpi)} · #${row.rank ?? '—'}</strong>
        ${controls ? `<small>${controls}</small>` : ''}
      </div>
    `;
  }).join('');
  $('#analyticsSummary').innerHTML = cards || '<div class="empty">Выберите сотрудника</div>';
}

function renderAnalytics() {
  if (!state.analytics) return;
  const scope = $('#analyticsScope').value;
  const chart = $('#analyticsChart').value || 'kpi';
  const weighted = $('#analyticsWeighted').checked;
  const metric = $('#analyticsMetric').value;
  const labels = state.analytics.points.map(
    (point) => analyticsLabel(point.label, state.analytics.mode),
  );
  const selected = selectedAnalyticsEmployees();
  let series = [];
  let title = '';
  let percentValues = false;
  let rankValues = false;
  let customChart = '';

  $('#metricField').hidden = chart !== 'metric';
  $('#weightedField').hidden = !['kpi', 'shifts'].includes(chart);
  $('#chartEyebrow').textContent = scope === 'team' ? 'Команда' : 'Сравнение сотрудников';

  if (scope === 'team') {
    if (chart === 'kpi') {
      title = weighted ? 'Средний взвешенный KPI' : 'Средний KPI';
      percentValues = true;
      series = [{
        name: title,
        values: state.analytics.points.map(
          (point) => point.team[weighted ? 'weighted_kpi' : 'kpi'],
        ),
      }];
    } else if (chart === 'shifts') {
      title = weighted ? 'Взвешенные смены команды' : 'Смены команды';
      series = [{
        name: title,
        values: state.analytics.points.map(
          (point) => point.team[weighted ? 'weighted_shifts' : 'shifts'],
        ),
      }];
    } else if (chart === 'metric') {
      title = `${metricLabels[metric]} команды`;
      series = [{
        name: metricLabels[metric],
        values: state.analytics.points.map((point) => point.team[metric]),
      }];
    } else if (chart === 'zones') {
      title = 'Распределение по зонам';
      series = ['🟢', '🟡', '🔴'].map((zone) => ({
        name: zone,
        values: state.analytics.points.map((point) => point.team.zones[zone]),
      }));
    } else {
      title = 'Топ сотрудников';
      const latest = state.analytics.points.at(-1);
      const top = [...(latest?.employees || [])]
        .filter((employee) => employee.shifts > 0)
        .sort((left, right) => right.kpi - left.kpi)
        .slice(0, 5)
        .map((employee) => ({ name: employee.nickname, value: employee.kpi }));
      customChart = top.length
        ? barChart(top)
        : '<div class="empty">За период нет данных</div>';
    }
  } else {
    if (chart === 'kpi') {
      title = weighted ? 'Взвешенный KPI' : 'KPI';
      percentValues = true;
    } else if (chart === 'rank') {
      title = 'Место в рейтинге';
      rankValues = true;
    } else if (chart === 'shifts') {
      title = weighted ? 'Взвешенные смены' : 'Смены';
    } else {
      title = metricLabels[metric];
    }
    series = selected.map((employee) => ({
      name: employee.nickname,
      values: state.analytics.points.map((point) => {
        const row = employeeAt(point, employee.login);
        if (!row) return null;
        if (chart === 'kpi') return row[weighted ? 'weighted_kpi' : 'kpi'];
        if (chart === 'rank') return row.rank;
        if (chart === 'shifts') return row[weighted ? 'weighted_shifts' : 'shifts'];
        return row[metric];
      }),
      flags: state.analytics.points.map((point) => {
        if (state.analytics.mode !== 'monthly') return null;
        const row = employeeAt(point, employee.login);
        return row ? { penalties: row.penalties, stream: row.stream } : null;
      }),
    }));
  }

  $('#chartTitle').textContent = title;
  const latestValues = series
    .map((item) => [...item.values].reverse().find((value) => value != null))
    .filter((value) => value != null);
  $('#chartCurrent').textContent = series.length === 1 && latestValues.length
    ? (percentValues ? percent(latestValues[0]) : number(latestValues[0]))
    : '';
  $('#analyticsChartArea').innerHTML = customChart || lineChart(series, labels, {
    percent: percentValues,
    rank: rankValues,
    title,
  });
  renderChartLegend(
    series,
    scope === 'individual' && state.analytics.mode === 'monthly',
  );
  renderAnalyticsSummary(
    scope,
    state.analytics.points.at(-1),
    selected,
  );
}

async function loadAnalytics(force = false) {
  const mode = $('#analyticsMode').value;
  const month = $('#analyticsMonth').value || state.month;
  const selectedDate = mode === 'daily' && month === state.month ? state.day : '';
  const cacheKey = `${mode}:${month}:${selectedDate}`;
  $('#analyticsChartArea').innerHTML = '<div class="loading-card chart-loading"></div>';
  try {
    if (!force && analyticsCache.has(cacheKey)) {
      state.analytics = analyticsCache.get(cacheKey);
    } else {
      const params = new URLSearchParams({ mode, month });
      if (selectedDate) params.set('date', selectedDate);
      state.analytics = await api(`/api/kpi/analytics?${params}`);
      analyticsCache.set(cacheKey, state.analytics);
    }
    const available = new Set(state.analytics.employees.map((employee) => employee.login));
    state.analyticsEmployees = new Set(
      [...state.analyticsEmployees].filter((login) => available.has(login)),
    );
    renderEmployeeChips();
    renderAnalytics();
  } catch (error) {
    $('#analyticsChartArea').innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
    showToast(error.message, true);
  }
}

function renderSettings() {
  if (!state.settings) return;
  $('#settingsMetrics').innerHTML = state.settings.metrics.map((item) => {
    const initiative = item.kind === 'initiative_bonus';
    const value = initiative ? item.value * 100 : item.value;
    return `
      <label class="setting-field">
        <span>${escapeHtml(item.metric)}</span>
        <div class="setting-input">
          <input
            type="number"
            min="0.001"
            step="0.001"
            value="${value}"
            data-setting-metric="${escapeHtml(item.metric)}"
            data-kind="${escapeHtml(item.kind)}"
            required
          >
          <b>${initiative ? '%' : '×'}</b>
        </div>
        <small>${escapeHtml(settingsMetricUnits[item.metric] || '')}</small>
      </label>
    `;
  }).join('');

  $('#settingsClubs').innerHTML = state.settings.clubs.map((item) => `
    <article class="club-setting" data-setting-club="${escapeHtml(item.club)}">
      <strong>${escapeHtml(item.club)}</strong>
      <label>
        <span>Будни</span>
        <input type="number" min="0" step="0.01" value="${item.weekday_weight}" data-weight="weekday_weight" required>
      </label>
      <label>
        <span>Выходные</span>
        <input type="number" min="0" step="0.01" value="${item.weekend_weight}" data-weight="weekend_weight" required>
      </label>
    </article>
  `).join('');

  const goals = state.settings.custom_goals || [];
  $('#customGoals').innerHTML = goals.length ? goals.map((goal) => `
    <button class="custom-goal-card" type="button" data-goal-key="${escapeHtml(goal.goal_key)}">
      <span>
        <strong>${escapeHtml(goal.name)}</strong>
        <small>${escapeHtml(goal.hashtag)} · ${escapeHtml(goal.audience_label)}</small>
      </span>
      <span class="custom-goal-meta">
        ${goal.active ? '' : '<i>Отключена</i>'}
        <small>${escapeHtml(goal.calculation_type_label)}</small>
        <b>→</b>
      </span>
    </button>
  `).join('') : '<div class="empty compact">Дополнительных целей пока нет</div>';
}

function updateCustomGoalType() {
  const type = $('#goalType').value;
  const config = customGoalTypeHints[type];
  $('#goalTypeHint').textContent = config.hint;
  $('#goalValueLabel').textContent = config.value;
  $('#goalValueRow').hidden = type === 'per_unit';
  $('#goalContributionLabel').textContent = config.contribution;
  $('#goalMaxRow').hidden = type !== 'per_unit';
  $('#goalOverfillRow').hidden = !['monthly_target', 'per_shift_target'].includes(type);
}

function openCustomGoal(goal = null) {
  $('#customGoalForm').reset();
  $('#goalKey').value = goal?.goal_key || '';
  $('#customGoalTitle').textContent = goal ? 'Редактирование KPI-цели' : 'Новая KPI-цель';
  $('#goalName').value = goal?.name || '';
  $('#goalHashtag').value = goal?.hashtag || '';
  $('#goalAudience').value = goal?.audience || 'all';
  $('#goalType').value = goal?.calculation_type || 'per_unit';
  $('#goalUnit').value = goal?.unit_label || 'шт.';
  $('#goalValue').value = goal?.value ?? 1;
  $('#goalContribution').value = goal ? goal.contribution_pct * 100 : 10;
  $('#goalMaxContribution').value = goal?.max_contribution_pct == null
    ? '' : goal.max_contribution_pct * 100;
  $('#goalMinShifts').value = goal?.min_profile_shifts ?? '';
  $('#goalIntegerOnly').checked = goal?.integer_only ?? true;
  $('#goalOverfill').checked = goal?.allow_overfulfillment ?? false;
  $('#disableCustomGoal').hidden = !goal || !goal.active;
  updateCustomGoalType();
  customGoalDialog.showModal();
}

async function loadSettings() {
  const month = $('#settingsMonth').value || state.month;
  $('#settingsMetrics').innerHTML = '<div class="loading-card"></div>';
  $('#settingsClubs').innerHTML = '<div class="loading-card"></div>';
  try {
    state.settings = await api(
      `/api/kpi/settings?month=${encodeURIComponent(month)}`,
    );
    renderSettings();
  } catch (error) {
    $('#settingsMetrics').innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
    $('#settingsClubs').innerHTML = '';
    showToast(error.message, true);
  }
}

async function initialize() {
  $('#datePicker').value = state.day;
  $('#dateDisplay').textContent = numericDayLabel(state.day);
  $('#analyticsMonth').value = state.month;
  syncMonthDisplay('#analyticsMonth', '#analyticsMonthDisplay');
  updateChartOptions();
  try {
    state.me = await api('/api/me');
    OmgApp.setIdentity(state.me);
    const saved = OmgApp.viewState();
    if (/^\d{4}-\d{2}-\d{2}$/.test(saved.day || '')) {
      state.day = saved.day;
      state.month = state.day.slice(0, 7);
    }
    if (['rating', 'shifts', 'name'].includes(saved.sort)) state.sort = saved.sort;
    $('#sortSelect').value = state.sort;
    $('#searchInput').value = saved.search || '';
    if (state.me.can_manage && saved.filters) state.filters = { ...state.filters, ...saved.filters };
    if (state.me.preview?.date) {
      state.day = state.me.preview.date;
      state.month = state.day.slice(0, 7);
      $('#datePicker').value = state.day;
      $('#dateDisplay').textContent = numericDayLabel(state.day);
      $('#analyticsMonth').value = state.month;
      syncMonthDisplay('#analyticsMonth', '#analyticsMonthDisplay');
    }
    $('#analyticsMonth').value = state.month;
    syncMonthDisplay('#analyticsMonth', '#analyticsMonthDisplay');
    $('#kpiUserName').textContent = `Команда OMG VR · ${state.me.name}`;
    $('#userBadge').textContent = state.me.role_name;
    $('#userBadge').classList.remove('skeleton');
    $('#myKpiTab span').textContent = state.me.can_edit_settings ? 'Команда' : 'Мой KPI';
    if (state.me.can_edit_settings) {
      $('#settingsTab').hidden = false;
      document.querySelector('.view-tabs').classList.add('owner-tabs');
      $('#settingsMonth').value = state.month;
      syncMonthDisplay('#settingsMonth', '#settingsMonthDisplay');
    }
    await loadData();
    if (['my', 'rating', 'analytics'].includes(saved.view)) await setKpiView(saved.view);
    OmgApp.restoreScroll(saved);
  } catch (error) {
    employeeList.innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
    showToast(error.message, true);
  }
}

function moveDay(offset) {
  const [year, month, day] = state.day.split('-').map(Number);
  const next = new Date(year, month - 1, day + offset);
  state.day = localIsoDate(next);
  state.month = state.day.slice(0, 7);
  $('#datePicker').value = state.day;
  $('#dateDisplay').textContent = numericDayLabel(state.day);
  $('#analyticsMonth').value = state.month;
  syncMonthDisplay('#analyticsMonth', '#analyticsMonthDisplay');
  state.analytics = null;
  loadData();
}

$('#previousDay').addEventListener('click', () => moveDay(-1));
$('#nextDay').addEventListener('click', () => moveDay(1));
$('#datePicker').addEventListener('change', (event) => {
  if (!event.target.value) return;
  state.day = event.target.value;
  state.month = state.day.slice(0, 7);
  $('#dateDisplay').textContent = numericDayLabel(state.day);
  $('#analyticsMonth').value = state.month;
  syncMonthDisplay('#analyticsMonth', '#analyticsMonthDisplay');
  state.analytics = null;
  loadData();
});
$('#searchInput').addEventListener('input', renderEmployees);

$('#summary').addEventListener('click', event => {
  const button = event.target.closest('[data-team-filter]');
  if (!button || !state.me.can_manage) return;
  const key = button.dataset.teamFilter;
  const enable = button.getAttribute('aria-pressed') !== 'true';
  state.filters = {
    club: '', zone: enable && key === 'red' ? '🔴' : '',
    attention: enable && key === 'attention', penalty: enable && key === 'penalty',
  };
  $('#searchInput').value = '';
  renderManagerFilters();
  renderEmployees();
});

$('#managerFilters').addEventListener('change', (event) => {
  const mapping = {
    clubFilter: 'club',
    zoneFilter: 'zone',
  };
  const key = mapping[event.target.id];
  if (!key) return;
  state.filters[key] = event.target.value;
  renderManagerFilters();
  renderEmployees();
});

$('#managerFiltersToggle').addEventListener('click', () => {
  if (!employeeDesktopViewport.matches) {
    const sheet = $('#filterSheet');
    sheet.append($('#managerFilters'));
    sheet.showModal();
    renderManagerFilters();
    $('#showRating').focus();
    return;
  }
  state.managerFiltersCollapsed = !state.managerFiltersCollapsed;
  try {
    localStorage.setItem(
      'omg-kpi-manager-filters',
      state.managerFiltersCollapsed ? 'collapsed' : 'expanded',
    );
  } catch (_error) {
    // Private browsing may block localStorage.
  }
  renderManagerFilters();
});

$('#showRating').addEventListener('click', () => $('#filterSheet').close());
$('#filterSheet').addEventListener('click', event => {
  if (event.target === event.currentTarget) event.currentTarget.close();
});
$('#filterSheet').addEventListener('close', () => {
  $('#filterSheet').after($('#managerFilters'));
  renderManagerFilters();
});
employeeDesktopViewport.addEventListener('change', renderManagerFilters);
$('#penaltyToggle').addEventListener('click', () => {
  state.filters.penalty = !state.filters.penalty;
  renderManagerFilters();
  renderEmployees();
});
$('#attentionToggle').addEventListener('click', () => {
  state.filters.attention = !state.filters.attention;
  renderManagerFilters();
  renderEmployees();
});

$('#resetFilters').addEventListener('click', () => {
  state.filters = {
    club: '',
    zone: '',
    attention: false,
  };
  $('#searchInput').value = '';
  renderManagerFilters();
  renderEmployees();
});

$('#exportKpiExcel').addEventListener('click', exportKpiExcel);

$('#sortSelect').addEventListener('change', (event) => {
  state.sort = event.target.value;
  renderEmployees();
});

function hasPulse() {
  return state.myKpi && !state.me?.can_edit_settings;
}

function syncPulseVisibility() {
  const view = document.querySelector('.view-tab.active').dataset.view;
  const analytics = view === 'analytics';
  $('#pulseAnalytics').hidden = !analytics || !hasPulse();
  $('#analyticsView').hidden = !analytics || (hasPulse() && !expandedAnalytics);
  document.body.dataset.kpiView = view;
  document.querySelector('.topbar h1').textContent = {
    my: state.me?.can_edit_settings ? 'Команда' : 'Моя неделя',
    rating: 'Рейтинг', analytics: 'Аналитика', settings: 'Настройки',
  }[view];
  syncKpiDesktopPresentation();
}

document.querySelector('.shell').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.pulseDay) {
    $('#datePicker').value = button.dataset.pulseDay;
    $('#datePicker').dispatchEvent(new Event('change'));
  }
  if (button.dataset.pulseMode) {
    pulseMode = button.dataset.pulseMode;
    renderPulseCharts();
  }
  if (button.id === 'retryPulse' || button.id === 'retryAnalytics') loadPulseSeries();
  if (button.id === 'advancedAnalytics') {
    expandedAnalytics = !expandedAnalytics;
    syncPulseVisibility();
    renderPulseCharts();
    if (expandedAnalytics) {
      if (!state.analytics) loadAnalytics();
      $('#analyticsView').scrollIntoView({block:'start'});
    }
  }
  if (button.id === 'pulseRating' || (button.id === 'myPosition' && employeeDesktopViewport.matches)) {
    setKpiView(button.id === 'pulseRating' ? 'rating' : 'my');
    window.scrollTo(0, 0);
  }
  if (button.id === 'findMe' || (button.id === 'myPosition' && !employeeDesktopViewport.matches)) {
    $('#searchInput').value = '';
    if (state.me.can_manage) $('#resetFilters').click();
    renderEmployees();
    const card = employeeList.querySelector('.is-me');
    if (card) card.scrollIntoView({block:'center'});
    else showToast('Пока нет в рейтинге');
  }
});

async function setKpiView(view) {
  const tab = document.querySelector(`.view-tab[data-view="${view}"]`);
  if (!tab || tab.hidden) return;
  if (employeeDialog.open) employeeDialog.close();
  document.querySelectorAll('.view-tab').forEach(
    (button) => button.classList.toggle('active', button === tab),
  );
  const analytics = view === 'analytics';
  const settings = view === 'settings';
  $('#myView').hidden = view !== 'my';
  $('#ratingView').hidden = view !== 'rating';
  syncPulseVisibility();
  $('#settingsView').hidden = !settings;
  if (analytics && !$('#analyticsView').hidden && !state.analytics) await loadAnalytics();
  if (settings && !state.settings) await loadSettings();
}

document.querySelector('.view-tabs').addEventListener('click', async (event) => {
  const tab = event.target.closest('[data-view]');
  if (tab) { window.scrollTo(0, 0); await setKpiView(tab.dataset.view); }
});
employeeList.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const card = event.target.closest('.employee-card');
  if (!card) return;
  event.preventDefault();
  card.click();
});

function saveKpiView() {
  if (!state.me) return;
  OmgApp.saveView({
    day: state.day, sort: state.sort, filters: state.filters,
    search: $('#searchInput').value,
    view: document.querySelector('.view-tab.active')?.dataset.view,
  });
}
window.addEventListener('pagehide', saveKpiView);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveKpiView(); });

$('#myKpi').addEventListener('click', async (event) => {
  if (event.target.closest('.open-owner-settings')) {
    document.querySelector('[data-view="settings"]')?.click();
    return;
  }
  if (!state.myKpi) return;
  const metricButton = event.target.closest('[data-metric]');
  if (metricButton) {
    state.selected = state.myKpi;
    await showMetricEntries(metricButton.dataset.metric);
    return;
  }
  const hashtag = event.target.closest('[data-hashtag]');
  if (hashtag) {
    state.selected = state.myKpi;
    await showMetricEntries('hashtag:' + hashtag.dataset.hashtag);
  }
  if (event.target.closest('.manage-self')) renderDialog(state.myKpi);
});

$('#freshness').addEventListener('click', (event) => {
  if (event.target.closest('#refreshKpi')) { pulseSeries = null; loadData(); }
});

$('#analyticsMode').addEventListener('change', () => loadAnalytics());
$('#analyticsMonth').addEventListener('change', (event) => {
  if (!event.target.value) return;
  syncMonthDisplay('#analyticsMonth', '#analyticsMonthDisplay');
  loadAnalytics();
});
$('#analyticsScope').addEventListener('change', updateChartOptions);
$('#analyticsChart').addEventListener('change', renderAnalytics);
$('#analyticsMetric').addEventListener('change', renderAnalytics);
$('#analyticsWeighted').addEventListener('change', renderAnalytics);
$('#settingsMonth').addEventListener('change', (event) => {
  if (!event.target.value) return;
  syncMonthDisplay('#settingsMonth', '#settingsMonthDisplay');
  state.settings = null;
  loadSettings();
});
$('#settingsForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const metrics = {};
  document.querySelectorAll('[data-setting-metric]').forEach((input) => {
    const rawValue = input.valueAsNumber;
    metrics[input.dataset.settingMetric] = (
      input.dataset.kind === 'initiative_bonus'
        ? rawValue / 100
        : rawValue
    );
  });
  const clubs = {};
  document.querySelectorAll('[data-setting-club]').forEach((row) => {
    clubs[row.dataset.settingClub] = {
      weekday_weight: row.querySelector('[data-weight="weekday_weight"]').valueAsNumber,
      weekend_weight: row.querySelector('[data-weight="weekend_weight"]').valueAsNumber,
    };
  });
  const saveButton = $('#saveSettings');
  saveButton.disabled = true;
  saveButton.textContent = 'Сохраняю…';
  try {
    state.settings = await api('/api/kpi/settings', {
      method: 'PUT',
      body: JSON.stringify({
        month: $('#settingsMonth').value,
        metrics,
        clubs,
      }),
    });
    analyticsCache.clear(); pulseSeries = null;
    state.analytics = null;
    renderSettings();
    showToast(`Настройки действуют с ${monthLabel($('#settingsMonth').value)}`);
    await loadData();
  } catch (error) {
    showToast(error.message, true);
  } finally {
    saveButton.disabled = false;
    saveButton.textContent = 'Сохранить настройки';
  }
});
$('#addCustomGoal').addEventListener('click', () => openCustomGoal());
$('#customGoals').addEventListener('click', (event) => {
  const card = event.target.closest('[data-goal-key]');
  if (!card) return;
  const goal = (state.settings?.custom_goals || []).find(
    (item) => item.goal_key === card.dataset.goalKey,
  );
  if (goal) openCustomGoal(goal);
});
$('#goalType').addEventListener('change', updateCustomGoalType);
$('#customGoalForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const saveButton = $('#saveCustomGoal');
  saveButton.disabled = true;
  try {
    const maxContribution = $('#goalMaxContribution').valueAsNumber;
    const minShifts = $('#goalMinShifts').valueAsNumber;
    state.settings = await api('/api/kpi/goals', {
      method: 'POST',
      body: JSON.stringify({
        month: $('#settingsMonth').value,
        goal_key: $('#goalKey').value || undefined,
        name: $('#goalName').value,
        hashtag: $('#goalHashtag').value,
        audience: $('#goalAudience').value,
        calculation_type: $('#goalType').value,
        unit_label: $('#goalUnit').value,
        value: $('#goalValue').valueAsNumber,
        contribution_pct: $('#goalContribution').valueAsNumber / 100,
        max_contribution_pct: Number.isFinite(maxContribution)
          ? maxContribution / 100 : null,
        min_profile_shifts: Number.isFinite(minShifts) ? minShifts : null,
        integer_only: $('#goalIntegerOnly').checked,
        allow_overfulfillment: $('#goalOverfill').checked,
      }),
    });
    analyticsCache.clear(); pulseSeries = null;
    state.analytics = null;
    renderSettings();
    customGoalDialog.close();
    showToast('KPI-цель сохранена');
    await loadData();
  } catch (error) {
    showToast(error.message, true);
  } finally {
    saveButton.disabled = false;
  }
});
$('#disableCustomGoal').addEventListener('click', async () => {
  const goalKey = $('#goalKey').value;
  if (!goalKey || !window.confirm('Отключить цель с выбранного месяца?')) return;
  try {
    state.settings = await api(`/api/kpi/goals/${encodeURIComponent(goalKey)}/disable`, {
      method: 'POST',
      body: JSON.stringify({ month: $('#settingsMonth').value }),
    });
    analyticsCache.clear(); pulseSeries = null;
    state.analytics = null;
    renderSettings();
    customGoalDialog.close();
    showToast('KPI-цель отключена');
    await loadData();
  } catch (error) {
    showToast(error.message, true);
  }
});
$('#employeeChips').addEventListener('click', (event) => {
  const chip = event.target.closest('[data-login]');
  if (!chip) return;
  const login = chip.dataset.login;
  if (state.analyticsEmployees.has(login)) {
    if (state.analyticsEmployees.size === 1) {
      showToast('Оставьте хотя бы одного сотрудника', true);
      return;
    }
    state.analyticsEmployees.delete(login);
  } else if (state.analyticsEmployees.size >= 5) {
    showToast('Можно сравнить не больше пяти сотрудников', true);
    return;
  } else {
    state.analyticsEmployees.add(login);
  }
  renderEmployeeChips();
  renderAnalytics();
});

employeeList.addEventListener('click', (event) => {
  const card = event.target.closest('.employee-card');
  if (!card) return;
  const employee = state.employees.find((item) => item.login === card.dataset.login);
  if (employee) renderDialog(employee);
});

document.addEventListener('click', (event) => {
  if (event.target.closest('.close-dialog')) {
    event.target.closest('dialog')?.close();
  }
});

employeeDialog.addEventListener('click', async (event) => {
  const hashtagButton = event.target.closest('[data-hashtag]');
  if (hashtagButton) {
    await showMetricEntries(`hashtag:${hashtagButton.dataset.hashtag}`);
    return;
  }
  const metricButton = event.target.closest('[data-metric]');
  if (metricButton) {
    await showMetricEntries(metricButton.dataset.metric);
    return;
  }
  if (event.target.id === 'addPenalty') {
    $('#penaltyEmployee').textContent = state.selected.nickname;
    $('#penaltyReason').value = '';
    penaltyDialog.showModal();
  }
  if (event.target.id === 'streamToggle') {
    try {
      await api('/api/streams', {
        method: 'POST',
        body: JSON.stringify({
          month: state.month,
          employee_login: state.selected.login,
          enabled: event.target.checked,
        }),
      });
      showToast('Отметка трансляции сохранена');
      analyticsCache.clear(); pulseSeries = null;
      state.analytics = null;
      employeeDialog.close();
      await loadData();
    } catch (error) {
      event.target.checked = !event.target.checked;
      showToast(error.message, true);
    }
  }
  const cancelButton = event.target.closest('.cancel-penalty');
  if (cancelButton) {
    const reason = window.prompt('Причина отмены штрафа');
    if (!reason) return;
    try {
      await api(`/api/penalties/${cancelButton.dataset.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      showToast('Штраф отменён');
      analyticsCache.clear(); pulseSeries = null;
      state.analytics = null;
      employeeDialog.close();
      await loadData();
    } catch (error) {
      showToast(error.message, true);
    }
  }
});

$('#penaltyForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/api/penalties', {
      method: 'POST',
      body: JSON.stringify({
        month: state.month,
        employee_login: state.selected.login,
        reason: $('#penaltyReason').value,
      }),
    });
    penaltyDialog.close();
    employeeDialog.close();
    showToast('Штраф −10% добавлен');
    analyticsCache.clear(); pulseSeries = null;
    state.analytics = null;
    await loadData();
  } catch (error) {
    showToast(error.message, true);
  }
});

initialize();

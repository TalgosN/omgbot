/* Isolated, read-only design samples. This file never calls the bot or KPI APIs. */
const demo = {
  name: 'Миша', kpi: 118, weighted: 124, rank: 3, shifts: 14, weightedShifts: 16,
  change: 8, date: '13.12.2026', month: 'Декабрь',
  metrics: [
    { name: 'Отзывы', fact: 8, target: 10, percent: 80, missing: 'Ещё 2 до нормы' },
    { name: 'Анкеты', fact: 14, target: 14, percent: 100, missing: 'Норма выполнена' },
    { name: 'Продления', fact: 6, target: 7, percent: 86, missing: 'Ещё 1 до нормы' },
  ],
  people: [
    { name: 'Аня', kpi: 162, shifts: 18, rank: 1, change: 4 },
    { name: 'Сергей', kpi: 133, shifts: 16, rank: 2, change: 2 },
    { name: 'Миша', kpi: 118, shifts: 14, rank: 3, change: 8, own: true },
    { name: 'Настя', kpi: 104, shifts: 15, rank: 4, change: -2 },
    { name: 'Ваня', kpi: 92, shifts: 12, rank: 5, change: 3 },
  ],
};
const variant = document.body.dataset.concept;
const titles = { a: 'Original / evolution', b: 'Performance / bold', c: 'Club / signature' };
const path = {
  home: '<path d="M3 11 12 3l9 8v9h-6v-7H9v7H3Z"/>',
  rank: '<path d="M4 20v-7h4v7m2 0V4h4v16m2 0V9h4v11"/>',
  chart: '<path d="M3 3v18h18M6 15l5-5 4 3 6-8"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
};
const icon = (key) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path[key]}</svg>`;
const date = () => `<button class="date-chip" data-sheet="date"><span>${demo.month} · KPI на дату</span><b>${demo.date}</b><i>⌄</i></button>`;
const smallStats = () => `<div class="small-stats">
  <button class="tile stat-tile" data-view="rating"><span>Место в рейтинге</span><strong>03<em> / 20</em></strong><small>Смотреть команду ${icon('arrow')}</small></button>
  <button class="tile stat-tile" data-sheet="shifts"><span>Отработано смен</span><strong>14</strong><small>Смотреть записи ${icon('arrow')}</small></button>
</div>`;
const metrics = () => demo.metrics.map((metric, i) => `<button class="metric-tile tile" data-metric="${i}">
  <div class="metric-top"><span>${metric.name}</span>${icon('arrow')}</div>
  <strong>${metric.fact}<em> / ${metric.target}</em></strong><span class="progress"><i style="width:${metric.percent}%"></i></span>
  <small class="${metric.percent >= 100 ? 'positive' : ''}">${metric.missing}</small>
</button>`).join('');
const metricSection = () => `<div class="section-heading"><h2>ТВОИ ПОКАЗАТЕЛИ</h2><span>Нажми для деталей</span></div><div class="metric-grid">${metrics()}</div>`;
const hero = () => `<button class="score-tile tile" data-sheet="calculation"><span class="overline">ИТОГОВЫЙ KPI</span><div class="score"><strong>118</strong><b>%</b></div><div class="score-bottom"><span class="change">↗ +8 п.п. за день</span><span class="score-more">Как считается ${icon('arrow')}</span></div></button>`;
const personRow = (person) => `<button class="person-tile tile${person.own ? ' is-you' : ''}" data-person="${person.rank}">
  <span class="rank-number">${String(person.rank).padStart(2, '0')}</span>
  <span class="person-name"><b>${person.name}${person.own ? '<i>ТЫ</i>' : ''}</b><small>${person.shifts} смен</small></span>
  <span class="person-kpi"><b>${person.kpi}<em>%</em></b><small class="${person.change > 0 ? 'positive' : 'negative'}">${person.change > 0 ? '+' : ''}${person.change} п.п.</small></span>
</button>`;
const search = () => `<label class="search"><span>⌕</span><input id="search" type="search" placeholder="Найти сотрудника" aria-label="Найти сотрудника"></label>`;

function renderPersonal() {
  if (variant === 'a') return `<div class="screen-title"><p>МИША · ЛИЧНЫЙ РЕЗУЛЬТАТ</p><h1>МОЙ KPI</h1></div>${date()}${hero()}${smallStats()}${metricSection()}`;
  if (variant === 'b') return `<div class="screen-title"><p>МИША / ${demo.month.toUpperCase()}</p><h1>ТВОЙ РЕЗУЛЬТАТ.</h1></div>${date()}
    <div class="open-score"><span class="overline">ИТОГОВЫЙ KPI</span><div class="score"><strong>118</strong><b>%</b></div><span class="change">↗ +8 п.п. за день</span><button class="text-action" data-sheet="calculation">Что внутри результата ${icon('arrow')}</button></div>
    ${smallStats()}<button class="focus-tile tile" data-metric="0"><div><span>ОТЗЫВЫ</span><h2>ДО НОРМЫ — 2</h2><small>Сейчас 8 из 10 · открыть записи</small></div><b>80<em>%</em></b></button>
    <div class="other-metrics">${demo.metrics.slice(1).map((metric, i) => `<button data-metric="${i + 1}" class="tile compact-metric"><span>${metric.name}</span><strong>${metric.fact}<small> / ${metric.target}</small></strong>${icon('arrow')}</button>`).join('')}</div>`;
  return `<div class="screen-title"><p>ДЕКАБРЬ · ЛИЧНЫЙ KPI</p><h1>НА СВОЁМ<br>УРОВНЕ.</h1></div>
    <div class="signature-card tile"><div class="signature-head"><span>МИША</span><button data-sheet="date">${demo.date} ⌄</button></div>
    <button class="signature-score" data-sheet="calculation"><span>Итоговый KPI</span><div class="score"><strong>118</strong><b>%</b></div><small>↗ +8 п.п. за день</small></button>
    <div class="signature-footer"><button data-view="rating"><span>Рейтинг</span><b>03 <small>/ 20</small></b></button><button data-sheet="shifts"><span>Смены</span><b>14</b></button></div></div>
    <div class="section-heading"><h2>ТВОИ ПОКАЗАТЕЛИ</h2><span>Факт / норма</span></div><div class="signature-metrics">${metrics()}</div>`;
}

function renderRating() {
  const top = variant === 'a' ? `<div class="screen-title"><p>РЕЗУЛЬТАТЫ КОМАНДЫ</p><h1>РЕЙТИНГ</h1></div>${date()}
    <button class="rating-own tile" data-view="my"><span>ТВОЁ МЕСТО<strong>03<em> / 20</em></strong></span><div><b>118<em>%</em></b><small>Мой KPI ${icon('arrow')}</small></div></button>`
    : variant === 'b' ? `<div class="screen-title"><p>КОМАНДА OMG VR / ДЕКАБРЬ</p><h1>В ОДНОЙ<br>КОМАНДЕ.</h1></div>${date()}<div class="ranking-intro"><span>ПОЗИЦИЯ<span>03</span></span><p>Твой KPI <b>118%</b><small>20 сотрудников в рейтинге</small></p></div>`
    : `<div class="screen-title"><p>КОМАНДА OMG VR</p><h1>НАШ РЕЙТИНГ.</h1></div>${date()}<button class="signature-position tile" data-view="my"><span>ТВОЁ МЕСТО<strong>03</strong></span><div><span>Итоговый KPI</span><b>118%</b><small>Мой результат ${icon('arrow')}</small></div></button>`;
  return `${top}${search()}<div class="list-heading"><span>Сотрудник</span><span>KPI / за день</span></div><div id="people" class="people ${variant === 'b' ? 'podium' : ''}">${demo.people.map(personRow).join('')}</div><p class="sample-note">Показаны 5 из 20 · демонстрационные данные</p>`;
}

document.querySelector('#app').innerHTML = `<header class="brand-header"><a class="brand" href="index.html" aria-label="OMG VR — выбор концепции"><span>OMG</span><b>VR</b></a><span>КОМАНДА · МИША</span></header>
  <main><section id="my">${renderPersonal()}</section><section id="rating" hidden>${renderRating()}</section><p class="demo-note">МАКЕТ ${variant.toUpperCase()} · ДЕМО-ДАННЫЕ</p></main>
  <nav class="bottom-nav" aria-label="Основные разделы"><button data-view="my" class="active">${icon('home')}<span>Мой KPI</span></button><button data-view="rating">${icon('rank')}<span>Рейтинг</span></button><button data-sheet="analytics">${icon('chart')}<span>Аналитика</span></button></nav>
  <dialog id="sheet"><div class="sheet-handle"></div><button class="sheet-close" aria-label="Закрыть">×</button><div id="sheetContent"></div></dialog>`;

function setView(view) {
  document.querySelector('#my').hidden = view !== 'my';
  document.querySelector('#rating').hidden = view !== 'rating';
  document.querySelectorAll('.bottom-nav [data-view]').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === view);
    button.setAttribute('aria-current', button.dataset.view === view ? 'page' : 'false');
  });
  window.scrollTo(0, 0);
}
function openSheet(title, content) {
  document.querySelector('#sheetContent').innerHTML = `<p class="overline">OMG KPI · ДЕМО</p><h2>${title}</h2>${content}`;
  document.querySelector('#sheet').showModal();
}
document.addEventListener('click', (event) => {
  const nav = event.target.closest('[data-view]');
  if (nav) setView(nav.dataset.view);
  const metric = event.target.closest('[data-metric]');
  if (metric) {
    const item = demo.metrics[Number(metric.dataset.metric)];
    openSheet(item.name, `<p class="sheet-score">${item.fact} <small>/ ${item.target}</small></p><p>${item.missing}. Норма учитывает отработанные смены.</p><div class="entry"><b>12 декабря · Каширка</b><span>Пример исходной записи показателя</span></div><p class="sample-note">Это демонстрация детализации, не реальные записи сотрудника.</p>`);
  }
  const person = event.target.closest('[data-person]');
  if (person) {
    const item = demo.people.find((row) => row.rank === Number(person.dataset.person));
    if (item.own) setView('my');
    else openSheet(item.name, `<p class="sheet-score">${item.kpi}%</p><p>Место ${item.rank} · смен ${item.shifts}</p><p class="sample-note">Демонстрационная карточка. Рабочие права доступа и расчёты здесь не меняются.</p>`);
  }
  const action = event.target.closest('[data-sheet]')?.dataset.sheet;
  if (action === 'calculation') openSheet('Из чего сложился KPI', `<p>Основной результат — 118%. Взвешенный — 124%.</p><p>Взвешенные значения учитывают коэффициенты смен. На главной показан обычный KPI, чтобы не смешивать два результата.</p><div class="entry"><b>Смены</b><span>14 обычных · 16 взвешенных</span></div><p class="sample-note">Демо-показатели для сравнения дизайна. Формулы рабочего приложения не затронуты.</p>`);
  if (action === 'shifts') openSheet('Смены за декабрь', '<p class="sheet-score">14</p><div class="entry"><b>12 декабря · Каширка</b><span>Пример записи смены</span></div><p class="sample-note">В рабочем приложении здесь остаётся существующая история смен.</p>');
  if (action === 'date') openSheet('Контекст даты', '<p>13 декабря 2026</p><p>Во всех трёх концепциях использован одинаковый набор демо-данных. В рабочем приложении сохраняется существующий выбор дня и месяца.</p>');
  if (action === 'analytics') openSheet('Динамика KPI', '<p class="sheet-score">118%</p><p class="positive">+8 п.п. к предыдущему дню</p><div class="mini-chart" aria-label="Демонстрационная динамика KPI"><svg viewBox="0 0 320 130"><path d="M5 118 55 102 105 82 155 72 205 46 255 40 315 7" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg></div><p class="sample-note">Макет раздела. В рабочем модуле остаются реальные графики по дням и месяцам.</p>');
  if (event.target.closest('.sheet-close')) document.querySelector('#sheet').close();
});
document.querySelector('#search').addEventListener('input', (event) => {
  const people = demo.people.filter((row) => row.name.toLowerCase().includes(event.target.value.toLowerCase()));
  document.querySelector('#people').innerHTML = people.length ? people.map(personRow).join('') : '<p class="sample-note">Никого не найдено</p>';
});
setView(new URLSearchParams(location.search).get('view') === 'rating' ? 'rating' : 'my');

const tg = window.Telegram?.WebApp;
const shiftActions = document.querySelector('#shiftActions');
const externalLink = document.querySelector('#openExternalShift');
const configLink = document.querySelector('#openShiftConfig');
const reportProblemLink = document.querySelector('#reportProblem');
const errorCard = document.querySelector('#shiftError');
const shiftReportTest = document.querySelector('#shiftReportTest');
const scheduleState = { date: null, view: 'mine', data: null };
const schedulePanel = document.querySelector('#shiftSchedule');
const consumablesLink = document.querySelector('#shiftConsumablesLink');
const consumablesLinkStatus = document.querySelector('#consumablesLinkStatus');
const shiftTasksStatus = document.querySelector('#shiftTasksStatus');
let employeeDashboardData = null;
let taskDashboardData = null;
let ownerDashboardData = null;
let activeTodayDate = null;
let shiftReportAvailable = false;
let canSelectReportClub = false;

tg?.ready();
tg?.expand();
tg?.setHeaderColor('#0d0913');
tg?.setBackgroundColor('#0d0913');

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  }[char]));
}

function number(value) {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
    .format(Number(value || 0));
}

function reviewAlertTitle(count) {
  const tail = count % 100;
  const last = count % 10;
  if (tail < 11 || tail > 14) {
    if (last === 1) return `${count} решение ждёт подтверждения`;
    if (last >= 2 && last <= 4) return `${count} решения ждут подтверждения`;
  }
  return `${count} решений ждут подтверждения`;
}

function dateLabel(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric', month: 'long', weekday: 'short',
  }).format(new Date(year, month - 1, day));
}

function relativeDateLabel(value, today) {
  const selected = new Date(`${value}T00:00:00`);
  const current = new Date(`${today}T00:00:00`);
  const days = Math.round((selected - current) / 86400000);
  if (days === 0) return 'Сегодня';
  if (days === 1) return 'Завтра';
  return `Через ${days} дн.`;
}

function shortDate(value) {
  if (!value) return '—';
  const [year, month, day] = String(value).slice(0, 10).split('-');
  return `${day}.${month}.${year}`;
}

function clock(value) {
  const match = String(value || '').match(/(?:T|\s)(\d{2}:\d{2})|^(\d{2}:\d{2})/);
  return match ? (match[1] || match[2]) : '—';
}

function shiftTime(shift) {
  if (shift.start && shift.end) return `${shift.start}–${shift.end}`;
  return `${number(shift.duration)} ч`;
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}), 'X-Telegram-Init-Data': tg?.initData || '' };
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await OmgApp.request(path, {
    ...options,
    headers,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || 'Не удалось загрузить данные');
    error.payload = payload;
    throw error;
  }
  return payload;
}

function reportState(report) {
  if (report.state === 'completed') return { label: 'Готово', icon: '✓', className: 'done' };
  if (report.state === 'sending') return { label: 'Повторить отправку', icon: '→', className: 'progress' };
  if (report.state === 'in_progress') return { label: 'Продолжить', icon: '→', className: 'progress' };
  return { label: 'Начать', icon: '→', className: 'idle' };
}

function reportUrl(report, club) {
  return `/shift-report?action=${encodeURIComponent(report.action)}&club=${encodeURIComponent(club)}`;
}

function reportAction(report, club) {
  const state = reportState(report);
  const time = clock(report.completed_at || report.finished_at);
  const caption = report.state === 'completed'
    ? state.label + (time === '—' ? '' : ' · ' + time)
    : state.label + ' →';
  const path = report.action === 'open'
    ? 'M3 17h18M6 20h12M7 14a5 5 0 0 1 10 0M12 3v3M3 7l2 2m16-2-2 2'
    : 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z';
  const body = `<span><strong>${escapeHtml(report.action_label)}</strong><small>${caption}</small></span><svg aria-hidden="true" class="ui-icon" viewBox="0 0 24 24"><path d="${path}"/></svg>`;
  if (report.state === 'completed') {
    return `<div class="today-report ${report.action} ${state.className}">${body}</div>`;
  }
  const href = reportUrl(report, club);
  return `<a class="today-report ${report.action} ${state.className}" href="${href}">${body}</a>`;
}

function panelIcon(name) {
  const paths = {
    clock: 'M12 7v5l4 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
    check: 'M4 12l5 5L20 6',
    alert: 'M12 3 2 21h20Zm0 6v5m0 3v.5',
    next: 'M9 5l7 7-7 7',
    skipped: 'M5 12h14',
  };
  return `<svg class="ui-icon ${name}" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
}

function bookingRows(group, date) {
  const bookings = group?.bookings || [];
  if (!bookings.length) return '<div class="panel-row">Броней сегодня нет</div>';
  const now = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  }).format(new Date());
  const ordered = [...bookings].sort((a,b) => clock(a.start).localeCompare(clock(b.start)));
  const upcoming = ordered.find(item => date + ' ' + clock(item.start) >= now);
  const active = ordered.find(item => date + ' ' + clock(item.start) <= now && date + ' ' + clock(item.end) > now);
  const item = active || upcoming || ordered.at(-1);
  const label = active ? 'Сейчас' : upcoming ? 'Следующая' : 'Последняя';
  return `<button class="panel-row" data-page="feed">
    ${panelIcon('clock')}<span>${clock(item.start)} – ${clock(item.end)}
    <small>${label} · ${number(item.participants)} гост.</small></span>
    <b>${bookings.length > 1 ? 'Все ' + bookings.length : 'Лента'}</b>${panelIcon('next')}</button>`;
}

function shiftTaskState(task) {
  if (task.status === 'completed') return { label: 'Готово', className: 'completed', icon: '✓' };
  if (task.status === 'skipped') return { label: 'Пропущено', className: 'skipped', icon: '—' };
  if (task.overdue) return { label: 'Просрочено', className: 'overdue', icon: '!' };
  if (task.status === 'in_progress') return { label: 'В работе', className: 'progress', icon: '●' };
  return { label: `до ${clock(task.due_at)}`, className: 'pending', icon: '○' };
}

function shiftTasks(club, date) {
  return (taskDashboardData?.groups || []).flatMap((group) => (
    group.clubs.filter((item) => !club || (item.club === club && item.date === date)).map((item) => ({
      ...item, title: group.title,
    }))
  ));
}

function todayTasks(club, date) {
  const tasks = shiftTasks(club, date);
  if (!tasks.length) return '';
  const completed = tasks.filter((task) => task.status === 'completed').length;
  return `<h2 class="panel-heading">Задачи смены<a href="/shift/tasks">${completed} / ${tasks.length} →</a></h2>
    <div class="panel-list">${tasks.map(task => {
      const state = shiftTaskState(task);
      const done = task.status === 'completed';
      const icon = done ? 'check' : task.status === 'skipped' ? 'skipped' : task.overdue ? 'alert' : 'clock';
      const detail = done && task.completed_at ? 'Готово · ' + clock(task.completed_at)
        : task.status === 'in_progress' && !task.overdue ? 'В работе · до ' + clock(task.due_at) : state.label;
      const body = `${panelIcon(icon)}<span>${escapeHtml(task.title)}<small>${detail}</small></span>`;
      return task.can_execute || done
        ? `<a class="panel-row" href="/shift/tasks?task=${task.id}">${body}${panelIcon('next')}</a>`
        : `<div class="panel-row">${body}</div>`;
    }).join('')}</div>`;
}

function renderFeed(contexts, today) {
  const events = [];
  function add(date, time, title, detail, url = '') {
    const hour = clock(time);
    const stamp = /^\d{4}-\d\d-\d\d/.test(time) ? time.slice(0, 10) : date;
    events.push({stamp, hour, title, detail, url});
  }
  for (const shift of contexts) {
    if (shift.report_available) {
      for (const action of shift.available_actions || ['open', 'close']) {
        const opening = action === 'open';
        const report = shift.reports[action] || {action, state:'not_started'};
        const done = report.state === 'completed';
        const actual = report.state === 'cancelled' ? null : report.completed_at || report.finished_at || report.started_at;
        const planned = opening ? shift.start : shift.end;
        let date = shift.date;
        if (!actual && !opening && planned && shift.start && planned < shift.start) {
          const next = parseLocalDate(date);
          next.setDate(next.getDate() + 1);
          date = isoLocalDate(next);
        }
        const label = actual ? (done ? 'Готово' : 'Начато') : (planned ? 'По графику' : '');
        add(date, actual || planned, opening ? 'Открытие' : 'Закрытие',
          [shift.club, label, done ? '' : reportState(report).label].filter(Boolean).join(' · '),
          done ? '' : reportUrl(report, shift.club));
      }
    }
    if (shift.bookings_available) {
      for (const booking of shift.bookings?.bookings || []) {
        add(shift.date, booking.start, (booking.format || 'Бронь') + ' · ' + number(booking.participants) + ' гост.',
          shift.club + ' · до ' + clock(booking.end));
      }
    }
  }
  if (ownerDashboardData) {
    for (const club of ownerDashboardData.clubs) {
      if (club.state === 'completed') add(ownerDashboardData.date, club.opened_at,
        'Открытие · ' + club.club, club.opened_by || 'Готово');
    }
  }
  for (const task of shiftTasks()) {
    if (!ownerDashboardData && contexts.length &&
        !contexts.some(shift => shift.club === task.club && shift.date === task.date)) continue;
    const done = task.status === 'completed';
    const state = shiftTaskState(task);
    const label = done && task.completed_at ? 'Выполнено' :
      [state.className === 'pending' ? '' : state.label, 'Срок выполнения'].filter(Boolean).join(' · ');
    add(task.date, done && task.completed_at || task.due_at, task.title, task.club + ' · ' + label,
      task.can_execute || done ? '/shift/tasks?task=' + task.id : '');
  }
  events.sort((a,b) => (a.stamp + a.hour).localeCompare(b.stamp + b.hour));
  let previous;
  document.querySelector('#shiftFeed').innerHTML = events.map(event => {
    const heading = previous === event.stamp ? '' : '<h2>' + (event.stamp === today ? 'Сегодня' : escapeHtml(shortDate(event.stamp))) + '</h2>';
    previous = event.stamp;
    const row = `<time>${event.hour}</time><i></i><span>${escapeHtml(event.title)}<small>${escapeHtml(event.detail)}</small></span>`;
    return heading + (event.url ? `<a class="feed-row" href="${escapeHtml(event.url)}">${row}<b>›</b></a>` : `<div class="feed-row">${row}</div>`);
  }).join('') || '<div class="shift-empty">На сегодня событий нет</div>';
}

function selectShiftPage(page) {
  const shell = document.querySelector('.shift-shell');
  shell.dataset.page = page;
  document.querySelectorAll('.shift-nav button').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.page === page));
  });
  document.querySelector('#shiftOverview').hidden = page !== 'today';
  document.querySelector('#shiftFeed').hidden = page !== 'feed';
  document.querySelector('.shift-main-workspace').hidden = page !== 'tools' && page !== 'week';
  document.querySelector('.shift-tools-workspace').hidden = page !== 'tools';
  document.querySelector('#shiftHistory').hidden = page !== 'tools';
  schedulePanel.hidden = page !== 'week';
  if (page === 'week') schedulePanel.open = true;
  document.querySelector('.panel-title h1').textContent = {
    today: 'OMG Shift', feed: 'Лента', week: 'График', tools: 'Ещё',
  }[page];
  window.scrollTo(0,0);
}

document.querySelector('.shift-shell').addEventListener('click', event => {
  const button = event.target.closest('button[data-page]');
  if (button) selectShiftPage(button.dataset.page);
});

function renderToday(contexts, today) {
  document.querySelector('#panelDate').textContent = dateLabel(today);
  renderFeed(contexts, today);
  const section = document.querySelector('#shiftToday');
  document.querySelector('#shiftTodayDate').textContent = shortDate(today);
  if (!contexts.length) {
    activeTodayDate = null;
    section.hidden = true;
    shiftReportTest.hidden = !(shiftReportAvailable && canSelectReportClub);
    return;
  }
  activeTodayDate = today;
  document.querySelector('#shiftTodayList').innerHTML = contexts.map((context) => {
    const open = context.reports.open || { action: 'open', action_label: 'Открытие', state: 'not_started' };
    const close = context.reports.close || { action: 'close', action_label: 'Закрытие', state: 'not_started' };
    const opened = String(context.club_status || '').toLocaleLowerCase('ru') === 'открыт';
    const colleagues = (context.on_shift || []).join(', ') || 'Только вы';
    const clubState = context.club_status
      ? `<span class="club-state ${opened ? 'open' : 'closed'}"><i></i>${opened ? 'Открыт' : 'Закрыт'}</span>`
      : '';
    const availableActions = context.available_actions || ['open', 'close'];
    const reports = context.report_available
      ? `<div class="today-report-grid">${availableActions.includes('open') ? reportAction(open, context.club) : ''}${availableActions.includes('close') ? reportAction(close, context.club) : ''}</div>`
      : '';
    const bookings = context.bookings_available
      ? `<h2 class="panel-heading">Брони ${context.bookings?.count > 1 ? `<small>${number(context.bookings.participants)} гост.</small>` : ''}</h2><div class="panel-list">${bookingRows(context.bookings, context.date)}</div>`
      : '';
    return `
      <article class="today-shift-card">
        <div class="shift-hero">
        <div class="today-shift-head">
          <div><p>${escapeHtml(shiftTime(context).replace('–',' – '))}</p><h3>${context.date !== today ? 'Вчера · ' : ''}${escapeHtml(context.club)}</h3></div>
          ${clubState}
        </div>
        <div class="today-colleagues"><small>На смене</small><strong>${escapeHtml(colleagues)}</strong></div>
        ${reports}</div>${todayTasks(context.club, context.date)}${bookings}
      </article>`;
  }).join('');
  section.hidden = false;
  shiftReportTest.hidden = true;
  if (employeeDashboardData) renderEmployeeDashboard(employeeDashboardData);
}

function historyMeta(item) {
  const parts = [];
  if (item.late_minutes > 5) parts.push(`Опоздание ${item.late_minutes} мин`);
  if (item.early_close) parts.push('Раннее закрытие');
  if (item.photo_count) parts.push(`Фото ${item.photo_count}`);
  if (item.cleanliness_photo_count) parts.push(`Чистота ${item.cleanliness_photo_count}`);
  return parts.join(' · ');
}

function renderHistory(items) {
  document.querySelector('#shiftHistoryCount').textContent = items.length;
  document.querySelector('#shiftHistoryList').innerHTML = items.length
    ? items.map((item) => {
      const completed = item.state === 'completed';
      const answers = item.answers || [];
      const details = answers.length ? `
        <div class="history-answers">${answers.map((answer) => `
          <div><small>${escapeHtml(answer.question)}</small><strong>${escapeHtml(answer.answer)}</strong></div>
        `).join('')}</div>` : '';
      return `
        <details class="history-item">
          <summary>
            <span class="history-action ${item.action}">${item.action === 'open' ? '↑' : '↓'}</span>
            <span><strong>${escapeHtml(item.club)} · ${escapeHtml(item.action_label)}</strong><small>${shortDate(item.date)} · ${clock(item.started_at)}${item.source === 'bot' ? ' · через бота' : ''}</small></span>
            <b class="history-state ${completed ? 'done' : 'progress'}">${completed ? '✓' : '…'}</b>
          </summary>
          <div class="history-details">
            <p>${item.state === 'cancelled' ? 'Отчёт отменён' : completed ? 'Отчёт завершён' : 'Отчёт ещё не завершён'}${item.finished_at ? ` · ${clock(item.finished_at)}` : ''}</p>
            ${item.action === 'open' && item.arrival_at ? `<p>Приход: ${clock(item.arrival_at)}</p>` : ''}
            ${(item.task_reasons || []).map((task) => `<p><strong>${escapeHtml(task.title)}</strong>: ${escapeHtml(task.reason)}</p>`).join('')}
            ${historyMeta(item) ? `<p>${escapeHtml(historyMeta(item))}</p>` : ''}
            ${details}
          </div>
        </details>`;
    }).join('')
    : '<div class="shift-empty">История открытий и закрытий пока пуста</div>';
}

async function loadOverview() {
  const payload = await api('/api/shift/overview');
  renderToday(payload.today || [], payload.date);
  renderHistory(payload.history || []);
  loadConsumablesShortcut(payload.today?.[0]?.club).catch(() => {});
}

async function loadConsumablesShortcut(club = null) {
  const query = club ? `?club=${encodeURIComponent(club)}` : '';
  const payload = await api(`/api/shift/consumables${query}`);
  if (payload.selected_club) {
    consumablesLink.href = `/shift/consumables?club=${encodeURIComponent(payload.selected_club)}`;
  }
  const low = Number(payload.summary?.low || 0);
  const active = Number(payload.summary?.active || 0);
  consumablesLinkStatus.textContent = low ? `Мало: ${low} →` : `${active} позиций →`;
  consumablesLinkStatus.classList.toggle('warning', low > 0);
}

async function loadTaskShortcut() {
  const payload = await api('/api/shift/tasks?scope=active');
  const active = Number(payload.summary?.active || 0);
  const overdue = Number(payload.summary?.overdue || 0);
  shiftTasksStatus.textContent = overdue
    ? `Просрочено: ${overdue} →`
    : active
      ? `В работе: ${active} →`
      : 'Всё готово →';
  shiftTasksStatus.classList.toggle('warning', overdue > 0);
}

function renderShiftAlerts(alerts = {}) {
  const panel = document.querySelector('#shiftAlerts');
  const reviews = Number(alerts.reviews || 0);
  const rows = [];
  if (reviews) {
    rows.push(`<a class="shift-alert reviews" href="/problems?status=review">
      <span class="shift-alert-icon">?</span>
      <span><strong>${reviewAlertTitle(reviews)}</strong><small>Проверить в Taskboard</small></span>
    </a>`);
  }
  panel.innerHTML = rows.join('');
  panel.hidden = !rows.length;
}

function parseLocalDate(value) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function isoLocalDate(value) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function weekLabel(data) {
  return `${shortDate(data.week_start).slice(0, 5)} — ${shortDate(data.week_end)}`;
}

function scheduleShiftRow(shift) {
  const free = shift.is_free;
  return `
    <div class="schedule-shift ${free ? 'free' : ''} ${shift.is_mine ? 'mine' : ''}">
      <span><strong>${escapeHtml(shift.employee)}</strong>${shift.telegram ? `<small>${escapeHtml(shift.telegram)}</small>` : ''}</span>
      <b>${shift.start && shift.end ? `${escapeHtml(shift.start)}–${escapeHtml(shift.end)}` : `${number(shift.duration)} ч`}</b>
    </div>`;
}

function filteredLocations(day, predicate) {
  return (day.locations || []).map((location) => ({
    ...location,
    shifts: (location.shifts || []).filter(predicate),
  })).filter((location) => location.shifts.length);
}

function renderScheduleByDays(days, predicate) {
  const visible = days.map((day) => ({ ...day, locations: filteredLocations(day, predicate) }))
    .filter((day) => day.locations.length);
  if (!visible.length) return '<div class="shift-empty">На этой неделе подходящих смен нет</div>';
  return visible.map((day) => `
    <article class="schedule-day">
      <div class="schedule-day-head"><strong>${dateLabel(day.date)}</strong><span>${shortDate(day.date).slice(0, 5)}</span></div>
      ${day.locations.map((location) => `
        <div class="schedule-location"><h3>${escapeHtml(location.club)}</h3>${location.shifts.map(scheduleShiftRow).join('')}</div>
      `).join('')}
    </article>`).join('');
}

function renderScheduleByClubs(days) {
  const clubs = new Map();
  days.forEach((day) => (day.locations || []).forEach((location) => {
    if (!location.shifts?.length) return;
    if (!clubs.has(location.club)) clubs.set(location.club, []);
    clubs.get(location.club).push({ date: day.date, shifts: location.shifts || [] });
  }));
  if (!clubs.size) return '<div class="shift-empty">На этой неделе смен нет</div>';
  return [...clubs.entries()].map(([club, clubDays]) => `
    <article class="schedule-day schedule-club">
      <div class="schedule-day-head"><strong>${escapeHtml(club)}</strong><span>${clubDays.reduce((sum, day) => sum + day.shifts.length, 0)} смен</span></div>
      ${clubDays.map((day) => `<div class="schedule-location"><h3>${dateLabel(day.date)}</h3>${day.shifts.map(scheduleShiftRow).join('')}</div>`).join('')}
    </article>`).join('');
}

function renderSchedule() {
  const data = scheduleState.data;
  if (!data) return;
  document.querySelector('#scheduleWeekLabel').textContent = weekLabel(data);
  document.querySelector('#scheduleSource').textContent = data.source === 'omg_shift' ? 'LIVE' : 'КЭШ';
  const warning = document.querySelector('#scheduleWarning');
  warning.textContent = data.warning || '';
  warning.hidden = !data.warning;
  const days = data.days || [];
  const shiftsCount = days.reduce((total, day) => total + (day.locations || [])
    .reduce((dayTotal, location) => dayTotal + (location.shifts || []).length, 0), 0);
  document.querySelector('#scheduleSummaryCount').textContent = `Смен: ${shiftsCount}`;
  let content;
  if (scheduleState.view === 'clubs') content = renderScheduleByClubs(days);
  else if (scheduleState.view === 'free') content = renderScheduleByDays(days, (shift) => shift.is_free);
  else if (scheduleState.view === 'mine') content = renderScheduleByDays(days, (shift) => shift.is_mine);
  else content = renderScheduleByDays(days, () => true);
  document.querySelector('#scheduleContent').innerHTML = content;
}

async function loadSchedule(date = scheduleState.date) {
  document.querySelector('#scheduleContent').innerHTML = '<div class="shift-empty">Загружаю расписание…</div>';
  const query = date ? `?date=${encodeURIComponent(date)}` : '';
  const payload = await api(`/api/shift/schedule${query}`);
  scheduleState.data = payload;
  scheduleState.date = payload.week_start;
  renderSchedule();
}


function renderEmployeeDashboard(dashboard) {
  if (!dashboard) return;
  employeeDashboardData = dashboard;
  const shifts = (dashboard.upcoming_shifts || []).filter(
    (shift) => shift.date !== activeTodayDate,
  );
  const nearest = shifts[0];
  const shiftRow = shift => `<button class="panel-row" data-page="week">
    <span>${escapeHtml(shift.club)}<small>${dateLabel(shift.date)}</small></span>
    <b>${escapeHtml(shiftTime(shift))}${shift.start && shift.end ? ' · ' + number(shift.duration) + ' ч' : ''}</b>
    ${panelIcon('next')}</button>`;
  document.querySelector('#nearestShift').innerHTML = nearest
    ? shiftRow(nearest) : '<div class="panel-row">В расписании пока нет новых смен</div>';
  const following = shifts.slice(1, 3);
  document.querySelector('#followingShifts').hidden = !following.length;
  document.querySelector('#upcomingShiftList').innerHTML = following.map(shiftRow).join('');
  document.querySelector('#employeeShiftDashboard').hidden = false;
  reportProblemLink.hidden = false;
}

function ownerClubRow(club, lateOnly = false) {
  const opened = club.state === 'completed';
  const progress = club.state === 'in_progress' || club.state === 'sending';
  const late = Number(club.late_minutes || 0);
  if (lateOnly && !(opened && late > 5)) return '';
  const state = !club.scheduled
    ? { className: 'missing', icon: '!', label: 'Нет смены в расписании' }
    : opened
      ? { className: late > 5 ? 'late' : 'done', icon: '✓', label: late > 5 ? `Опоздание ${late} мин` : `Открыт ${clock(club.opened_at)}` }
      : progress
        ? { className: 'progress', icon: '●', label: 'Открытие выполняется' }
        : { className: 'waiting', icon: '○', label: 'Ещё не открыт' };
  const actor = opened && club.opened_by ? `<small>${escapeHtml(club.opened_by)}</small>` : '';
  return `<div class="owner-club-row ${state.className}"><i>${state.icon}</i><span><strong>${escapeHtml(club.club)}</strong>${actor}</span><b>${state.label}</b></div>`;
}

function ownerTaskGroup(group) {
  return `<div class="owner-task-group">
    <div class="owner-task-group-head"><span><strong>${escapeHtml(group.title)}</strong><small>${group.overdue ? `Просрочено: ${group.overdue}` : 'Выполнение по клубам'}</small></span><b>${group.completed}/${group.total}</b></div>
    <div class="owner-task-clubs">${group.clubs.map((task) => {
    const taskState = shiftTaskState(task);
    const body = `<i>${taskState.icon}</i><span><strong>${escapeHtml(task.club)}</strong><small>${taskState.label}${task.completed_by_name ? ` · ${escapeHtml(task.completed_by_name)}` : ''}</small></span>${task.status === 'completed' && task.media_count ? '<b>Отчёт →</b>' : ''}`;
    return task.status === 'completed'
      ? `<a class="owner-task-row ${taskState.className}" href="/shift/tasks?task=${task.id}">${body}</a>`
      : `<div class="owner-task-row ${taskState.className}">${body}</div>`;
  }).join('')}</div>
  </div>`;
}

function renderOwnerOperationDetail(kind) {
  const panel = document.querySelector('#ownerOperationDetail');
  document.querySelectorAll('[data-owner-operation]').forEach((button) => {
    button.classList.toggle('active', button.dataset.ownerOperation === kind);
  });
  if (!ownerDashboardData) return;
  if (kind === 'opened') {
    panel.innerHTML = `<div class="owner-detail-head"><strong>Клубы</strong></div>${ownerDashboardData.clubs.map((club) => ownerClubRow(club)).join('')}`;
  } else if (kind === 'late') {
    const rows = ownerDashboardData.clubs.map((club) => ownerClubRow(club, true)).join('');
    panel.innerHTML = `<div class="owner-detail-head"><strong>Опоздания сегодня</strong><span>${ownerDashboardData.late}</span></div>${rows || '<div class="owner-detail-empty">Опозданий нет ✓</div>'}`;
  } else if (kind === 'tasks') {
    const tasks = ownerDashboardData.tasks || { groups: [] };
    panel.innerHTML = `<div class="owner-detail-head"><strong>Задачи по клубам</strong><a href="/shift/tasks">Все задачи →</a></div>${tasks.groups.length ? tasks.groups.map(ownerTaskGroup).join('') : '<div class="owner-detail-empty">На сегодня задач нет ✓</div>'}`;
  } else {
    panel.innerHTML = `<div class="owner-detail-head"><strong>Решения Taskboard</strong><span>${ownerDashboardData.reviews}</span></div><p class="owner-detail-copy">${ownerDashboardData.reviews ? 'Заявки сотрудников ожидают проверки менеджментом.' : 'Новых решений на проверке нет.'}</p><a class="owner-detail-link" href="/problems?status=review">Открыть Taskboard →</a>`;
  }
  panel.dataset.kind = kind;
  panel.hidden = false;
}

function renderOwnerDashboard(dashboard) {
  const section = document.querySelector('#ownerOperations');
  ownerDashboardData = dashboard;
  if (!dashboard) {
    section.hidden = true;
    return;
  }
  document.querySelector('#ownerOperationsDate').textContent = shortDate(dashboard.date);
  document.querySelector('#ownerOpenedCount').textContent = `${dashboard.opened} из ${dashboard.total_clubs}`;
  const waiting = dashboard.clubs.filter(club => club.scheduled && club.state !== 'completed');
  document.querySelector('#waitingClubs').textContent = waiting.length
    ? 'Ждём открытия · ' + waiting.map(club => club.club).join(', ') : '';
  const teamTasks = document.querySelector('#teamTasks');
  const groups = dashboard.tasks.groups || [];
  teamTasks.hidden = !groups.length;
  teamTasks.innerHTML = `<h2 class="panel-heading">Задачи клубов<a href="/shift/tasks">Все →</a></h2>
    <div class="panel-list">${groups.map(group => `<details>
      <summary class="panel-row">${panelIcon(group.total === group.completed ? 'check' : 'clock')}
        <span>${escapeHtml(group.title)}</span><b>${group.completed} / ${group.total}</b>${panelIcon('next')}
      </summary>${ownerTaskGroup(group)}</details>`).join('')}</div>`;
  document.querySelector('#ownerLateCount').textContent = dashboard.late;
  document.querySelector('#ownerTasksCount').textContent = `${dashboard.tasks.completed} / ${dashboard.tasks.total}`;
  document.querySelector('#ownerReviewsCount').textContent = dashboard.reviews;
  section.hidden = false;
  renderOwnerOperationDetail('opened');
}

async function loadShift() {
  const payload = await api('/api/shift');
  if (payload.manual_club_mode && !payload.can_manage) {
    document.querySelector('#shiftReportDescription').textContent = 'OMG Shift временно недоступен. Для открытия или закрытия выберите клуб вручную.';
  }
  if (payload.preview_mode) {
    document.querySelector('#shiftReportDescription').textContent = 'Тестовый прогон работает полностью, но результат придёт только владельцу в ЛС и не изменит рабочие данные.';
  }
  document.querySelector('#shiftUserName').textContent = payload.user_name;
  if (!payload.employee_dashboard && payload.owner_dashboard) {
    document.querySelector('.shift-nav [data-page="today"] span').textContent = 'Клубы';
  }
  document.querySelector('#shiftRole').textContent = payload.role_name;
  taskDashboardData = payload.task_dashboard || null;
  shiftReportAvailable = Boolean(payload.shift_report_available);
  canSelectReportClub = Boolean(payload.can_select_report_club);
  shiftReportTest.hidden = true;
  externalLink.hidden = !payload.external_url;
  if (payload.external_url) externalLink.href = payload.external_url;
  configLink.hidden = !payload.can_manage;
  if (!payload.employee_dashboard) {
    scheduleState.view = 'days';
    document.querySelectorAll('#scheduleTabs button').forEach((button) => {
      button.classList.toggle('active', button.dataset.view === 'days');
    });
  }
  renderEmployeeDashboard(payload.employee_dashboard);
  renderOwnerDashboard(payload.owner_dashboard);
  renderShiftAlerts(payload.can_manage ? {} : payload.alerts);
  shiftActions.classList.toggle('manager', payload.can_manage);
  shiftActions.classList.toggle('employee', !payload.can_manage);
  shiftActions.hidden = false;
  loadTaskShortcut().catch(() => {
    shiftTasksStatus.textContent = 'Открыть →';
  });
}

document.querySelector('#scheduleTabs').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-view]');
  if (!button) return;
  scheduleState.view = button.dataset.view;
  document.querySelectorAll('#scheduleTabs button').forEach((item) => {
    item.classList.toggle('active', item === button);
  });
  renderSchedule();
});

document.querySelector('#previousWeek').addEventListener('click', () => {
  const target = parseLocalDate(scheduleState.data?.week_start || isoLocalDate(new Date()));
  target.setDate(target.getDate() - 7);
  loadSchedule(isoLocalDate(target)).catch(showSectionError);
});

document.querySelector('#nextWeek').addEventListener('click', () => {
  const target = parseLocalDate(scheduleState.data?.week_start || isoLocalDate(new Date()));
  target.setDate(target.getDate() + 7);
  loadSchedule(isoLocalDate(target)).catch(showSectionError);
});

document.querySelector('#currentWeek').addEventListener('click', () => {
  loadSchedule(isoLocalDate(new Date())).catch(showSectionError);
});

document.querySelector('#ownerOperations').addEventListener('click', (event) => {
  const button = event.target.closest('[data-owner-operation]');
  if (!button) return;
  const panel = document.querySelector('#ownerOperationDetail');
  const kind = button.dataset.ownerOperation;
  if (!panel.hidden && panel.dataset.kind === kind) {
    panel.hidden = true;
    button.classList.remove('active');
    return;
  }
  renderOwnerOperationDetail(kind);
});

function showSectionError(error) {
  document.querySelector('#scheduleContent').innerHTML = `<div class="error-card">${escapeHtml(error.message)}</div>`;
}

try {
  schedulePanel.open = window.localStorage.getItem('omgShiftScheduleOpen') === '1';
} catch (_error) {
  schedulePanel.open = false;
}
schedulePanel.addEventListener('toggle', () => {
  try {
    window.localStorage.setItem('omgShiftScheduleOpen', schedulePanel.open ? '1' : '0');
  } catch (_error) {
    // Private WebViews can block local storage; the accordion still works.
  }
});

externalLink.addEventListener('click', (event) => {
  const url = externalLink.href;
  if (!url || url.endsWith('#')) return;
  if (tg?.openLink) {
    event.preventDefault();
    try {
      tg.openLink(url);
    } catch (_error) {
      window.open(url, '_blank', 'noopener');
    }
  }
});

async function initializeShift() {
  try {
    await loadShift();
  } catch (error) {
    document.querySelector('#shiftRole').textContent = 'OMG VR';
    errorCard.textContent = error.message;
    errorCard.hidden = false;
  }
  loadOverview().catch((error) => {
    document.querySelector('#shiftFeed').textContent = error.message;
    document.querySelector('#shiftHistoryList').innerHTML = `<div class="error-card">${escapeHtml(error.message)}</div>`;
  });
  loadSchedule().catch(showSectionError);
}

initializeShift();

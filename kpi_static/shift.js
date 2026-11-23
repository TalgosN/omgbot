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

function reportAction(report, club) {
  const state = reportState(report);
  const body = `<span><small>${escapeHtml(report.action_label)}</small><strong>${state.icon} ${state.label}</strong></span>`;
  if (report.state === 'completed') {
    return `<div class="today-report ${report.action} ${state.className}">${body}</div>`;
  }
  const href = `/shift-report?action=${encodeURIComponent(report.action)}&club=${encodeURIComponent(club)}`;
  return `<a class="today-report ${report.action} ${state.className}" href="${href}">${body}</a>`;
}

function bookingRows(group) {
  const bookings = group?.bookings || [];
  if (!bookings.length) return '<div class="today-booking-empty">Броней сегодня нет</div>';
  return bookings.slice(0, 4).map((booking) => `
    <div class="today-booking">
      <strong>${clock(booking.start)}–${clock(booking.end)}</strong>
      <span>${escapeHtml(booking.format || 'Бронь')}</span>
      <b>${number(booking.participants)} гост.</b>
    </div>
  `).join('');
}

function shiftTaskState(task) {
  if (task.status === 'completed') return { label: 'Готово', className: 'completed', icon: '✓' };
  if (task.status === 'skipped') return { label: 'Пропущено', className: 'skipped', icon: '—' };
  if (task.overdue) return { label: 'Просрочено', className: 'overdue', icon: '!' };
  if (task.status === 'in_progress') return { label: 'В работе', className: 'progress', icon: '●' };
  return { label: `до ${clock(task.due_at)}`, className: 'pending', icon: '○' };
}

function todayTasks(club, date) {
  const tasks = (taskDashboardData?.groups || []).flatMap((group) => (
    group.clubs.filter((item) => item.club === club && item.date === date).map((item) => ({
      ...item, title: group.title,
    }))
  ));
  if (!tasks.length) return '';
  const completed = tasks.filter((task) => task.status === 'completed').length;
  return `<div class="today-tasks">
    <div class="today-tasks-head"><span>Задачи смены</span><b>${completed} / ${tasks.length}</b></div>
    <div class="today-task-list">${tasks.map((task) => {
    const taskState = shiftTaskState(task);
    const body = `<i>${taskState.icon}</i><span><strong>${escapeHtml(task.title)}</strong><small>${taskState.label}</small></span><b>›</b>`;
    return task.can_execute || task.status === 'completed'
      ? `<a class="today-task ${taskState.className}" href="/shift/tasks?task=${task.id}">${body}</a>`
      : `<div class="today-task ${taskState.className} readonly">${body}</div>`;
  }).join('')}</div>
  </div>`;
}

function renderToday(contexts, today) {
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
      ? `<div class="today-bookings-head"><span>Брони</span><b>${number(context.bookings?.count)} · ${number(context.bookings?.participants)} гост.</b></div><div class="today-bookings">${bookingRows(context.bookings)}</div>`
      : '';
    return `
      <article class="today-shift-card">
        <div class="today-shift-head">
          <div><p>${context.date !== today ? `Вчера · ${shiftTime(context)}` : shiftTime(context)}</p><h3>${escapeHtml(context.club)}</h3></div>
          ${clubState}
        </div>
        <div class="today-colleagues"><small>На смене</small><strong>${escapeHtml(colleagues)}</strong></div>
        ${reports}${todayTasks(context.club, context.date)}${bookings}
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
  const shiftTime = (shift) => shift.start && shift.end
    ? `${shift.start}–${shift.end} · `
    : '';
  document.querySelector('#nearestShift').innerHTML = nearest ? `
    <p class="eyebrow">${relativeDateLabel(nearest.date, dashboard.today)}</p>
    <div class="nearest-shift-line">
      <h2>${escapeHtml(nearest.club)}</h2>
      <div class="nearest-shift-meta">
        <strong>${dateLabel(nearest.date)}</strong>
        <span>${shiftTime(nearest)}${number(nearest.duration)} ч</span>
      </div>
    </div>
  ` : `
    <p class="eyebrow">Ближайшая смена</p>
    <div class="nearest-shift-line empty">
      <h2>Смен пока нет</h2>
      <div class="nearest-shift-meta"><span>В опубликованном расписании новых смен не найдено</span></div>
    </div>
  `;
  const followingShifts = shifts.slice(1, 3);
  document.querySelector('.shift-dashboard-detail').hidden = !followingShifts.length;
  document.querySelector('#upcomingShiftList').innerHTML = followingShifts.length
    ? followingShifts.map((shift) => `
      <article class="upcoming-shift">
        <div><strong>${escapeHtml(shift.club)}</strong><span>${dateLabel(shift.date)}</span></div>
        <small>${shiftTime(shift)}${number(shift.duration)} ч</small>
      </article>
    `).join('')
    : '';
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
    panel.innerHTML = `<div class="owner-detail-head"><strong>Открытие клубов</strong><span>${ownerDashboardData.opened} из ${ownerDashboardData.total_clubs}</span></div>${ownerDashboardData.clubs.map((club) => ownerClubRow(club)).join('')}`;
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
  document.querySelector('#ownerOpenedCount').textContent = `${dashboard.opened} / ${dashboard.total_clubs}`;
  document.querySelector('#ownerLateCount').textContent = dashboard.late;
  document.querySelector('#ownerTasksCount').textContent = `${dashboard.tasks.completed} / ${dashboard.tasks.total}`;
  document.querySelector('#ownerReviewsCount').textContent = dashboard.reviews;
  section.hidden = false;
}

async function loadShift() {
  const payload = await api('/api/shift');
  if (payload.manual_club_mode && !payload.can_manage) {
    document.querySelector('#shiftReportDescription').textContent = 'OMG Shift временно недоступен. Для открытия или закрытия выберите клуб вручную.';
  }
  if (payload.preview_mode) {
    document.querySelector('#shiftReportDescription').textContent = 'Тестовый прогон работает полностью, но результат придёт только владельцу в ЛС и не изменит рабочие данные.';
  }
  document.querySelector('#shiftUserName').textContent = `Команда OMG VR · ${payload.user_name}`;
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
    document.querySelector('#shiftHistoryList').innerHTML = `<div class="error-card">${escapeHtml(error.message)}</div>`;
  });
  loadSchedule().catch(showSectionError);
}

initializeShift();

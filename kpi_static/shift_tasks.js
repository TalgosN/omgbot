const tg = window.Telegram?.WebApp;
const dialog = document.querySelector('#taskDialog');
const state = { scope: 'active', club: '', tasks: [], attachments: [], reportUrls: [], reportRequest: 0, current: null, submitting: false, manualClubMode: false, requestedTaskId: 0 };
let restoringTask = false;
let draftSaveVersion = 0;
let taskListReady = false;
const expandedGroups = new Set();

function saveTaskDraft() {
  if (!state.current || restoringTask) return Promise.resolve();
  const version = ++draftSaveVersion;
  const label = document.querySelector('#taskDraftStatus');
  label.textContent = 'Сохраняем черновик…';
  label.classList.remove('error');
  const value = {
    files: state.attachments.map((item) => item.file),
    reason: document.querySelector('#skipReason').value,
    updatedAt: Date.now(),
  };
  return OmgApp.drafts.put(`task:${state.current.id}`, value).then(() => {
    if (version === draftSaveVersion) label.textContent = 'Черновик сохранён на этом устройстве';
  }).catch(() => {
    if (version !== draftSaveVersion) return;
    label.textContent = 'Не удалось сохранить на устройстве. Не закрывайте приложение до отправки.';
    label.classList.add('error');
  });
}

async function removeTaskDraft() {
  await OmgApp.drafts.remove(`task:${state.current.id}`);
  draftSaveVersion += 1;
  document.querySelector('#skipReason').value = '';
  document.querySelector('#taskDraftStatus').textContent = '';
}

function taskBack() {
  if (state.submitting || restoringTask) return;
  if (dialog.open) dialog.close();
  else window.location.assign('/shift');
}

tg?.ready();
tg?.expand();
tg?.setHeaderColor('#0d0913');
tg?.setBackgroundColor('#0d0913');
tg?.BackButton?.show();
tg?.BackButton?.onClick(taskBack);

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  }[char]));
}

function shortDate(value) {
  if (!value) return '—';
  const [year, month, day] = String(value).slice(0, 10).split('-');
  return `${day}.${month}.${year}`;
}

function clock(value) {
  return String(value || '').slice(11, 16) || '—';
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}), 'X-Telegram-Init-Data': tg?.initData || '' };
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await OmgApp.request(path, { ...options, headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'Не удалось выполнить действие');
  return payload;
}

async function authenticatedBlob(path) {
  const response = await fetch(taskApiPath(path), {
    headers: { 'X-Telegram-Init-Data': tg?.initData || '' },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || 'Не удалось загрузить вложение');
  }
  return response.blob();
}

function taskApiPath(path) {
  if (!state.manualClubMode || !state.club) return path;
  const url = new URL(path, window.location.origin);
  url.searchParams.set('club', state.club);
  return `${url.pathname}${url.search}`;
}

function status(task) {
  if (task.status === 'completed') return { label: 'Выполнена', className: 'completed' };
  if (task.status === 'skipped') return { label: 'Пропущена', className: 'skipped' };
  if (task.overdue) return { label: 'Просрочена', className: 'overdue' };
  if (task.status === 'in_progress') return { label: 'В работе', className: 'progress' };
  return { label: 'Новая', className: 'pending' };
}

function renderSummary(summary) {
  document.querySelector('#activeCount').textContent = summary.active || 0;
  document.querySelector('#overdueCount').textContent = summary.overdue || 0;
  document.querySelector('#completedCount').textContent = summary.completed || 0;
  document.querySelector('#skippedCount').textContent = summary.skipped || 0;
}

function renderClubFilters(clubs, canManage, manualClubMode = false) {
  const panel = document.querySelector('#clubFilters');
  panel.hidden = manualClubMode ? !clubs.length : (!canManage || clubs.length < 2);
  if (panel.hidden) return;
  const options = manualClubMode ? clubs : ['Все', ...clubs];
  panel.innerHTML = options.map((club) => `
    <button type="button" class="${(!state.club && club === 'Все') || state.club === club ? 'active' : ''}" data-club="${club === 'Все' ? '' : escapeHtml(club)}">${escapeHtml(club)}</button>
  `).join('');
}

function renderTasks() {
  const visible = state.club
    ? state.tasks.filter((task) => task.club === state.club)
    : state.tasks;
  const showDates = state.scope === 'history' || new Set(visible.map((task) => task.date)).size > 1;
  const groups = new Map();
  visible.forEach((task) => {
    const key = `${task.date}:${task.template_id}`;
    if (!groups.has(key)) groups.set(key, { key, tasks: [], title: task.title, date: task.date });
    groups.get(key).tasks.push(task);
  });
  document.querySelector('#taskList').innerHTML = visible.length
    ? [...groups.values()].map((group) => {
      const completed = group.tasks.filter((task) => task.status === 'completed');
      const skipped = group.tasks.filter((task) => task.status === 'skipped');
      const overdue = group.tasks.filter((task) => task.overdue);
      const performers = [...new Set(completed.map((task) => task.completed_by_name || task.completed_by_login).filter(Boolean))];
      const groupClass = completed.length === group.tasks.length
        ? 'completed'
        : overdue.length
          ? 'overdue'
          : skipped.length === group.tasks.length
            ? 'skipped'
            : 'progress';
      const groupLabel = completed.length === group.tasks.length
        ? 'Выполнено во всех клубах'
        : `Выполнено ${completed.length} из ${group.tasks.length}`;
      const performerLine = performers.length
        ? `Выполнили: ${performers.join(', ')}`
        : 'Пока никто не завершил';
      const rows = group.tasks.map((task) => {
        const itemStatus = status(task);
        const actor = task.completed_by_name || task.skipped_by_name || task.started_by_login;
        return `<button class="task-club-row ${itemStatus.className}" type="button" data-task="${task.id}">
          <span><strong>${escapeHtml(task.club)}</strong><small>${itemStatus.label}${actor ? ` · ${escapeHtml(actor)}` : ''}</small></span>
          <b>${task.status === 'completed' ? '✓' : task.status === 'skipped' ? '—' : clock(task.due_at)}</b>
        </button>`;
      }).join('');
      const directTask = group.tasks.length === 1 ? group.tasks[0] : null;
      return `<article class="task-group ${groupClass}${expandedGroups.has(group.key) ? ' expanded' : ''}">
        <button class="task-group-toggle" type="button" data-group="${escapeHtml(group.key)}" data-direct-task="${directTask?.id || ''}" aria-expanded="${expandedGroups.has(group.key)}">
          <span class="task-group-icon">${completed.length === group.tasks.length ? '✓' : overdue.length ? '!' : '→'}</span>
          <span class="task-group-copy">
            <small>${showDates ? shortDate(group.date) : `Задача для ${group.tasks.length} клубов`}</small>
            <strong>${escapeHtml(group.title)}</strong>
            ${performers.length ? `<em>${escapeHtml(performerLine)}</em>` : ''}
          </span>
          <span class="task-group-progress"><b>${directTask ? status(directTask).label : groupLabel}</b><i>${directTask ? '→' : '⌄'}</i></span>
        </button>
        <div class="task-group-details" ${expandedGroups.has(group.key) ? '' : 'hidden'}>${rows}</div>
      </article>`;
    }).join('')
    : `<div class="task-empty">${state.scope === 'active' ? 'На сегодня активных задач нет. Всё готово ✓' : 'За последние 30 дней задач не найдено.'}</div>`;
}

async function loadTasks(scope = state.scope) {
  state.scope = scope;
  const notice = document.querySelector('#taskNotice');
  notice.hidden = true;
  document.querySelector('#taskList').innerHTML = '<div class="task-empty">Загружаю задачи…</div>';
  try {
    const payload = await api(taskApiPath(`/api/shift/tasks?scope=${scope}`));
    state.manualClubMode = Boolean(payload.manual_club_mode);
    if (
      payload.requires_club_selection
      && state.club
      && (payload.clubs || []).includes(state.club)
    ) return loadTasks(scope);
    state.tasks = payload.tasks || [];
    document.querySelector('#taskRole').textContent = payload.can_manage ? 'Контроль выполнения' : (state.manualClubMode ? 'Аварийный режим' : 'Моя смена');
    document.querySelector('#manualClubNote').hidden = !state.manualClubMode;
    document.querySelector('#manualClubNote strong').textContent = state.club
      ? `Выбран клуб: ${state.club}`
      : 'Выберите клуб, в котором вы сейчас работаете';
    renderSummary(payload.summary || {});
    renderClubFilters(payload.clubs || [], payload.can_manage, state.manualClubMode);
    renderTasks();
    return payload;
  } catch (error) {
    notice.textContent = error.message;
    notice.hidden = false;
    document.querySelector('#taskList').innerHTML = '';
    return null;
  }
}

function clearAttachments() {
  state.attachments.forEach((item) => URL.revokeObjectURL(item.url));
  state.attachments = [];
  renderAttachments();
}

function clearReportMedia() {
  state.reportRequest += 1;
  state.reportUrls.forEach((url) => URL.revokeObjectURL(url));
  state.reportUrls = [];
  document.querySelector('#taskReportMedia').innerHTML = '';
  document.querySelector('#taskReportGallery').hidden = true;
}

async function loadTaskReport(task) {
  const requestId = ++state.reportRequest;
  const gallery = document.querySelector('#taskReportGallery');
  const mediaPanel = document.querySelector('#taskReportMedia');
  const telegramLink = document.querySelector('#taskReportTelegram');
  gallery.hidden = false;
  mediaPanel.innerHTML = '<div class="task-report-loading">Загружаю фотографии…</div>';
  telegramLink.hidden = true;
  const report = await api(taskApiPath(`/api/shift/tasks/${task.id}/report`));
  if (requestId !== state.reportRequest || state.current?.id !== task.id) return;
  document.querySelector('#taskReportMediaCount').textContent = report.media.length
    ? `${report.media.length} влож.`
    : '';
  if (report.report_url) {
    telegramLink.href = report.report_url;
    telegramLink.hidden = false;
  }
  if (!report.media.length) {
    mediaPanel.innerHTML = '<div class="task-report-loading">Вложений в приложении нет</div>';
    return;
  }
  const loaded = await Promise.all(report.media.map(async (media) => ({
    media,
    url: URL.createObjectURL(await authenticatedBlob(media.url)),
  })));
  if (requestId !== state.reportRequest || state.current?.id !== task.id) {
    loaded.forEach((item) => URL.revokeObjectURL(item.url));
    return;
  }
  state.reportUrls = loaded.map((item) => item.url);
  mediaPanel.innerHTML = loaded.map(({ media, url }, index) => {
    const label = report.requirements?.[index] || `Вложение ${index + 1}`;
    const preview = media.media_type === 'video'
      ? `<video src="${url}" controls playsinline preload="metadata" aria-label="Видео ${index + 1}"></video>`
      : `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="Фото ${index + 1}"></a>`;
    return `<figure>${preview}<figcaption>${escapeHtml(label)}</figcaption></figure>`;
  }).join('');
}

function renderAttachments() {
  const task = state.current;
  if (!task) return;
  const required = Number(task.required_attachments || 1);
  document.querySelector('#attachmentCounter').textContent = `${state.attachments.length} из ${required}`;
  document.querySelector('#attachmentList').innerHTML = state.attachments.map((item, index) => {
    const requirement = task.requirements?.[index] || `Вложение ${index + 1}`;
    const preview = item.file.type.startsWith('video/')
      ? `<video src="${item.url}" muted playsinline></video>`
      : `<img src="${item.url}" alt="">`;
    return `<div class="attachment-row">
      <div class="attachment-preview">${preview}</div>
      <span><strong>${escapeHtml(requirement)}</strong><small>${escapeHtml(item.file.name)} · ${(item.file.size / 1048576).toFixed(1)} МБ</small></span>
      <button type="button" data-remove="${index}" aria-label="Удалить">×</button>
    </div>`;
  }).join('');
  document.querySelector('#completeTask').disabled = state.attachments.length < required;
}

async function compressTaskPhoto(file) {
  if (!file.type.startsWith('image/') || file.size < 400 * 1024) return file;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('Не удалось прочитать фото'));
      image.src = url;
    });
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  } finally { URL.revokeObjectURL(url); }
}

async function addFiles(files) {
  if (state.submitting || restoringTask) return;
  files = Array.from(files);
  restoringTask = true;
  OmgApp.busy(dialog, true);
  document.querySelector('#taskDraftStatus').textContent = 'Подготавливаем фотографии…';
  const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm']);
  const errorBox = document.querySelector('#dialogError');
  errorBox.hidden = true;
  try {
    for (let file of files) {
      if (state.attachments.length >= 10) break;
      const maximum = file.type.startsWith('video/') ? 20 : 6;
      if (!allowed.has(file.type) || file.size > maximum * 1048576) {
        errorBox.textContent = `${file.name}: неподдерживаемый формат или размер больше ${maximum} МБ.`;
        errorBox.hidden = false;
        continue;
      }
      try { file = await compressTaskPhoto(file); }
      catch (_) { /* Keep the original when this WebView cannot decode it. */ }
      if (state.attachments.reduce((total, item) => total + item.file.size, file.size) > 45 * 1048576) {
        errorBox.textContent = 'Общий размер вложений должен быть меньше 45 МБ.';
        errorBox.hidden = false;
        continue;
      }
      state.attachments.push({ file, url: URL.createObjectURL(file) });
    }
    renderAttachments();
  } finally {
    restoringTask = false;
    OmgApp.busy(dialog, false);
  }
  await saveTaskDraft();
}

async function openTask(task) {
  if (state.submitting || restoringTask) return;
  const changed = state.current?.id !== task.id;
  if (changed) {
    clearAttachments();
    document.querySelector('#skipReason').value = '';
    document.querySelector('#taskDraftStatus').textContent = '';
  }
  clearReportMedia();
  state.current = task;
  const itemStatus = status(task);
  document.querySelector('#dialogStatus').textContent = itemStatus.label;
  document.querySelector('#dialogStatus').className = `status-pill ${itemStatus.className}`;
  document.querySelector('#dialogClub').textContent = task.club;
  document.querySelector('#dialogTitle').textContent = task.title;
  document.querySelector('#dialogMeta').textContent = `${shortDate(task.date)} · ${clock(task.available_at)}–${clock(task.due_at)}`;
  document.querySelector('#dialogInstructions').textContent = task.instructions || 'Выполните задачу и приложите отчёт.';
  document.querySelector('#dialogRequirements').innerHTML = (task.requirements?.length
    ? task.requirements
    : ['Фото или видео результата']).map((item) => `<li>${escapeHtml(item)}</li>`).join('');
  const finished = document.querySelector('#finishedInfo');
  const startButton = document.querySelector('#startTask');
  const editor = document.querySelector('#reportEditor');
  document.querySelector('#skipForm').hidden = true;
  document.querySelector('#dialogError').hidden = true;
  if (task.status === 'completed') {
    finished.textContent = `Выполнил: ${task.completed_by_name || task.completed_by_login || 'сотрудник'} · ${shortDate(task.completed_at)} ${clock(task.completed_at)}`;
    finished.hidden = false;
    startButton.hidden = true;
    editor.hidden = true;
    loadTaskReport(task).catch((error) => {
      document.querySelector('#taskReportMedia').innerHTML = `<div class="task-report-loading error">${escapeHtml(error.message)}</div>`;
    });
  } else if (task.status === 'skipped') {
    finished.textContent = `Пропустил: ${task.skipped_by_name || task.skipped_by_login || 'сотрудник'}. Причина: ${task.skip_reason || 'не указана'}`;
    finished.hidden = false;
    startButton.hidden = true;
    editor.hidden = true;
  } else if (!task.can_execute) {
    finished.textContent = task.overdue
      ? 'Задача просрочена. Выполнение доступно сотруднику клуба.'
      : 'Выполнение доступно сотруднику клуба. Здесь открыт режим контроля.';
    finished.hidden = false;
    startButton.hidden = true;
    editor.hidden = true;
  } else {
    finished.hidden = true;
    startButton.hidden = task.status === 'in_progress';
    editor.hidden = task.status !== 'in_progress';
    renderAttachments();
  }
  dialog.showModal();
  if (changed && task.can_execute) {
    restoringTask = true;
    OmgApp.busy(dialog, true);
    try {
      const saved = await OmgApp.drafts.get(`task:${task.id}`);
      if (saved) {
        state.attachments = (saved.files || []).map((file) => ({ file, url: URL.createObjectURL(file) }));
        document.querySelector('#skipReason').value = saved.reason || '';
        document.querySelector('#taskDraftStatus').textContent = 'Черновик восстановлен · фото и причина сохранены';
        renderAttachments();
      }
    } catch (_) {
      document.querySelector('#taskDraftStatus').textContent = 'Хранилище недоступно. Не закрывайте приложение до отправки.';
    } finally {
      restoringTask = false;
      OmgApp.busy(dialog, false);
    }
  }
}

async function startCurrentTask() {
  if (state.submitting || restoringTask) return;
  state.submitting = true;
  OmgApp.busy(dialog, true);
  const button = document.querySelector('#startTask');
  button.disabled = true;
  try {
    state.current = await api(taskApiPath(`/api/shift/tasks/${state.current.id}/start`), { method: 'POST' });
    button.hidden = true;
    document.querySelector('#reportEditor').hidden = false;
    renderAttachments();
  } catch (error) {
    document.querySelector('#dialogError').textContent = error.message;
    document.querySelector('#dialogError').hidden = false;
  } finally {
    state.submitting = false;
    OmgApp.busy(dialog, false);
    button.disabled = false;
  }
}

function uploadTask(form, button) {
  const taskId = state.current.id;
  return OmgApp.upload(taskApiPath(`/api/shift/tasks/${taskId}/complete`), form, (text) => {
    button.textContent = text;
  }).then((payload) => {
    if (payload.status !== 'completed' || payload.id !== taskId) throw new Error('Сервер не подтвердил завершение задачи');
    return payload;
  });
}

async function completeCurrentTask() {
  if (state.submitting || restoringTask) return;
  state.submitting = true;
  OmgApp.busy(dialog, true);
  const button = document.querySelector('#completeTask');
  const form = new FormData();
  state.attachments.forEach((item) => form.append('media', item.file, item.file.name));
  button.disabled = true;
  const original = button.textContent;
  try {
    await saveTaskDraft();
    await uploadTask(form, button);
    await removeTaskDraft().catch(() => {});
    clearAttachments();
    dialog.close();
    await loadTasks(state.scope);
    try { tg?.HapticFeedback?.notificationOccurred('success'); }
    catch (_error) { /* Delivery does not depend on haptic feedback. */ }
  } catch (error) {
    try {
      const current = await OmgApp.confirmResult(
        () => api(taskApiPath(`/api/shift/tasks/${state.current.id}/report`)),
        (result) => result.status === 'completed' || result.status === 'skipped',
        (text) => { button.textContent = text; },
      );
      if (current) {
        await removeTaskDraft().catch(() => {});
        clearAttachments();
        state.submitting = false;
        OmgApp.busy(dialog, false);
        await loadTasks();
        await openTask(current);
        return;
      }
    } catch (_) { /* Keep the draft until the server confirms the outcome. */ }
    document.querySelector('#dialogError').textContent = error.message;
    document.querySelector('#dialogError').hidden = false;
  } finally {
    state.submitting = false;
    OmgApp.busy(dialog, false);
    button.textContent = original;
    button.disabled = false;
  }
}

async function skipCurrentTask() {
  if (state.submitting || restoringTask) return;
  state.submitting = true;
  OmgApp.busy(dialog, true);
  const reason = document.querySelector('#skipReason').value.trim();
  const button = document.querySelector('#skipTask');
  button.disabled = true;
  try {
    await saveTaskDraft();
    await api(taskApiPath(`/api/shift/tasks/${state.current.id}/skip`), {
      method: 'POST', body: JSON.stringify({ reason }),
    });
    await removeTaskDraft().catch(() => {});
    clearAttachments();
    dialog.close();
    await loadTasks(state.scope);
  } catch (error) {
    try {
      const current = await api(taskApiPath(`/api/shift/tasks/${state.current.id}/report`));
      if (current.status === 'completed' || current.status === 'skipped') {
        await removeTaskDraft().catch(() => {});
        clearAttachments();
        state.submitting = false;
        OmgApp.busy(dialog, false);
        await loadTasks();
        await openTask(current);
        return;
      }
    } catch (_) { /* Keep the draft until the server confirms the outcome. */ }
    document.querySelector('#dialogError').textContent = error.message;
    document.querySelector('#dialogError').hidden = false;
  } finally {
    state.submitting = false;
    OmgApp.busy(dialog, false);
    button.disabled = false;
  }
}

document.querySelector('.task-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-scope]');
  if (!button) return;
  document.querySelectorAll('.task-tabs button').forEach((item) => item.classList.toggle('active', item === button));
  if (!state.manualClubMode) state.club = '';
  loadTasks(button.dataset.scope);
});
document.querySelector('#clubFilters').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-club]');
  if (!button) return;
  state.club = button.dataset.club;
  document.querySelectorAll('#clubFilters button').forEach((item) => item.classList.toggle('active', item === button));
  if (state.manualClubMode) {
    await loadTasks(state.scope);
    await openRequestedTask();
  }
  else renderTasks();
});
document.querySelector('#taskList').addEventListener('click', (event) => {
  const toggle = event.target.closest('[data-group]');
  if (toggle) {
    const directTaskId = Number(toggle.dataset.directTask || 0);
    if (directTaskId) {
      const task = state.tasks.find((item) => item.id === directTaskId);
      if (task) openTask(task);
      return;
    }
    const group = toggle.closest('.task-group');
    const details = group.querySelector('.task-group-details');
    const expanded = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', String(!expanded));
    group.classList.toggle('expanded', !expanded);
    details.hidden = expanded;
    if (expanded) expandedGroups.delete(toggle.dataset.group);
    else expandedGroups.add(toggle.dataset.group);
    return;
  }
  const card = event.target.closest('[data-task]');
  if (!card) return;
  const task = state.tasks.find((item) => item.id === Number(card.dataset.task));
  if (task) openTask(task);
});
document.querySelector('#closeTaskDialog').addEventListener('click', taskBack);
dialog.addEventListener('close', clearReportMedia);
document.querySelector('#startTask').addEventListener('click', startCurrentTask);
document.querySelector('#openTaskCamera').addEventListener('click', () => document.querySelector('#taskCameraInput').click());
document.querySelector('#pickTaskFiles').addEventListener('click', () => document.querySelector('#taskFileInput').click());
document.querySelector('#taskCameraInput').addEventListener('change', (event) => { addFiles(event.target.files); event.target.value = ''; });
document.querySelector('#taskFileInput').addEventListener('change', (event) => { addFiles(event.target.files); event.target.value = ''; });
document.querySelector('#attachmentList').addEventListener('click', (event) => {
  if (state.submitting) return;
  const button = event.target.closest('[data-remove]');
  if (!button) return;
  const [removed] = state.attachments.splice(Number(button.dataset.remove), 1);
  if (removed) URL.revokeObjectURL(removed.url);
  renderAttachments();
  saveTaskDraft();
});

document.querySelector('#skipReason').addEventListener('input', saveTaskDraft);
document.querySelector('#discardTaskDraft').addEventListener('click', async () => {
  if (state.submitting || restoringTask || !window.confirm('Удалить фото и причину из черновика?')) return;
  restoringTask = true;
  OmgApp.busy(dialog, true);
  try {
    await removeTaskDraft();
    clearAttachments();
    document.querySelector('#taskDraftStatus').textContent = 'Черновик сброшен';
  } catch (_) { document.querySelector('#taskDraftStatus').textContent = 'Не удалось сбросить черновик'; }
  finally {
    restoringTask = false;
    OmgApp.busy(dialog, false);
  }
});
document.querySelector('#completeTask').addEventListener('click', completeCurrentTask);
document.querySelector('#showSkipForm').addEventListener('click', () => { document.querySelector('#skipForm').hidden = false; });
document.querySelector('#skipTask').addEventListener('click', skipCurrentTask);
document.querySelector('#taskReportTelegram').addEventListener('click', (event) => {
  if (!tg?.openTelegramLink) return;
  event.preventDefault();
  tg.openTelegramLink(event.currentTarget.href);
});

function saveTaskView() {
  if (taskListReady) OmgApp.saveView({ scope: state.scope, club: state.club, expanded: [...expandedGroups] });
}
window.addEventListener('pagehide', saveTaskView);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveTaskView(); });

async function openRequestedTask() {
  if (!state.requestedTaskId || !state.club && state.manualClubMode) return;
  let task = state.tasks.find((item) => item.id === state.requestedTaskId);
  if (!task && state.scope !== 'history') {
    document.querySelectorAll('.task-tabs button').forEach((item) => item.classList.toggle('active', item.dataset.scope === 'history'));
    await loadTasks('history');
    task = state.tasks.find((item) => item.id === state.requestedTaskId);
  }
  if (task) {
    state.requestedTaskId = 0;
    await openTask(task);
  }
}

(async () => {
  try { OmgApp.setIdentity(await api('/api/me')); }
  catch (error) {
    document.querySelector('#taskNotice').textContent = error.message;
    document.querySelector('#taskNotice').hidden = false;
    return;
  }
  const requestedId = Number(new URLSearchParams(window.location.search).get('task'));
  state.requestedTaskId = requestedId;
  const saved = requestedId ? {} : OmgApp.viewState();
  state.club = saved.club || '';
  (saved.expanded || []).forEach((key) => expandedGroups.add(key));
  const scope = saved.scope === 'history' ? 'history' : 'active';
  document.querySelectorAll('.task-tabs button').forEach((item) => item.classList.toggle('active', item.dataset.scope === scope));
  const payload = await loadTasks(scope);
  taskListReady = Boolean(payload);
  if (!requestedId) OmgApp.restoreScroll(saved);
  if (!payload || !requestedId) return;
  await openRequestedTask();
})();

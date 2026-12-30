const tg = window.Telegram?.WebApp;
const $ = (selector) => document.querySelector(selector);
const PROBLEM_HOLD_DELAY_MS = 420;
const PROBLEM_MAX_VIDEO_MS = 15000;
let restoringProblem = false;
let submittingProblem = false;
let problemDraftVersion = 0;
const taskDesktopViewport = window.matchMedia('(min-width: 1024px)');
let taskDetailRequest = 0;
let taskListRequest = 0;
let taskDetailMediaUrls = [];

function markSelectedTask() {
  document.querySelectorAll('#problemList [data-id]').forEach((card) => {
    const selected = $('#detailDialog').open && Number(card.dataset.id) === state.selected?.id;
    card.classList.toggle('selected', selected);
    card.setAttribute('aria-pressed', String(selected));
  });
}

function presentTaskDetail() {
  const detail = $('#detailDialog');
  const inline = taskDesktopViewport.matches && state.boardView === 'tasks';
  const parent = inline ? $('#problemDetailPane') : document.body;
  const wasOpen = detail.open;
  if (detail.parentElement !== parent) {
    if (wasOpen) detail.close();
    parent.appendChild(detail);
  }
  if (!detail.open) {
    if (inline) detail.show();
    else detail.showModal();
  }
  $('#problemDetailEmpty').hidden = inline;
  markSelectedTask();
}

function releaseTaskDetailMedia() {
  taskDetailMediaUrls.forEach((url) => URL.revokeObjectURL(url));
  taskDetailMediaUrls = [];
}

function closeTaskDetail() {
  taskDetailRequest += 1;
  $('#detailDialog').close();
}

function syncTaskDetailPresentation() {
  if ($('#detailDialog').open && !document.querySelector('dialog:modal:not(#detailDialog)')) presentTaskDetail();
}
taskDesktopViewport.addEventListener('change', syncTaskDetailPresentation);
document.addEventListener('close', (event) => {
  if (event.target !== $('#detailDialog')) syncTaskDetailPresentation();
}, true);

function saveProblemDraft() {
  if (restoringProblem || !state.me || submittingProblem) return Promise.resolve();
  const version = ++problemDraftVersion;
  const label = $('#problemDraftStatus');
  label.textContent = 'Сохраняем черновик…';
  label.classList.remove('error');
  const form = $('#createForm');
  const fields = Object.fromEntries([...form.elements].filter((element) => element.name && element.type !== 'file').map((element) => [element.name, element.value]));
  const value = { fields, locations: selectedRepairLocations().map((entry) => entry.id), media: state.problemMedia, updatedAt: Date.now() };
  return OmgApp.drafts.put('problem', value).then(() => {
    if (version === problemDraftVersion) label.textContent = 'Черновик сохранён на этом устройстве';
  }).catch(() => {
    if (version !== problemDraftVersion) return;
    label.textContent = 'Не удалось сохранить на устройстве. Не закрывайте приложение до отправки.';
    label.classList.add('error');
  });
}

async function restoreProblemDraft() {
  restoringProblem = true;
  $('#newProblem').disabled = true;
  try {
    const saved = await OmgApp.drafts.get('problem');
    if (!saved) return;
    const fields = saved.fields || {};
    $('#createType').value = fields.type || '';
    $('#createClub').value = fields.club || '';
    await updateCreateFields();
    $('#repairItem').value = fields.repair_item_id || '';
    updateRepairDetails();
    $('#repairDetail').value = fields.repair_detail_id || '';
    $('#createTitle').value = fields.title || '';
    $('#createForm [name="description"]').value = fields.description || '';
    $('#repairLocations').querySelectorAll('input').forEach((input) => {
      input.checked = (saved.locations || []).map(Number).includes(Number(input.value));
    });
    updateRepairTitle();
    state.problemMedia = saved.media || null;
    renderProblemMedia();
    $('#problemDraftStatus').textContent = 'Черновик восстановлен · проверьте поля перед отправкой';
    $('#newProblem').textContent = 'Продолжить черновик';
  } finally {
    restoringProblem = false;
    $('#newProblem').disabled = false;
  }
}
const state = {
  me: null, meta: null, status: 'work', tasks: [], selected: null,
  action: null, repairCatalog: null, migration: null, mappingTask: null,
  boardView: 'tasks', analyticsMode: 'month', analytics: null,
  equipment: [], equipmentDetail: null, equipmentNeedsConfirmation: false,
  problemMedia: null, problemMediaUrl: null, problemCameraStream: null,
  problemRecorder: null, problemRecorderChunks: [], problemPressTimer: null,
  problemRecordingTimer: null, problemRecordingTimeout: null,
  problemRecordingStartedAt: 0, problemPointerActive: false,
  problemHoldTriggered: false, problemDiscardRecording: false,
  problemCameraReturnToForm: false,
  problemCameraRequest: 0,
  similarRepairTimer: null, similarRepairRequest: 0,
};
tg?.ready();
tg?.expand();
if (tg) {
  tg.setHeaderColor('#100524');
  tg.setBackgroundColor('#09031d');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  }[char]));
}
function dateLabel(value) {
  if (!value) return '—';
  const [year, month, day] = value.split('-');
  return `${day}.${month}.${year}`;
}
function dateTimeLabel(value) {
  if (!value) return '—';
  const [date, time = ''] = value.split('T');
  return `${dateLabel(date)}${time ? ` · ${time.slice(0, 5)}` : ''}`;
}
async function api(path, options = {}) {
  const headers = { 'X-Telegram-Init-Data': tg?.initData || '', ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const response = await OmgApp.request(path, { ...options, headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || 'Ошибка сервера');
    error.payload = payload;
    throw error;
  }
  return payload;
}
function toast(message, error = false) {
  const element = $('#toast');
  element.textContent = message;
  element.className = `problem-toast visible${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { element.className = 'problem-toast'; }, 2600);
}

function problemMediaSize(size) {
  return size >= 1024 * 1024
    ? `${(size / (1024 * 1024)).toFixed(1)} МБ`
    : `${Math.max(1, Math.round(size / 1024))} КБ`;
}

function renderProblemMedia() {
  const preview = $('#problemMediaPreview');
  if (!state.problemMedia) {
    preview.classList.add('hidden');
    preview.replaceChildren();
    return;
  }
  if (state.problemMediaUrl) URL.revokeObjectURL(state.problemMediaUrl);
  state.problemMediaUrl = URL.createObjectURL(state.problemMedia.blob);
  const media = state.problemMedia.kind === 'photo'
    ? `<img src="${state.problemMediaUrl}" alt="Фото проблемы">`
    : `<video src="${state.problemMediaUrl}" controls muted playsinline preload="metadata"></video>`;
  preview.innerHTML = `${media}<div><strong>${escapeHtml(state.problemMedia.kind === 'photo' ? 'Фотография' : 'Видео')}</strong><small>${escapeHtml(state.problemMedia.filename)} · ${problemMediaSize(state.problemMedia.blob.size)}</small></div><button id="clearProblemMedia" type="button" aria-label="Удалить вложение">×</button>`;
  preview.classList.remove('hidden');
}

function clearProblemMedia() {
  state.problemMedia = null;
  if (state.problemMediaUrl) URL.revokeObjectURL(state.problemMediaUrl);
  state.problemMediaUrl = null;
  $('#problemMediaFile').value = '';
  renderProblemMedia();
  saveProblemDraft();
}

function setProblemMedia(blob, kind, filename) {
  const maximum = kind === 'video' ? 20 * 1024 * 1024 : 6 * 1024 * 1024;
  if (!blob?.size) {
    toast('Камера вернула пустой файл', true);
    return false;
  }
  if (blob.size > maximum) {
    toast(kind === 'video' ? 'Видео больше 20 МБ' : 'Фото больше 6 МБ', true);
    return false;
  }
  state.problemMedia = { blob, kind, filename };
  renderProblemMedia();
  saveProblemDraft();
  closeProblemCamera();
  tg?.HapticFeedback?.notificationOccurred('success');
  return true;
}

function stopProblemCameraStream() {
  state.problemCameraRequest += 1;
  state.problemCameraStream?.getTracks().forEach((track) => track.stop());
  state.problemCameraStream = null;
  $('#problemCameraView').srcObject = null;
}

function clearProblemRecordingTimers() {
  clearInterval(state.problemRecordingTimer);
  clearTimeout(state.problemRecordingTimeout);
  state.problemRecordingTimer = null;
  state.problemRecordingTimeout = null;
}

function closeProblemCamera(restoreForm = true) {
  clearTimeout(state.problemPressTimer);
  state.problemPointerActive = false;
  if (state.problemRecorder?.state === 'recording') {
    state.problemDiscardRecording = true;
    state.problemRecorder.stop();
  } else {
    stopProblemCameraStream();
  }
  clearProblemRecordingTimers();
  $('#problemCameraStage').hidden = true;
  $('#problemRecordingBadge').hidden = true;
  $('#problemShutter').classList.remove('holding');
  const returnToForm = state.problemCameraReturnToForm;
  state.problemCameraReturnToForm = false;
  if (restoreForm && returnToForm && !$('#createDialog').open) {
    $('#createDialog').showModal();
  }
}

function problemRecorderMimeType() {
  if (!window.MediaRecorder) return '';
  const types = [
    'video/mp4;codecs=h264,aac', 'video/mp4',
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
  ];
  return types.find((type) => MediaRecorder.isTypeSupported?.(type)) || '';
}

async function openProblemCamera() {
  if ($('#openProblemCamera').disabled || state.problemCameraStream) return;
  const cameraRequest = ++state.problemCameraRequest;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    toast('Встроенная камера недоступна — прикрепите файл', true);
    $('#problemMediaFile').click();
    return;
  }
  $('#openProblemCamera').disabled = true;
  let stream;
  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: true,
      });
    } catch (_microphoneError) {
      if (cameraRequest !== state.problemCameraRequest || document.hidden) return;
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
    }
    if (cameraRequest !== state.problemCameraRequest || document.hidden) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    state.problemCameraStream = stream;
    const video = $('#problemCameraView');
    video.srcObject = stream;
    await video.play();
    if (cameraRequest !== state.problemCameraRequest || document.hidden) return;
    state.problemCameraReturnToForm = $('#createDialog').open;
    if (state.problemCameraReturnToForm) $('#createDialog').close();
    $('#problemCameraStage').hidden = false;
  } catch (error) {
    if (cameraRequest !== state.problemCameraRequest) return;
    stopProblemCameraStream();
    toast(error.message || 'Камера недоступна — прикрепите файл', true);
  } finally {
    $('#openProblemCamera').disabled = false;
  }
}

function captureProblemPhoto() {
  const video = $('#problemCameraView');
  if (!state.problemCameraStream || !video.videoWidth || !video.videoHeight) {
    toast('Камера ещё готовит изображение', true);
    return;
  }
  const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  canvas.toBlob((blob) => {
    if (!blob) toast('Не удалось сохранить фотографию', true);
    else setProblemMedia(blob, 'photo', 'problem-camera.jpg');
  }, 'image/jpeg', 0.84);
}

function updateProblemRecordingTime() {
  const elapsed = Math.min(
    PROBLEM_MAX_VIDEO_MS,
    Date.now() - state.problemRecordingStartedAt,
  );
  $('#problemRecordingTime').textContent = `00:${String(Math.floor(elapsed / 1000)).padStart(2, '0')}`;
}

function stopProblemRecording() {
  clearProblemRecordingTimers();
  $('#problemRecordingBadge').hidden = true;
  $('#problemShutter').classList.remove('holding');
  $('#problemCaptureHint').textContent = 'Нажмите или удерживайте';
  if (state.problemRecorder?.state === 'recording') state.problemRecorder.stop();
}

function startProblemRecording() {
  if (!state.problemPointerActive || !state.problemCameraStream || !window.MediaRecorder) {
    if (!window.MediaRecorder) toast('Видео на этом устройстве недоступно', true);
    return;
  }
  const mimeType = problemRecorderMimeType();
  try {
    state.problemDiscardRecording = false;
    state.problemRecorderChunks = [];
    state.problemRecorder = new MediaRecorder(
      state.problemCameraStream,
      mimeType ? { mimeType, videoBitsPerSecond: 2500000 } : undefined,
    );
  } catch (_error) {
    toast('Видео не запустилось — можно сделать фото', true);
    return;
  }
  state.problemRecorder.ondataavailable = (event) => {
    if (event.data?.size) state.problemRecorderChunks.push(event.data);
  };
  state.problemRecorder.onstop = () => {
    if (state.problemDiscardRecording) {
      stopProblemCameraStream();
      return;
    }
    const type = state.problemRecorder.mimeType || mimeType || 'video/webm';
    const blob = new Blob(state.problemRecorderChunks, { type });
    setProblemMedia(blob, 'video', `problem-camera.${type.includes('mp4') ? 'mp4' : 'webm'}`);
  };
  state.problemRecordingStartedAt = Date.now();
  state.problemRecorder.start(250);
  $('#problemRecordingBadge').hidden = false;
  $('#problemShutter').classList.add('holding');
  $('#problemCaptureHint').textContent = 'Отпустите, чтобы закончить';
  updateProblemRecordingTime();
  state.problemRecordingTimer = setInterval(updateProblemRecordingTime, 200);
  state.problemRecordingTimeout = setTimeout(stopProblemRecording, PROBLEM_MAX_VIDEO_MS);
  tg?.HapticFeedback?.impactOccurred('medium');
}

function renderFilters() {
  const clubOptions = state.meta.clubs.map((club) => `<option value="${escapeHtml(club)}">${escapeHtml(club)}</option>`).join('');
  const typeOptions = state.meta.types.map((type) => `<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`).join('');
  $('#clubFilter').insertAdjacentHTML('beforeend', clubOptions);
  $('#typeFilter').insertAdjacentHTML('beforeend', typeOptions);
  $('#createClub').innerHTML = `<option value="">Выберите клуб</option>${clubOptions}`;
  $('#createType').innerHTML = `<option value="">Выберите тип</option>${typeOptions}`;
  $('#catalogClub').innerHTML = clubOptions;
}

function applyUrlFilters() {
  const params = new URLSearchParams(window.location.search);
  const club = params.get('club');
  if (club && state.meta.clubs.includes(club)) $('#clubFilter').value = club;
  const status = params.get('status');
  if (['work', 'review', 'done'].includes(status)) {
    state.status = status;
    document.querySelectorAll('#problemTabs button').forEach((button) => {
      button.classList.toggle('active', button.dataset.status === status);
    });
  }
}

function taskTypeBadgeClass(type) {
  if (type === 'Ремонт') return 'repair';
  if (type === 'Улучшение бота') return 'bot';
  return 'general';
}

function selectedRepairLocations() {
  return [...document.querySelectorAll('#repairLocations input:checked')].map((input) => ({
    id: Number(input.value), name: input.dataset.name,
  }));
}
function updateRepairTitle() {
  const item = state.repairCatalog?.items.find((entry) => entry.id === Number($('#repairItem').value));
  const detail = item?.details.find((entry) => entry.id === Number($('#repairDetail').value));
  const locations = selectedRepairLocations();
  const title = item && locations.length
    ? `${item.name}${detail ? ` (${detail.name})` : ''} — ${locations.map((entry) => entry.name).join(', ')}`
    : 'Выберите оборудование и место';
  $('#repairTitlePreview').textContent = title;
  $('#createTitle').value = item && locations.length ? title.slice(0, 50) : '';
}
function clearSimilarRepairs() {
  clearTimeout(state.similarRepairTimer);
  state.similarRepairRequest += 1;
  $('#similarRepairs').classList.add('hidden');
  $('#similarRepairList').innerHTML = '';
  $('#similarRepairCount').textContent = '';
}
async function loadSimilarRepairs() {
  const club = $('#createClub').value;
  const itemId = Number($('#repairItem').value);
  const locations = selectedRepairLocations();
  if ($('#createType').value !== 'Ремонт' || !club || !itemId || !locations.length) {
    clearSimilarRepairs();
    return;
  }
  const requestId = ++state.similarRepairRequest;
  const params = new URLSearchParams({
    club,
    item_id: String(itemId),
    location_ids: locations.map((location) => location.id).join(','),
  });
  try {
    const payload = await api(`/api/repairs/similar?${params}`);
    if (requestId !== state.similarRepairRequest) return;
    $('#similarRepairs').classList.toggle('hidden', !payload.tasks.length);
    $('#similarRepairCount').textContent = payload.tasks.length;
    $('#similarRepairList').innerHTML = payload.tasks.map((task) => `
      <button class="similar-repair-card" type="button" data-similar-task="${task.id}">
        <span><b>№${task.id} · ${escapeHtml(task.status)}</b><time>${dateLabel(task.date)}</time></span>
        <strong>${escapeHtml(task.title)}</strong>
        <small>${task.locations.map((location) => escapeHtml(location.name)).join(' · ')}</small>
        <p>${escapeHtml(String(task.description || '').slice(0, 160))}</p>
      </button>
    `).join('');
  } catch (_error) {
    if (requestId === state.similarRepairRequest) clearSimilarRepairs();
  }
}
function scheduleSimilarRepairs() {
  clearTimeout(state.similarRepairTimer);
  state.similarRepairTimer = setTimeout(loadSimilarRepairs, 180);
}
function renderRepairCatalog() {
  const catalog = state.repairCatalog;
  $('#repairItem').innerHTML = `<option value="">Выберите оборудование</option>${catalog.items.filter((item) => item.active).map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('')}`;
  $('#repairLocations').innerHTML = catalog.locations.filter((location) => location.active).map((location) => `
    <label class="location-option"><input type="checkbox" value="${location.id}" data-name="${escapeHtml(location.name)}"><span>${escapeHtml(location.name)}</span></label>
  `).join('') || '<div class="empty-card">Для клуба ещё не добавлены места</div>';
  $('#detailItem').innerHTML = catalog.items.map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('');
  $('#catalogItems').innerHTML = catalog.items.map((item) => `
    <div class="catalog-group">
      <button class="catalog-entry${item.active ? '' : ' inactive'}" type="button" data-kind="items" data-entry-id="${item.id}" data-active="${item.active ? '0' : '1'}"><span>${escapeHtml(item.name)}</span><b>${item.active ? 'В списке' : 'Скрыто'}</b></button>
      ${item.details.map((detail) => `<button class="catalog-entry catalog-detail${detail.active ? '' : ' inactive'}" type="button" data-kind="details" data-entry-id="${detail.id}" data-active="${detail.active ? '0' : '1'}"><span>${escapeHtml(detail.name)}</span><b>${detail.active ? 'В списке' : 'Скрыто'}</b></button>`).join('')}
    </div>
  `).join('');
  $('#catalogLocations').innerHTML = catalog.locations.map((location) => `
    <button class="catalog-entry${location.active ? '' : ' inactive'}" type="button" data-kind="locations" data-entry-id="${location.id}" data-active="${location.active ? '0' : '1'}"><span>${escapeHtml(location.name)}</span><b>${location.active ? 'В списке' : 'Скрыто'}</b></button>
  `).join('');
  updateRepairDetails();
  updateRepairTitle();
}
async function loadRepairCatalog(club = $('#createClub').value, includeInactive = false) {
  if (!club) return;
  clearSimilarRepairs();
  state.repairCatalog = await api(`/api/repairs/catalog?club=${encodeURIComponent(club)}${includeInactive ? '&include_inactive=1' : ''}`);
  renderRepairCatalog();
}
function updateMappingDetails() {
  const item = state.repairCatalog?.items.find((entry) => entry.id === Number($('#mappingItem').value));
  const details = item?.details.filter((detail) => detail.active) || [];
  $('#mappingDetailField').classList.toggle('hidden', !details.length);
  $('#mappingDetail').innerHTML = `<option value="">Без уточнения</option>${details.map((detail) => `<option value="${detail.id}">${escapeHtml(detail.name)}</option>`).join('')}`;
}
function renderMigration(migration) {
  state.migration = migration;
  $('#migrationSummary').textContent = `${migration.summary.mapped} сопоставлено · ${migration.unmapped.length} требуют проверки · ${migration.summary.duplicates} дубль исключён · ${migration.summary.tests} тестовых исключено`;
  $('#migrationList').innerHTML = migration.unmapped.map((task) => `
    <button class="catalog-entry migration-entry" type="button" data-map-task="${task.ID}"><span><b>№${task.ID} · ${escapeHtml(task.club)}</b><br>${escapeHtml(task.title)}</span><strong>Разобрать</strong></button>
  `).join('') || '<div class="empty-card">Все старые ремонты сопоставлены</div>';
}
async function openMapping(taskId) {
  state.mappingTask = state.migration.unmapped.find((task) => task.ID === taskId);
  $('#catalogClub').value = state.mappingTask.club;
  await loadRepairCatalog(state.mappingTask.club, false);
  $('#mappingTitle').textContent = `№${taskId} · ${state.mappingTask.title}`;
  $('#mappingDescription').textContent = state.mappingTask.desc || 'Без описания';
  $('#mappingItem').innerHTML = `<option value="">Выберите оборудование</option>${state.repairCatalog.items.filter((item) => item.active).map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('')}`;
  $('#mappingLocations').innerHTML = state.repairCatalog.locations.filter((location) => location.active).map((location) => `
    <label class="location-option"><input type="checkbox" value="${location.id}"><span>${escapeHtml(location.name)}</span></label>
  `).join('');
  updateMappingDetails();
  $('#mappingDialog').showModal();
}
function updateRepairDetails() {
  const item = state.repairCatalog?.items.find((entry) => entry.id === Number($('#repairItem').value));
  const details = item?.details.filter((detail) => detail.active) || [];
  $('#repairDetailField').classList.toggle('hidden', !details.length);
  $('#repairDetail').innerHTML = `<option value="">Без уточнения</option>${details.map((detail) => `<option value="${detail.id}">${escapeHtml(detail.name)}</option>`).join('')}`;
}
async function updateCreateFields() {
  const repair = $('#createType').value === 'Ремонт';
  const currentClub = $('#createClub').value;
  const availableClubs = repair ? state.meta.repair_clubs : state.meta.clubs;
  $('#createClub').innerHTML = `<option value="">Выберите клуб</option>${availableClubs.map((club) => `<option value="${escapeHtml(club)}">${escapeHtml(club)}</option>`).join('')}`;
  if (availableClubs.includes(currentClub)) $('#createClub').value = currentClub;
  $('#repairFields').classList.toggle('hidden', !repair);
  $('#regularTitleField').classList.toggle('hidden', repair);
  $('#createSubmit').textContent = repair ? 'Создать заявку' : 'Добавить анонимно';
  $('#createTitle').required = !repair;
  $('#repairItem').required = repair;
  if (repair && $('#createClub').value) await loadRepairCatalog();
  else clearSimilarRepairs();
}

function renderList() {
  const club = $('#clubFilter').value;
  const type = $('#typeFilter').value;
  const tasks = state.tasks.filter((task) => (!club || task.club === club) && (!type || task.type === type));
  if ($('#detailDialog').open && !tasks.some((task) => task.id === state.selected?.id)) closeTaskDetail();
  $('#problemList').innerHTML = tasks.length ? tasks.map((task) => `
    <button class="problem-card" type="button" data-id="${task.id}">
      <div class="problem-card-badges"><span class="type-badge ${taskTypeBadgeClass(task.type)}">${escapeHtml(task.type)}</span>${task.has_photo ? '<span class="media-badge photo">● Фото</span>' : ''}${task.has_video ? '<span class="media-badge video">● Видео</span>' : ''}</div>
      <h3>${escapeHtml(task.title)}</h3>
      <p>${escapeHtml(task.club)} · ${dateLabel(task.date)}</p>
    </button>
  `).join('') : '<div class="empty-card">В этом разделе задач нет</div>';
  markSelectedTask();
}

function localMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

const russianMonths = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];

function analyticsPeriodLabel() {
  if (state.analyticsMode === 'month') {
    return $('#analyticsMonth').selectedOptions[0]?.textContent || '';
  }
  if (state.analyticsMode === 'year') return $('#analyticsYear').value;
  return 'Всё время';
}

function percentLabel(value) {
  return `${Math.round(Number(value || 0) * 100)}%`;
}

function durationLabel(seconds, precision) {
  if (seconds == null) return '—';
  if (precision !== 'exact') return `≈ ${(Number(seconds) / 86400).toFixed(1)} дн.`;
  const totalMinutes = Math.round(Number(seconds) / 60);
  if (totalMinutes < 60) return `${totalMinutes} мин.`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) return `${hours} ч${minutes ? ` ${minutes} мин.` : ''}`;
  const days = Math.floor(hours / 24);
  return `${days} дн. ${hours % 24} ч`;
}

function renderAnalyticsBreakdown(selector, rows) {
  const container = $(selector);
  container.innerHTML = rows.length ? rows.map((item) => `
    <article class="analytics-breakdown-row">
      <div class="analytics-breakdown-head"><strong>${escapeHtml(item.label)}</strong><b>${item.count}</b></div>
      <div class="analytics-breakdown-track"><i style="width:${Math.max(Number(item.share || 0) * 100, item.count ? 2 : 0)}%"></i></div>
      <small>${percentLabel(item.share)} от всех · ${item.open} открыто · среднее ${durationLabel(item.average_seconds, item.precision)}</small>
    </article>
  `).join('') : '<div class="empty-card">За выбранный период заявок нет</div>';
}

function renderProblemAnalytics(data) {
  state.analytics = data;
  $('#analyticsPeriodLabel').textContent = analyticsPeriodLabel();
  const summary = data.summary;
  $('#analyticsSummary').innerHTML = `
    <article><span>Создано</span><strong>${summary.created}</strong></article>
    <article><span>Выполнено</span><strong>${summary.completed} (${percentLabel(summary.completion_rate)})</strong></article>
    <article><span>Среднее решение</span><strong>${durationLabel(summary.average_seconds, summary.precision)}</strong></article>
    <article><span>Осталось открыто</span><strong>${summary.open}</strong></article>
  `;
  $('#analyticsStatusBar').innerHTML = data.statuses.map((item) => (
    `<i class="status-${item.key}" style="width:${Number(item.share || 0) * 100}%" title="${escapeHtml(item.label)}: ${item.count}"></i>`
  )).join('');
  $('#analyticsStatusLegend').innerHTML = data.statuses.map((item) => `
    <div><i class="status-${item.key}"></i><span>${escapeHtml(item.label)}</span><strong>${item.count}</strong></div>
  `).join('');
  const oldest = $('#oldestProblem');
  oldest.classList.toggle('hidden', !data.oldest_open);
  if (data.oldest_open) {
    oldest.dataset.taskId = data.oldest_open.id;
    oldest.innerHTML = `<span>Самая старая открытая · ${data.oldest_open.age_days} дн.</span><strong>${escapeHtml(data.oldest_open.title)}</strong><small>${escapeHtml(data.oldest_open.club)} · открыть заявку →</small>`;
  }
  const trendCard = $('#analyticsTrendCard');
  trendCard.classList.toggle('hidden', !data.trend.length);
  if (data.trend.length) {
    const maxValue = Math.max(1, ...data.trend.map((item) => item.created));
    const monthLabels = ['Я', 'Ф', 'М', 'А', 'М', 'И', 'И', 'А', 'С', 'О', 'Н', 'Д'];
    $('#analyticsTrend').innerHTML = data.trend.map((item, index) => `
      <div class="trend-month" title="${item.created} создано · ${item.completed} выполнено">
        <div><i style="height:${item.created ? Math.max(item.created / maxValue * 100, 7) : 0}%"></i><b style="height:${item.completed ? Math.max(item.completed / maxValue * 100, 7) : 0}%"></b></div>
        <span>${monthLabels[index]}</span>
      </div>
    `).join('');
  }
  renderAnalyticsBreakdown('#analyticsTypes', data.types);
  renderAnalyticsBreakdown('#analyticsClubs', data.clubs);
}

function analyticsQueryParams() {
  const params = new URLSearchParams({ mode: state.analyticsMode });
  if (state.analyticsMode === 'month') params.set('month', $('#analyticsMonth').value);
  if (state.analyticsMode === 'year') params.set('year', $('#analyticsYear').value);
  return params;
}

async function loadProblemAnalytics() {
  $('#analyticsSummary').innerHTML = '<div class="analytics-loading"></div><div class="analytics-loading"></div>';
  try {
    renderProblemAnalytics(await api(`/api/problems/analytics?${analyticsQueryParams()}`));
  } catch (error) {
    $('#analyticsSummary').innerHTML = `<div class="empty-card analytics-error">${escapeHtml(error.message)}</div>`;
  }
}

async function sendProblemReport() {
  const button = $('#sendProblemReport');
  const label = button.querySelector('strong');
  button.disabled = true;
  label.textContent = 'Отправляю отчёт…';
  try {
    await api(`/api/problems/export/text?${analyticsQueryParams()}`, { method: 'POST' });
    toast('Отчёт отправлен в чат с ботом');
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
    label.textContent = 'Отправить отчёт';
  }
}

async function downloadProblemExcel() {
  const button = $('#downloadProblemExcel');
  const label = button.querySelector('strong');
  button.disabled = true;
  label.textContent = 'Отправляю Excel…';
  try {
    await api(`/api/problems/export/excel?${analyticsQueryParams()}`, { method: 'POST' });
    toast('Excel отправлен в чат с ботом');
  } catch (error) {
    toast(error.message, true);
  } finally {
    button.disabled = false;
    label.textContent = 'Отправить Excel';
  }
}

function renderEquipment() {
  const club = $('#equipmentClub').value;
  const itemId = Number($('#equipmentType').value) || null;
  const query = $('#equipmentSearch').value.trim().toLowerCase();
  const units = state.equipment.filter((unit) => {
    const searchable = `${unit.item.name} ${unit.location.name} ${unit.club}`.toLowerCase();
    return (!club || unit.club === club)
      && (!itemId || unit.item.id === itemId)
      && (!query || searchable.includes(query));
  });
  if (!units.length) {
    $('#equipmentList').innerHTML = '<div class="empty-card">Подходящее оборудование не найдено.</div>';
    return;
  }
  const groups = new Map();
  units.forEach((unit) => {
    const key = club ? unit.location.name : unit.club;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(unit);
  });
  $('#equipmentList').innerHTML = [...groups.entries()].map(([name, entries]) => `
    <section class="equipment-group">
      <header class="equipment-group-head"><h3>${escapeHtml(name)}</h3><span>${entries.length}</span></header>
      <div class="equipment-group-grid">${entries.map((unit) => `
        <button class="equipment-card" type="button" data-equipment-id="${unit.id}">
          <div><strong>${escapeHtml(unit.item.name)}</strong><span>${escapeHtml(unit.location.name)} · поколение ${unit.generation}</span></div>
          <footer><small>${unit.repair_count} ${unit.repair_count === 1 ? 'ремонт' : 'ремонтов'}${unit.last_repair ? ` · ${dateLabel(unit.last_repair)}` : ''}</small><b class="${unit.open_count ? 'attention' : ''}">${unit.open_count ? `Открыто: ${unit.open_count}` : 'Исправно'}</b></footer>
        </button>
      `).join('')}</div>
    </section>
  `).join('');
}

async function loadEquipment() {
  $('#equipmentList').innerHTML = '<div class="empty-card">Загрузка…</div>';
  try {
    const payload = await api('/api/equipment');
    state.equipment = payload.units;
    const currentClub = $('#equipmentClub').value;
    const currentType = $('#equipmentType').value;
    $('#equipmentClub').innerHTML = `<option value="">Все клубы</option>${state.meta.clubs.map((club) => `<option value="${escapeHtml(club)}">${escapeHtml(club)}</option>`).join('')}`;
    const itemTypes = [...new Map(state.equipment.map((unit) => [unit.item.id, unit.item])).values()]
      .sort((left, right) => left.name.localeCompare(right.name, 'ru'));
    $('#equipmentType').innerHTML = `<option value="">Все устройства</option>${itemTypes.map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('')}`;
    $('#equipmentClub').value = currentClub;
    $('#equipmentType').value = currentType;
    renderEquipment();
  } catch (error) {
    $('#equipmentList').innerHTML = `<div class="empty-card">${escapeHtml(error.message)}</div>`;
  }
}

function renderEquipmentDetail(unit) {
  state.equipmentDetail = unit;
  $('#equipmentDetailMeta').textContent = `${unit.club} · ${unit.location.name}`;
  $('#equipmentDetailTitle').textContent = unit.item.name;
  const generations = unit.generations.map((generation) => `
    <span class="equipment-generation ${generation.active ? 'current' : ''}">
      Поколение ${generation.generation}${generation.active ? ' · сейчас' : ''}
    </span>
  `).join('');
  const replacementHistory = unit.replacements.length ? `
    <section class="equipment-detail-section">
      <h3>Замены</h3>
      ${unit.replacements.map((entry) => `
        <article class="equipment-timeline-entry">
          <strong>Поколение ${entry.generation} → ${entry.replacement_generation}</strong>
          <time>${dateTimeLabel(entry.event_at)}</time>
          <span>${escapeHtml(entry.actor_name || entry.actor_login || 'Сотрудник')}${entry.message ? ` · ${escapeHtml(entry.message)}` : ''}</span>
        </article>
      `).join('')}
    </section>` : '';
  const repairHistory = unit.history.length ? unit.history.map((entry) => `
    <button class="equipment-timeline-entry" type="button" data-equipment-task="${entry.task_id}">
      <strong>Заявка №${entry.task_id} · поколение ${entry.generation}</strong>
      <time>${dateLabel(entry.dtrep)}</time>
      <span>${entry.detail_name ? `${escapeHtml(entry.detail_name)} · ` : ''}${escapeHtml(entry.status)}${entry.description ? `<br>${escapeHtml(entry.description)}` : ''}</span>
    </button>
  `).join('') : '<div class="empty-card">История ремонтов пока пуста.</div>';
  $('#equipmentDetailContent').innerHTML = `
    <section class="equipment-identity"><strong>${escapeHtml(unit.item.name)}</strong><span>${escapeHtml(unit.location.name)} · ${escapeHtml(unit.club)}</span></section>
    <div class="equipment-generations">${generations}</div>
    ${replacementHistory}
    <section class="equipment-detail-section"><h3>Ремонты</h3>${repairHistory}</section>
    ${unit.active ? '<button class="replace-equipment-button" type="button" data-replace-equipment>Заменено на новое</button>' : ''}
  `;
}

async function openEquipment(unitId) {
  try {
    const unit = await api(`/api/equipment/${unitId}`);
    renderEquipmentDetail(unit);
    $('#equipmentDialog').showModal();
  } catch (error) { toast(error.message, true); }
}

function openEquipmentReplacement() {
  const unit = state.equipmentDetail;
  if (!unit?.active) return;
  state.equipmentNeedsConfirmation = unit.open_tasks.some((task) => task.location_count > 1);
  $('#replaceEquipmentIdentity').textContent = `${unit.item.name} · ${unit.location.name}, ${unit.club}`;
  const multiTasks = unit.open_tasks.filter((task) => task.location_count > 1);
  $('#replaceEquipmentWarning').classList.toggle('hidden', !unit.open_tasks.length);
  if (unit.open_tasks.length) {
    $('#replaceEquipmentWarning').innerHTML = multiTasks.length
      ? `<strong>Будут закрыты связанные заявки</strong>У ${multiTasks.length} ${multiTasks.length === 1 ? 'заявки указано несколько мест' : 'заявок указано несколько мест'}. Замена закроет такие заявки целиком.`
      : `<strong>Будут закрыты связанные заявки</strong>Открытых заявок: ${unit.open_tasks.length}. После замены они перейдут в «Выполнено».`;
  }
  $('#replaceEquipmentMessage').value = '';
  $('#replaceEquipmentSubmit').textContent = unit.open_tasks.length
    ? 'Заменить и закрыть заявки' : 'Заменить на новое';
  $('#replaceEquipmentDialog').showModal();
}

async function setBoardView(view) {
  if (view !== state.boardView && $('#detailDialog').open) closeTaskDetail();
  state.boardView = view;
  $('#tasksView').classList.toggle('hidden', view !== 'tasks');
  $('#analyticsView').classList.toggle('hidden', view !== 'analytics');
  $('#equipmentView').classList.toggle('hidden', view !== 'equipment');
  $('#equipmentMode').classList.toggle('active', view === 'equipment');
  $('.problem-title h1').textContent = {tasks:'OMG Taskboard', analytics:'Аналитика', equipment:'Техника'}[view];
  document.querySelectorAll('#boardViewTabs button').forEach(
    (button) => button.classList.toggle('active', button.dataset.boardView === view),
  );
  if (view === 'analytics') await loadProblemAnalytics();
  if (view === 'equipment') await loadEquipment();
}

async function loadTasks() {
  const requestId = ++taskListRequest;
  taskDetailRequest += 1;
  if ($('#detailDialog').open) closeTaskDetail();
  $('#problemList').innerHTML = '<div class="empty-card">Загрузка…</div>';
  try {
    const payload = await api(`/api/problems?status=${state.status}`);
    if (requestId !== taskListRequest) return;
    state.tasks = payload.tasks;
    $('#workCount').textContent = payload.counts.work;
    $('#reviewCount').textContent = payload.counts.review;
    renderList();
  } catch (error) {
    if (requestId !== taskListRequest) return;
    $('#problemList').innerHTML = `<div class="empty-card">${escapeHtml(error.message)}</div>`;
  }
}

async function openTask(taskId) {
  const requestId = ++taskDetailRequest;
  try {
    const task = await api(`/api/problems/${taskId}`);
    if (requestId !== taskDetailRequest) return;
    releaseTaskDetailMedia();
    state.selected = task;
    $('#detailMeta').textContent = `${task.type} · ${task.club} · ${dateLabel(task.date)}`;
    $('#detailTitle').textContent = task.title;
    const actions = task.status === 'На проверке'
      ? `<button class="action-button confirm" data-action="confirm">Подтвердить решение</button><button class="action-button return" data-action="return">Вернуть в работу</button>`
      : (task.status === 'В работе' && state.meta.can_process
        ? '<button class="action-button" data-action="solution">Написать решение</button>' : '');
    const repair = task.repair;
    const repairIdentity = repair ? `
      <div class="repair-identity"><span>Оборудование</span><strong>${escapeHtml(repair.item.name)}${repair.detail ? ` · ${escapeHtml(repair.detail.name)}` : ''}</strong><small>${repair.locations.map((location) => escapeHtml(location.name)).join(' · ')}</small></div>
    ` : '';
    const activityLabels = {
      created: ['Создано', '+'],
      solution: ['Ответ отправлен', '↗'],
      returned: ['Возвращено в работу', '↩'],
      confirmed: ['Выполнено', '✓'],
    };
    const taskActivity = task.activity?.length
      ? task.activity
      : (task.type === 'Ремонт' ? [{ event_type: 'created', event_at: task.date, actor: null }] : []);
    const activity = taskActivity.length ? `
      <section class="task-activity">
        <div class="history-head"><span>История заявки</span><b>${taskActivity.length}</b></div>
        ${taskActivity.map((event) => {
          const [label, icon] = activityLabels[event.event_type] || [event.event_type, '•'];
          const actor = event.actor
            ? `${event.actor.name || event.actor.login}${event.actor.login && event.actor.login !== event.actor.name ? ` (${event.actor.login})` : ''}`
            : (task.type === 'Ремонт' && event.event_type === 'created' ? 'Автор неизвестен' : '');
          return `<div class="task-activity-row">
            <i>${icon}</i><div><strong>${escapeHtml(label)}</strong>${actor ? `<span>${escapeHtml(actor)}</span>` : ''}</div><time>${dateTimeLabel(event.event_at)}</time>
          </div>`;
        }).join('')}
      </section>` : '';
    const comments = `
      <section class="task-comments">
        <div class="history-head"><span>Комментарии</span><b>${task.comments?.length || 0}</b></div>
        <div class="task-comment-list">
          ${(task.comments || []).map((comment) => {
            const author = comment.actor
              ? (comment.actor.name || comment.actor.login || 'Сотрудник')
              : 'Сотрудник';
            return `<article class="task-comment">
              <header><strong>${escapeHtml(author)}</strong><time>${dateTimeLabel(comment.created_at)}</time></header>
              <p>${escapeHtml(comment.message)}</p>
            </article>`;
          }).join('')}
        </div>
        ${state.meta.can_process ? `<form id="taskCommentForm" class="task-comment-form">
          <label><textarea name="message" maxlength="1000" required rows="2" placeholder="Что сделано?" aria-label="Новый комментарий"></textarea></label>
          <button class="action-button" type="submit">Добавить комментарий</button>
        </form>` : ''}
      </section>`;
    const history = repair ? `
      <details class="repair-history"><summary class="history-head"><span>История оборудования</span><b>${repair.history.length} ⌄</b></summary>
        ${repair.history.map((entry) => `<button type="button" class="history-entry" data-history-task="${entry.task_id}">
          <div><strong>Заявка №${entry.task_id}</strong><span>${dateLabel(entry.date)} · ${escapeHtml(entry.status)}</span></div>
          <p>${escapeHtml(entry.title)}</p>
          ${entry.events.length ? `<small>${entry.events.map((event) => `${dateTimeLabel(event.event_at)} · ${escapeHtml({ created: 'создана', solution: 'решение', returned: 'возвращена', confirmed: 'закрыта' }[event.event_type] || event.event_type)}`).join('<br>')}</small>` : ''}
        </button>`).join('')}
      </details>` : '';
    $('#detailContent').innerHTML = `
      ${repairIdentity}
      <div class="detail-description"><span>Описание</span><p>${escapeHtml(task.description)}</p></div>
      ${task.has_photo ? '<div id="detailPhoto" class="empty-card">Загрузка фото…</div>' : ''}
      ${task.has_video ? '<div id="detailVideo" class="empty-card">Загрузка видео…</div>' : ''}
      ${actions ? `<div class="detail-actions primary-actions">${actions}</div>` : ''}
      ${activity}
      ${task.comments?.length || state.meta.can_process ? comments : ''}
      ${task.feedback ? `<div class="detail-feedback"><span>История решения</span><p>${escapeHtml(task.feedback)}</p></div>` : ''}
      ${history}
    `;
    presentTaskDetail();
    if (task.has_photo) loadProblemPhoto(task.id, requestId);
    if (task.has_video) loadProblemVideo(task.id, requestId);
  } catch (error) { if (requestId === taskDetailRequest) toast(error.message, true); }
}

async function loadProblemPhoto(taskId, requestId) {
  try {
    const response = await fetch(`/api/problems/${taskId}/photo`, {
      headers: { 'X-Telegram-Init-Data': tg?.initData || '' },
    });
    if (!response.ok) throw new Error('Не удалось загрузить фото');
    const blob = await response.blob();
    if (requestId !== taskDetailRequest || state.selected?.id !== taskId || !$('#detailDialog').open) return;
    const url = URL.createObjectURL(blob);
    taskDetailMediaUrls.push(url);
    const container = $('#detailPhoto');
    if (container) container.outerHTML = `<img class="detail-photo" src="${url}" alt="Фото проблемы">`;
  } catch (error) {
    if (requestId !== taskDetailRequest) return;
    const container = $('#detailPhoto');
    if (container) container.textContent = error.message;
  }
}

async function loadProblemVideo(taskId, requestId) {
  try {
    const response = await fetch(`/api/problems/${taskId}/video`, {
      headers: { 'X-Telegram-Init-Data': tg?.initData || '' },
    });
    if (!response.ok) throw new Error('Не удалось загрузить видео');
    const blob = await response.blob();
    if (requestId !== taskDetailRequest || state.selected?.id !== taskId || !$('#detailDialog').open) return;
    const url = URL.createObjectURL(blob);
    taskDetailMediaUrls.push(url);
    const container = $('#detailVideo');
    if (container) container.outerHTML = `<video class="detail-video" src="${url}" controls playsinline preload="metadata"></video>`;
  } catch (error) {
    if (requestId !== taskDetailRequest) return;
    const container = $('#detailVideo');
    if (container) container.textContent = error.message;
  }
}

$('#problemTabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-status]');
  if (!button) return;
  state.status = button.dataset.status;
  document.querySelectorAll('#problemTabs button').forEach((item) => item.classList.toggle('active', item === button));
  loadTasks();
});
$('#boardViewTabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-board-view]');
  if (button) setBoardView(button.dataset.boardView);
});
$('#analyticsPeriodTabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-period]');
  if (!button) return;
  state.analyticsMode = button.dataset.period;
  document.querySelectorAll('#analyticsPeriodTabs button').forEach(
    (item) => item.classList.toggle('active', item === button),
  );
  $('#analyticsMonth').classList.toggle('hidden', state.analyticsMode !== 'month');
  $('#analyticsYear').classList.toggle('hidden', state.analyticsMode !== 'year');
  loadProblemAnalytics();
});
$('#analyticsMonth').addEventListener('change', loadProblemAnalytics);
$('#analyticsYear').addEventListener('change', loadProblemAnalytics);
$('#sendProblemReport').addEventListener('click', sendProblemReport);
$('#downloadProblemExcel').addEventListener('click', downloadProblemExcel);
$('#oldestProblem').addEventListener('click', () => {
  const taskId = Number($('#oldestProblem').dataset.taskId);
  if (taskId) openTask(taskId);
});
$('#clubFilter').addEventListener('change', renderList);
$('#typeFilter').addEventListener('change', renderList);
$('#equipmentClub').addEventListener('change', renderEquipment);
$('#equipmentType').addEventListener('change', renderEquipment);
$('#equipmentSearch').addEventListener('input', renderEquipment);
$('#equipmentMode').addEventListener('click', () => setBoardView('equipment'));
$('#equipmentBack').addEventListener('click', () => setBoardView('tasks'));
$('#equipmentList').addEventListener('click', (event) => {
  const card = event.target.closest('[data-equipment-id]');
  if (card) openEquipment(Number(card.dataset.equipmentId));
});
$('#problemList').addEventListener('click', (event) => {
  const card = event.target.closest('[data-id]');
  if (card) openTask(Number(card.dataset.id));
});
$('#detailDialog').addEventListener('close', () => {
  if ($('#detailDialog').open) return;
  $('#problemDetailEmpty').hidden = false;
  markSelectedTask();
  releaseTaskDetailMedia();
});
$('#detailDialog').addEventListener('cancel', () => { taskDetailRequest += 1; });
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !taskDesktopViewport.matches || !$('#detailDialog').open) return;
  if (document.querySelector('dialog:modal')) return;
  event.preventDefault();
  closeTaskDetail();
  document.querySelector('#problemList .problem-card[aria-pressed="true"]')?.focus();
});
$('#newProblem').addEventListener('click', () => $('#createDialog').showModal());
$('#attachProblemFile').addEventListener('click', () => {
  $('#problemMediaFile').value = '';
  $('#problemMediaFile').click();
});
$('#problemMediaFile').addEventListener('change', (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
  const videoTypes = new Set(['video/mp4', 'video/quicktime', 'video/webm']);
  if (photoTypes.has(file.type)) setProblemMedia(file, 'photo', file.name || 'problem-photo.jpg');
  else if (videoTypes.has(file.type)) setProblemMedia(file, 'video', file.name || 'problem-video.mp4');
  else toast('Выберите JPEG, PNG, WebP, MP4, MOV или WebM', true);
});
$('#problemMediaPreview').addEventListener('click', (event) => {
  if (event.target.closest('#clearProblemMedia')) clearProblemMedia();
});
$('#openProblemCamera').addEventListener('click', openProblemCamera);
$('#closeProblemCamera').addEventListener('click', closeProblemCamera);
$('#problemShutter').addEventListener('pointerdown', (event) => {
  event.preventDefault();
  state.problemPointerActive = true;
  state.problemHoldTriggered = false;
  $('#problemShutter').setPointerCapture?.(event.pointerId);
  state.problemPressTimer = setTimeout(() => {
    state.problemHoldTriggered = true;
    startProblemRecording();
  }, PROBLEM_HOLD_DELAY_MS);
});
const finishProblemCapture = (event) => {
  event.preventDefault();
  clearTimeout(state.problemPressTimer);
  if (!state.problemPointerActive) return;
  state.problemPointerActive = false;
  if (state.problemHoldTriggered) stopProblemRecording();
  else captureProblemPhoto();
};
$('#problemShutter').addEventListener('pointerup', finishProblemCapture);
$('#problemShutter').addEventListener('pointercancel', (event) => {
  event.preventDefault();
  clearTimeout(state.problemPressTimer);
  state.problemPointerActive = false;
  if (state.problemHoldTriggered) stopProblemRecording();
});
$('#problemShutter').addEventListener('contextmenu', (event) => event.preventDefault());
$('#createType').addEventListener('change', () => updateCreateFields().catch((error) => toast(error.message, true)));
$('#createClub').addEventListener('change', () => updateCreateFields().catch((error) => toast(error.message, true)));
$('#repairItem').addEventListener('change', () => { updateRepairDetails(); updateRepairTitle(); scheduleSimilarRepairs(); });
$('#repairDetail').addEventListener('change', updateRepairTitle);
$('#repairLocations').addEventListener('change', () => { updateRepairTitle(); scheduleSimilarRepairs(); });
$('#similarRepairList').addEventListener('click', async (event) => {
  const task = event.target.closest('[data-similar-task]');
  if (!task) return;
  $('#createDialog').close();
  await openTask(Number(task.dataset.similarTask));
});
document.addEventListener('click', (event) => {
  if (event.target.closest('.close-dialog')) {
    const dialog = event.target.closest('dialog');
    if (dialog?.id === 'detailDialog') closeTaskDetail();
    else dialog?.close();
  }
});
$('#createForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submittingProblem || restoringProblem) return;
  const saving = saveProblemDraft();
  submittingProblem = true;
  OmgApp.busy($('#createDialog'), true);
  const button = event.submitter || $('#createForm button[type="submit"]');
  const original = button.textContent;
  button.disabled = true;
  try {
    await saving;
    const data = new FormData(event.target);
    if (state.problemMedia?.kind === 'photo') {
      data.set('photo', state.problemMedia.blob, state.problemMedia.filename);
    } else if (state.problemMedia?.kind === 'video') {
      data.set('video', state.problemMedia.blob, state.problemMedia.filename);
    }
    if (data.get('type') === 'Ремонт') {
      data.set('repair_location_ids', JSON.stringify(selectedRepairLocations().map((entry) => entry.id)));
    }
    const result = await OmgApp.upload('/api/problems', data, (text) => { button.textContent = text; });
    if (!result?.id) throw new Error('Создание не подтверждено. Проверьте список заявок перед повторной отправкой.');
    await OmgApp.drafts.remove('problem').catch(() => {});
    problemDraftVersion += 1;
    $('#problemDraftStatus').textContent = '';
    $('#newProblem').textContent = '+ Добавить';
    event.target.reset();
    clearProblemMedia();
    await updateCreateFields();
    $('#createDialog').close();
    state.status = 'work';
    document.querySelectorAll('#problemTabs button').forEach((item) => item.classList.toggle('active', item.dataset.status === 'work'));
    if (state.boardView === 'analytics') await loadProblemAnalytics();
    else if (state.boardView === 'equipment') await loadEquipment();
    else await loadTasks();
    toast('Проблема добавлена анонимно');
  } catch (error) { toast(error.message, true); }
  finally {
    submittingProblem = false;
    OmgApp.busy($('#createDialog'), false);
    button.disabled = false;
    button.textContent = original;
  }
});
$('#createForm').addEventListener('input', () => saveProblemDraft());
$('#createForm').addEventListener('change', () => saveProblemDraft());
$('#discardProblemDraft').addEventListener('click', async () => {
  if (submittingProblem || restoringProblem || !window.confirm('Удалить текст и вложение из черновика?')) return;
  restoringProblem = true;
  OmgApp.busy($('#createDialog'), true);
  try {
    await OmgApp.drafts.remove('problem');
    problemDraftVersion += 1;
    $('#createForm').reset();
    clearProblemMedia();
    await updateCreateFields();
    $('#problemDraftStatus').textContent = 'Черновик сброшен';
    $('#newProblem').textContent = '+ Добавить';
  } catch (_) { toast('Не удалось сбросить черновик', true); }
  finally {
    restoringProblem = false;
    OmgApp.busy($('#createDialog'), false);
  }
});
window.addEventListener('pagehide', () => closeProblemCamera(false));
document.addEventListener('visibilitychange', () => {
  if (document.hidden && !state.problemCameraStream) state.problemCameraRequest += 1;
  if (document.hidden && state.problemCameraStream && state.problemRecorder?.state !== 'recording') {
    closeProblemCamera();
  }
});
$('#detailDialog').addEventListener('click', async (event) => {
  const historyTask = event.target.closest('[data-history-task]');
  if (historyTask) {
    closeTaskDetail();
    await openTask(Number(historyTask.dataset.historyTask));
    return;
  }
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (!action || !state.selected) return;
  if (action === 'confirm') {
    try {
      await api(`/api/problems/${state.selected.id}/confirm`, { method: 'POST' });
      closeTaskDetail();
      if (state.boardView === 'analytics') await loadProblemAnalytics();
      else if (state.boardView === 'equipment') await loadEquipment();
      else await loadTasks();
      toast('Решение подтверждено');
    } catch (error) { toast(error.message, true); }
    return;
  }
  state.action = action;
  $('#messageTitle').textContent = action === 'solution' ? 'Решение проблемы' : 'Причина возврата';
  $('#actionMessage').placeholder = action === 'solution' ? 'Опишите выполненное решение' : 'Что осталось неисправным?';
  $('#actionMessage').value = '';
  $('#messageSubmit').textContent = action === 'solution' ? 'Отправить на проверку' : 'Вернуть в работу';
  $('#messageDialog').showModal();
});

$('#detailDialog').addEventListener('submit', async (event) => {
  if (event.target.id !== 'taskCommentForm' || !state.selected) return;
  event.preventDefault();
  const button = event.submitter || event.target.querySelector('button[type="submit"]');
  const taskId = state.selected.id;
  button.disabled = true;
  try {
    await api(`/api/problems/${taskId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ message: new FormData(event.target).get('message') }),
    });
    closeTaskDetail();
    await openTask(taskId);
    toast('Комментарий добавлен');
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
});

$('#equipmentDialog').addEventListener('click', async (event) => {
  const task = event.target.closest('[data-equipment-task]');
  if (task) {
    $('#equipmentDialog').close();
    await openTask(Number(task.dataset.equipmentTask));
    return;
  }
  if (event.target.closest('[data-replace-equipment]')) openEquipmentReplacement();
});

$('#replaceEquipmentForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.submitter || $('#replaceEquipmentSubmit');
  button.disabled = true;
  try {
    const result = await api(`/api/equipment/${state.equipmentDetail.id}/replace`, {
      method: 'POST',
      body: JSON.stringify({
        message: $('#replaceEquipmentMessage').value,
        close_multi_location_tasks: state.equipmentNeedsConfirmation,
      }),
    });
    $('#replaceEquipmentDialog').close();
    $('#equipmentDialog').close();
    await loadEquipment();
    toast(result.closed_task_count
      ? `Устройство заменено · закрыто заявок: ${result.closed_task_count}`
      : 'Устройство заменено');
  } catch (error) {
    if (error.payload?.requires_confirmation) {
      state.equipmentNeedsConfirmation = true;
      $('#replaceEquipmentWarning').classList.remove('hidden');
      $('#replaceEquipmentWarning').innerHTML = '<strong>Нужно дополнительное подтверждение</strong>Появилась заявка сразу на несколько мест. Повторное нажатие закроет её целиком.';
      $('#replaceEquipmentSubmit').textContent = 'Подтвердить замену и закрыть';
    } else {
      toast(error.message, true);
    }
  } finally {
    button.disabled = false;
  }
});

$('#repairCatalog').addEventListener('click', async () => {
  $('#catalogDialog').showModal();
  try {
    const club = $('#catalogClub').value || state.meta.clubs[0];
    await loadRepairCatalog(club, true);
    renderMigration(await api('/api/repairs/migration-review'));
  } catch (error) { toast(error.message, true); }
});
$('#catalogClub').addEventListener('change', () => loadRepairCatalog($('#catalogClub').value, true).catch((error) => toast(error.message, true)));
$('#catalogDialog').addEventListener('click', async (event) => {
  const mapping = event.target.closest('[data-map-task]');
  if (mapping) {
    try { await openMapping(Number(mapping.dataset.mapTask)); }
    catch (error) { toast(error.message, true); }
    return;
  }
  const entry = event.target.closest('[data-entry-id]');
  if (!entry) return;
  try {
    await api(`/api/repairs/catalog/${entry.dataset.kind}/${entry.dataset.entryId}`, {
      method: 'PATCH', body: JSON.stringify({ active: entry.dataset.active === '1' }),
    });
    await loadRepairCatalog($('#catalogClub').value, true);
  } catch (error) { toast(error.message, true); }
});
$('#mappingItem').addEventListener('change', updateMappingDetails);
$('#mappingForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const locations = [...document.querySelectorAll('#mappingLocations input:checked')].map((input) => Number(input.value));
  try {
    await api(`/api/repairs/${state.mappingTask.ID}/mapping`, {
      method: 'POST', body: JSON.stringify({
        item_id: Number($('#mappingItem').value),
        detail_id: Number($('#mappingDetail').value) || null,
        location_ids: locations,
      }),
    });
    $('#mappingDialog').close();
    renderMigration(await api('/api/repairs/migration-review'));
    toast('Старая заявка сопоставлена');
  } catch (error) { toast(error.message, true); }
});
async function submitCatalogForm(event, path, extra = {}) {
  event.preventDefault();
  const data = new FormData(event.target);
  try {
    await api(path, { method: 'POST', body: JSON.stringify({ ...extra, name: data.get('name') }) });
    event.target.reset();
    await loadRepairCatalog($('#catalogClub').value, true);
    toast('Справочник обновлён');
  } catch (error) { toast(error.message, true); }
}
$('#addItemForm').addEventListener('submit', (event) => submitCatalogForm(event, '/api/repairs/catalog/items'));
$('#addDetailForm').addEventListener('submit', (event) => submitCatalogForm(event, '/api/repairs/catalog/details', { item_id: Number($('#detailItem').value) }));
$('#addLocationForm').addEventListener('submit', (event) => submitCatalogForm(event, '/api/repairs/catalog/locations', { club: $('#catalogClub').value }));
$('#messageForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const action = state.action;
  const taskId = state.selected.id;
  try {
    await api(`/api/problems/${taskId}/${action}`, {
      method: 'POST', body: JSON.stringify({ message: $('#actionMessage').value }),
    });
    $('#messageDialog').close();
    closeTaskDetail();
    if (state.boardView === 'analytics') await loadProblemAnalytics();
    else if (state.boardView === 'equipment') await loadEquipment();
    else await loadTasks();
    toast(action === 'solution' ? 'Решение отправлено на проверку' : 'Проблема возвращена в работу');
  } catch (error) { toast(error.message, true); }
});

async function init() {
  $('#newProblem').disabled = true;
  try {
    [state.me, state.meta] = await Promise.all([api('/api/me'), api('/api/problems-meta')]);
    OmgApp.setIdentity(state.me);
    window.OmgDesktop?.setUser(state.me);
    $('#problemUserName').textContent = state.me.name;
    $('#problemUserBadge').textContent = state.me.role_name;
    renderFilters();
    const directLink = window.location.search !== '';
    const saved = directLink ? {} : OmgApp.viewState();
    if (['work', 'review', 'done'].includes(saved.status)) state.status = saved.status;
    if (state.meta.clubs.includes(saved.club)) $('#clubFilter').value = saved.club;
    if (state.meta.types.includes(saved.type)) $('#typeFilter').value = saved.type;
    applyUrlFilters();
    document.querySelectorAll('#problemTabs button').forEach((button) => button.classList.toggle('active', button.dataset.status === state.status));
    $('#repairCatalog').classList.toggle('hidden', !state.meta.can_edit_repair_catalog);
    $('#equipmentMode').classList.toggle('hidden', !state.meta.can_view_equipment);
    $('#boardViewTabs').classList.toggle('hidden', !state.meta.can_view_analytics);
    $('#analyticsExports').classList.toggle('hidden', !state.meta.can_export_analytics);
    const currentYear = new Date().getFullYear();
    const monthOptions = [];
    for (let year = currentYear; year >= 2024; year -= 1) {
      const lastMonth = year === currentYear ? new Date().getMonth() : 11;
      for (let month = lastMonth; month >= 0; month -= 1) {
        const value = `${year}-${String(month + 1).padStart(2, '0')}`;
        monthOptions.push(`<option value="${value}">${russianMonths[month]} ${year}</option>`);
      }
    }
    $('#analyticsMonth').innerHTML = monthOptions.join('');
    $('#analyticsMonth').value = localMonth();
    $('#analyticsYear').innerHTML = Array.from(
      { length: currentYear - 2023 }, (_, index) => currentYear - index,
    ).map((year) => `<option value="${year}">${year}</option>`).join('');
    await loadTasks();
    await restoreProblemDraft().catch(() => {
      $('#problemDraftStatus').textContent = 'Хранилище недоступно. Не закрывайте приложение до отправки.';
    });
    if (!directLink && saved.view === 'analytics' && state.meta.can_view_analytics) await setBoardView('analytics');
    if (!directLink && saved.view === 'equipment' && state.meta.can_view_equipment) await setBoardView('equipment');
    if (!directLink) OmgApp.restoreScroll(saved);
    if (new URLSearchParams(window.location.search).get('new') === '1') {
      $('#createDialog').showModal();
    }
  } catch (error) {
    $('#problemList').innerHTML = `<div class="empty-card">${escapeHtml(error.message)}</div>`;
  }
}
function saveProblemView() {
  if (!state.me) return;
  OmgApp.saveView({ status: state.status, club: $('#clubFilter').value, type: $('#typeFilter').value, view: state.boardView });
}
window.addEventListener('pagehide', saveProblemView);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveProblemView(); });
init();

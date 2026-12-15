'use strict';

const S = {
  boot: null, engine: null, settings: {}, voices: [], books: [], models: [],
  bookInfo: null, bookPath: '', lang: 'Russian',
  job: null, jobId: null, jobTimer: null, modelsTimer: null, previewBusy: false, jobs: [], queueSig: '',
};

const $ = (id) => document.getElementById(id);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
const QUOT = String.fromCharCode(34);
const esc = (s) => String(s == null ? '' : s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll(QUOT, '&quot;');

const RU_SAMPLE = 'Зимний вечер опустился на город. Снег тихо падал на крыши домов, а в окнах зажигались тёплые огни. Где-то вдалеке слышался звон колокольчиков.';
const EN_SAMPLE = 'The winter evening fell over the city. Snow fell softly on the rooftops, and warm lights appeared in the windows.';

let toastTimer = null;
function toast(msg, type) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (type ? ' ' + type : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, type === 'err' ? 5000 : 2600);
}

async function api(method, url, body, isForm) {
  const opt = { method, headers: {} };
  if (body !== undefined && body !== null) {
    if (isForm) opt.body = body;
    else { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  }
  const r = await fetch(url, opt);
  if (!r.ok) {
    let d = '';
    try { const j = await r.json(); d = j.detail || JSON.stringify(j); } catch (e) { d = 'HTTP ' + r.status; }
    throw new Error(d || ('HTTP ' + r.status));
  }
  const ct = r.headers.get('content-type') || '';
  if (ct.indexOf('application/json') >= 0) return r.json();
  return r;
}

function fmtDur(sec) {
  if (sec == null) return '';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? (h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0')) : (m + ':' + String(s).padStart(2, '0'));
}
function fmtChars(n) { return Math.round(n || 0).toLocaleString('ru-RU'); }

/* ---- вкладки ---- */
document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
function switchTab(name) {
  try { history.replaceState(null, '', '#' + name); } catch (e) {}
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
  if (name === 'settings') refreshModels();
}

/* ---- bootstrap ---- */
async function boot() {
  try {
    const d = await api('GET', '/api/bootstrap');
    S.boot = d; S.engine = d.engine || {}; S.settings = d.settings; S.voices = d.voices || []; S.models = d.models || []; S.books = d.books || [];
    renderEngineChip();
    renderBooks();
    renderVoices();
    renderSettings();
    renderModels();
    loadStress();
    startEnginePolling();
    startJobsPolling();
    $('designText').value = RU_SAMPLE;
    for (const m of S.models) {
      if (m.status === 'missing' && m.downloaded_gb > 0) { startModelsPolling(); break; }
    }
    const h = (location.hash || '').replace('#', '');
    if (['synth', 'voices', 'settings'].indexOf(h) >= 0) switchTab(h);
    const jobs = d.jobs || [];
    const active = jobs.find(j => j.status === 'running' || j.status === 'queued');
    if (active) { S.jobId = active.id; attachJob(active.id); }
  } catch (e) {
    toast('Ошибка запуска: ' + e.message, 'err');
  }
}

function renderEngineChip() {
  const c = $('engineChip');
  const e = S.engine || (S.boot && S.boot.engine) || {};
  if (e.mock) { c.textContent = 'движок: MOCK (тест)'; c.className = 'chip warn'; c.title = ''; return; }
  if (e.loaded) {
    const label = e.label || e.loaded;
    const vram = (e.vram_gb != null) ? (' · VRAM ' + Number(e.vram_gb).toFixed(1) + ' ГБ') : '';
    c.textContent = '✓ ' + label + vram;
    c.className = 'chip ok';
  } else {
    c.textContent = 'модель не загружена';
    c.className = 'chip';
  }
  c.title = (e.cuda && e.cuda.name) ? (e.cuda.name + (e.cuda.vram_gb ? ' (' + e.cuda.vram_gb + ' ГБ)' : '')) : '';
}

async function refreshEngine() {
  try { S.engine = await api('GET', '/api/engine'); renderEngineChip(); } catch (e) {}
}

function startEnginePolling() {
  refreshEngine();
  setInterval(refreshEngine, 2500);
}

/* ---- книги ---- */
function renderBooks(selectPath) {
  const sel = $('bookSelect');
  const prev = selectPath || sel.value || S.bookPath;
  sel.innerHTML = '';
  if (!S.books.length) sel.appendChild(new Option('— нет книг в папке —', ''));
  for (const b of S.books) sel.appendChild(new Option(b.name, b.path));
  if (prev && S.books.some(b => b.path === prev)) sel.value = prev;
  if (sel.value) parseBook(sel.value);
  else { S.bookPath = ''; S.bookInfo = null; $('bookInfo').classList.add('hidden'); $('partsList').innerHTML = ''; }
}

$('bookSelect').addEventListener('change', (e) => parseBook(e.target.value));
$('btnBooksRefresh').addEventListener('click', async () => {
  try { S.books = await api('GET', '/api/books'); renderBooks(); toast('Список книг обновлён', 'ok'); } catch (e) { toast(e.message, 'err'); }
});
$('bookUpload').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const fd = new FormData(); fd.append('file', f);
  $('bookHint').textContent = 'загрузка...';
  try {
    const r = await api('POST', '/api/books/upload', fd, true);
    S.books = await api('GET', '/api/books');
    $('bookHint').textContent = '';
    renderBooks(r.path);
    toast('Книга загружена', 'ok');
  } catch (err) { $('bookHint').textContent = ''; toast('Ошибка загрузки: ' + err.message, 'err'); }
  e.target.value = '';
});

async function parseBook(path) {
  stopPlayback();
  S.bookPath = path || '';
  S.job = null;
  if (!path) return;
  try {
    const info = await api('POST', '/api/books/parse', { path });
    S.bookInfo = info;
    S.lang = info.qwen_lang || 'Russian';
    renderBookInfo();
    renderParts();
  } catch (e) {
    $('bookInfo').classList.remove('hidden');
    $('bookInfo').innerHTML = '<div class=meta>Ошибка разбора: ' + esc(e.message) + '</div>';
    toast('Ошибка разбора книги: ' + e.message, 'err');
  }
}

function renderBookInfo() {
  const i = S.bookInfo; const box = $('bookInfo');
  if (!i) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  let h = '<div class=bt>' + esc(i.title) + '</div>';
  h += '<div class=meta>' + esc(i.author || 'автор не указан') + ' · язык: ' + esc(i.lang) + ' · глав: ' + i.chapters.length + ' · частей: ' + i.parts.length + (i.notes ? (' · примечаний: ' + i.notes) : '') + '</div>';
  h += '<div class=meta>' + fmtChars(i.total_chars) + ' зн. · оценка звучания ~' + fmtDur(i.duration_est) + '</div>';
  if (i.annotation) h += '<div class=ann>' + esc(i.annotation) + '</div>';
  box.innerHTML = h;
}

function renderParts() {
  const box = $('partsList'); box.innerHTML = '';
  let parts = null, jobId = null;
  if (S.job && S.job.parts && S.job.parts.length && (!S.bookPath || S.job.book_path === S.bookPath)) { parts = S.job.parts; jobId = S.job.id; }
  else if (S.bookInfo) parts = S.bookInfo.parts;
  if (!parts) return;
  for (const p of parts) {
    const st = p.status || 'pending';
    const row = el('div', 'part-row ' + (st === 'done' ? 'done' : (st === 'running' ? 'running' : '')));
    let meta = fmtChars(p.chars) + ' зн';
    if (p.duration) meta += ' · ' + fmtDur(p.duration);
    else if (p.duration_est) meta += ' · ~' + fmtDur(p.duration_est);
    row.innerHTML = '<span class=pnum>' + String(p.index).padStart(3, '0') + '</span>' +
      '<span class=ptitle>' + esc(p.title) + '</span>' +
      '<span class=pmeta>' + meta + '</span>' +
      '<span class=pstate>' + (st === 'done' ? 'готово' : (st === 'running' ? 'идёт' : '—')) + '</span>';
    if (st === 'done' && jobId) {
      const playing = (playingPart === p.index && playingJobId === jobId);
      if (playing) row.className += ' playing';
      const b = el('button', 'btn ghost pbtn', playing ? '■' : '▶');
      b.title = playing ? 'Остановить' : 'Воспроизвести';
      b.onclick = () => playPart(jobId, p.index, p.title);
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}
/* ---- воспроизведение ---- */
let playingPart = null, playingJobId = null;

function playPart(jobId, index, title) {
  const a = $('player');
  if (playingPart === index && playingJobId === jobId) { stopPlayback(); return; }
  playingPart = index; playingJobId = jobId;
  a.src = '/api/jobs/' + jobId + '/audio/' + index + '?t=' + Date.now();
  a.play().catch(() => {});
  $('playerBar').classList.remove('hidden');
  $('playerTitle').textContent = 'Играет: ' + title;
  $('playerTime').textContent = '';
  renderParts();
}

function stopPlayback() {
  const a = $('player');
  const was = (playingPart !== null);
  playingPart = null; playingJobId = null;
  try { a.pause(); a.removeAttribute('src'); a.load(); } catch (e) {}
  $('playerBar').classList.add('hidden');
  $('playerTime').textContent = '';
  if (was) renderParts();
}

$('btnPlayerStop').addEventListener('click', stopPlayback);
$('player').addEventListener('ended', () => { stopPlayback(); });
$('player').addEventListener('timeupdate', () => {
  const a = $('player');
  if (a.duration && isFinite(a.duration)) $('playerTime').textContent = fmtDur(a.currentTime) + ' / ' + fmtDur(a.duration);
});

/* ---- голоса ---- */
function voiceTag(v) { return v.kind === 'preset' ? 'готовый' : (v.kind === 'design' ? 'по описанию' : 'клон'); }

function renderVoices(keepId) {
  const sel = $('voiceSelect');
  const cur = keepId || sel.value || (S.voices[0] && S.voices[0].id) || '';
  sel.innerHTML = '';
  const gp = document.createElement('optgroup'); gp.label = 'Готовые голоса';
  const gc = document.createElement('optgroup'); gc.label = 'Мои голоса';
  for (const v of S.voices) (v.kind === 'preset' ? gp : gc).appendChild(new Option(v.name, v.id));
  sel.appendChild(gp);
  if (gc.children.length) sel.appendChild(gc);
  if (S.voices.some(v => v.id === cur)) sel.value = cur;
  updateVoiceDesc();

  const pg = $('presetsGrid'); pg.innerHTML = '';
  const cg = $('customGrid'); cg.innerHTML = '';
  for (const v of S.voices) {
    const card = el('div', 'voice-card');
    card.dataset.id = v.id;
    let dtext = '';
    if (v.kind === 'preset') dtext = v.desc || '';
    else if (v.kind === 'design') dtext = 'промт: ' + (v.instruct || '');
    else dtext = 'текст образца: ' + (v.ref_text || '—');
    let h = '<div class=vname>' + esc(v.name) + '</div>';
    h += '<div class=vdesc>' + esc(dtext) + '</div>';
    h += '<div class=vrow><span class="vtag ' + v.kind + '">' + voiceTag(v) + '</span>';
    if (v.kind === 'preset' && v.native) h += '<span class=hint>' + esc(v.native) + '</span>';
    h += '<span class=grow></span>';
    h += '<button class="btn ghost small" data-act=preview>▶</button>';
    if (!v.builtin) h += '<button class="btn ghost small" data-act=delete title=Удалить>✕</button>';
    h += '</div>';
    card.innerHTML = h;
    (v.kind === 'preset' ? pg : cg).appendChild(card);
  }
  $('customVoicesEmpty').classList.toggle('hidden', S.voices.some(v => !v.builtin));
}

function updateVoiceDesc() {
  const v = S.voices.find(x => x.id === $('voiceSelect').value);
  let t = '';
  if (v) {
    if (v.kind === 'preset') t = 'Готовый голос · спикер ' + v.speaker + (v.native ? (' (' + v.native + ')') : '');
    else if (v.kind === 'design') t = 'Голос по описанию: ' + (v.instruct || '');
    else t = 'Клон голоса из записи' + (v.x_vector_only ? ' (без текста образца)' : '');
  }
  $('voiceDesc').textContent = t;
}
$('voiceSelect').addEventListener('change', updateVoiceDesc);

[$('presetsGrid'), $('customGrid')].forEach(grid => {
  grid.addEventListener('click', async (e) => {
    const btn = e.target.closest('button'); if (!btn) return;
    const card = e.target.closest('.voice-card'); if (!card) return;
    const id = card.dataset.id;
    const act = btn.dataset.act;
    if (act === 'preview') {
      await playPreview(id, btn);
    } else if (act === 'delete') {
      if (!confirm('Удалить голос?')) return;
      try { await api('DELETE', '/api/voices/' + encodeURIComponent(id)); S.voices = await api('GET', '/api/voices'); renderVoices(); toast('Голос удалён', 'ok'); }
      catch (err) { toast('Ошибка: ' + err.message, 'err'); }
    }
  });
});

function playBlob(blob, audioEl) {
  const url = URL.createObjectURL(blob);
  audioEl.src = url;
  audioEl.play().catch(() => {});
  audioEl.onended = () => { try { URL.revokeObjectURL(url); } catch (e) {} };
}

async function playPreview(voiceId, btn) {
  if (S.previewBusy) { toast('Синтезатор занят — подождите'); return; }
  S.previewBusy = true;
  const old = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  try {
    const r = await fetch('/api/voices/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voice_id: voiceId, language: S.lang || 'Russian' }) });
    if (!r.ok) { let d = 'HTTP ' + r.status; try { const j = await r.json(); d = j.detail || d; } catch (e) {} throw new Error(d); }
    const blob = await r.blob();
    playBlob(blob, $('previewAudio'));
    $('previewAudio').hidden = false;
  } catch (e) { toast('Ошибка примера: ' + e.message, 'err'); }
  finally { S.previewBusy = false; if (btn) { btn.disabled = false; btn.textContent = old; } refreshEngine(); }
}

$('btnPreview').addEventListener('click', (e) => {
  const id = $('voiceSelect').value; if (id) playPreview(id, e.currentTarget);
});

$('designLang').addEventListener('change', (e) => {
  $('designText').value = e.target.value === 'English' ? EN_SAMPLE : RU_SAMPLE;
});

$('btnDesign').addEventListener('click', async () => {
  const body = { name: $('designName').value.trim(), instruct: $('designInstruct').value.trim(), text: $('designText').value.trim(), language: $('designLang').value };
  if (!body.instruct) return toast('Опишите голос', 'err');
  if (!body.text) return toast('Нужен текст-образец', 'err');
  $('btnDesign').disabled = true;
  $('designStatus').textContent = 'Генерация... Первый раз скачивается модель 1.7B (~4.5 ГБ) и загружается в память — это может занять несколько минут.';
  try {
    const v = await api('POST', '/api/voices/design', body);
    S.voices = await api('GET', '/api/voices');
    renderVoices(v.id);
    $('designStatus').textContent = 'Голос создан: ' + v.name + '. Можно прослушать в списке выше.';
    toast('Голос создан', 'ok');
  } catch (e) { $('designStatus').textContent = ''; toast('Ошибка: ' + e.message, 'err'); }
  $('btnDesign').disabled = false;
});

$('btnTranscribe').addEventListener('click', async () => {
  const f = $('cloneFile').files[0];
  if (!f) return toast('Выберите аудиофайл', 'err');
  const fd = new FormData();
  fd.append('file', f);
  fd.append('language', $('cloneLang').value === 'English' ? 'en' : 'ru');
  $('btnTranscribe').disabled = true; $('cloneStatus').textContent = 'Распознаю текст через Whisper...';
  try {
    const r = await api('POST', '/api/voices/transcribe', fd, true);
    $('cloneText').value = r.text || '';
    $('cloneStatus').textContent = 'Текст распознан';
  } catch (e) { $('cloneStatus').textContent = ''; toast('Ошибка Whisper: ' + e.message, 'err'); }
  $('btnTranscribe').disabled = false;
});

$('btnClone').addEventListener('click', async () => {
  const f = $('cloneFile').files[0];
  if (!f) return toast('Выберите аудиофайл', 'err');
  const fd = new FormData();
  fd.append('file', f);
  fd.append('name', $('cloneName').value.trim());
  fd.append('ref_text', $('cloneText').value.trim());
  fd.append('language', $('cloneLang').value);
  $('btnClone').disabled = true; $('cloneStatus').textContent = 'Сохранение...';
  try {
    const v = await api('POST', '/api/voices/clone', fd, true);
    S.voices = await api('GET', '/api/voices');
    renderVoices(v.id);
    $('cloneStatus').textContent = 'Голос сохранён: ' + v.name;
    toast('Голос сохранён', 'ok');
  } catch (e) { $('cloneStatus').textContent = ''; toast('Ошибка: ' + e.message, 'err'); }
  $('btnClone').disabled = false;
});
/* ---- задания ---- */
$('btnStart').addEventListener('click', startJob);
$('btnCancel').addEventListener('click', cancelJob);
$('btnOpenOut').addEventListener('click', () => { if (S.job && S.job.out_dir) api('POST', '/api/open', { path: S.job.out_dir }).catch(e => toast(e.message, 'err')); });

async function startJob() {
  if (!S.bookPath) return toast('Выберите книгу', 'err');
  const voiceId = $('voiceSelect').value;
  if (!voiceId) return toast('Выберите голос', 'err');
  stopPlayback();
  try {
    const job = await api('POST', '/api/jobs', { book_path: S.bookPath, voice_id: voiceId, overwrite: $('chkOverwrite').checked });
    attachJob(job.id);
    S.queueSig = '';
    refreshJobs();
    toast('Озвучка запущена', 'ok');
  } catch (e) { toast('Не удалось запустить: ' + e.message, 'err'); }
}

function attachJob(id) {
  S.jobId = id;
  $('btnStart').disabled = true; $('btnCancel').hidden = false;
  $('progressBox').classList.remove('hidden');
  $('jobResult').classList.add('hidden');
  clearInterval(S.jobTimer);
  S.jobTimer = setInterval(pollJob, 700);
  pollJob();
}

async function pollJob() {
  if (!S.jobId) return;
  try {
    const j = await api('GET', '/api/jobs/' + S.jobId);
    S.job = j;
    renderJob(j);
    renderParts();
    if (j.status !== 'running' && j.status !== 'queued') finishJob(j);
  } catch (e) { /* временные ошибки сети игнорируем */ }
}

function renderJob(j) {
  $('progressBar').style.width = (Math.round((j.progress || 0) * 1000) / 10) + '%';
  const names = { queued: 'в очереди', running: 'идёт', done: 'готово', error: 'ошибка', cancelled: 'остановлено' };
  const st = names[j.status] || j.status;
  let txt = st + ' · ' + fmtChars(j.done_chars) + ' / ' + fmtChars(j.total_chars) + ' зн.';
  if (j.current_part) txt += ' · часть ' + j.current_part;
  $('progressText').textContent = txt;
  let eta = '';
  if (j.eta_s != null) eta = 'осталось ~' + fmtDur(j.eta_s) + (j.speed_cps ? (' · ' + j.speed_cps + ' зн/с') : '');
  $('progressEta').textContent = eta;
  const box = $('logBox');
  box.textContent = (j.log || []).join(String.fromCharCode(10));
  box.scrollTop = box.scrollHeight;
}

function finishJob(j) {
  clearInterval(S.jobTimer); S.jobTimer = null;
  $('btnStart').disabled = false; $('btnCancel').hidden = true;
  const res = $('jobResult'); res.classList.remove('hidden');
  if (j.status === 'done') { res.innerHTML = '<span style="color:var(--ok)">Готово!</span> Файлы: ' + esc(j.out_dir || ''); toast('Озвучка завершена', 'ok'); }
  else if (j.status === 'cancelled') { res.innerHTML = '<span style="color:var(--warn)">Остановлено.</span> Готовые части сохранены — можно продолжить позже.'; toast('Остановлено', 'ok'); }
  else { res.innerHTML = '<span style="color:var(--err)">Ошибка:</span> ' + esc(j.error || ''); toast('Ошибка озвучки: ' + (j.error || ''), 'err'); }
  $('btnOpenOut').hidden = !j.out_dir;
  if (j.parts && j.parts.length) { S.job = j; renderParts(); }
  refreshEngine();
  S.queueSig = '';
  refreshJobs();
}

async function cancelJob() {
  if (!S.jobId) return;
  try { await api('POST', '/api/jobs/' + S.jobId + '/cancel', {}); toast('Останавливаю...'); } catch (e) { toast(e.message, 'err'); }
  refreshJobs();
}

/* ---- очередь заданий ---- */
function startJobsPolling() {
  refreshJobs();
  setInterval(refreshJobs, 2000);
}

async function refreshJobs() {
  try {
    const list = await api('GET', '/api/jobs');
    S.jobs = list || [];
    renderQueue();
    const cur = S.jobs.find(j => j.id === S.jobId);
    const curActive = cur && (cur.status === 'running' || cur.status === 'queued');
    const active = S.jobs.find(j => j.status === 'running' || j.status === 'queued');
    if (!curActive && active) attachJob(active.id);
  } catch (e) {}
}

function renderQueue() {
  const list = S.jobs || [];
  const sig = list.map(j => [j.id, j.status, Math.round((j.progress || 0) * 100), j.queue_pos || 0, j.current_part || 0].join(':')).join('|') + '#' + (S.jobId || '');
  if (sig === S.queueSig) return;
  S.queueSig = sig;
  const box = $('queueList'); box.innerHTML = '';
  const queued = list.filter(j => j.status === 'queued').length;
  $('queueHint').textContent = list.length ? ('всего: ' + list.length + (queued ? (' · в очереди: ' + queued) : '')) : '';
  if (!list.length) { box.appendChild(el('div', 'queue-empty', 'Очередь пуста — выберите книгу и голос и нажмите «Озвучить книгу».')); return; }
  for (const j of list) {
    const row = el('div', 'queue-row' + (j.id === S.jobId ? ' sel' : ''));
    const stName = { queued: 'в очереди' + (j.queue_pos ? ' №' + j.queue_pos : ''), running: 'идёт ' + Math.round((j.progress || 0) * 100) + '%', done: 'готово', error: 'ошибка', cancelled: 'остановлено' }[j.status] || j.status;
    row.innerHTML = '<span class="qstatus ' + j.status + '">' + stName + '</span>' +
      '<span class="qtitle">' + esc(j.book_title || '…') + '</span>' +
      '<span class="hint">' + esc(j.voice_name || '') + '</span>' +
      '<span class="grow"></span>';
    const b = el('button', 'btn ghost small');
    if (j.status === 'queued') {
      b.textContent = 'Удалить'; b.title = 'Убрать задание из очереди';
      b.onclick = (ev) => { ev.stopPropagation(); removeJob(j.id); };
      row.appendChild(b);
    } else if (j.status === 'running') {
      b.className = 'btn danger small'; b.textContent = 'Остановить';
      b.onclick = (ev) => { ev.stopPropagation(); cancelJobById(j.id); };
      row.appendChild(b);
    } else {
      b.textContent = 'Убрать'; b.title = 'Убрать из списка (файлы останутся)';
      b.onclick = (ev) => { ev.stopPropagation(); removeJob(j.id); };
      row.appendChild(b);
    }
    row.onclick = () => selectJob(j.id);
    box.appendChild(row);
  }
}

async function cancelJobById(jid) {
  try { await api('POST', '/api/jobs/' + jid + '/cancel', {}); toast('Останавливаю...'); await refreshJobs(); } catch (e) { toast(e.message, 'err'); }
}

async function removeJob(jid) {
  try {
    await api('DELETE', '/api/jobs/' + jid);
    if (S.jobId === jid) {
      clearInterval(S.jobTimer); S.jobTimer = null;
      S.jobId = null; S.job = null;
      $('progressBox').classList.add('hidden');
      $('jobResult').classList.add('hidden');
      $('logBox').textContent = '';
      $('btnCancel').hidden = true; $('btnStart').disabled = false;
      $('btnOpenOut').hidden = true;
      renderParts();
    }
    toast('Задание убрано', 'ok');
    S.queueSig = '';
    await refreshJobs();
  } catch (e) { toast(e.message, 'err'); }
}

function selectJob(jid) {
  const j = (S.jobs || []).find(x => x.id === jid);
  if (!j) return;
  clearInterval(S.jobTimer); S.jobTimer = null;
  S.jobId = jid; S.job = j;
  const active = (j.status === 'running' || j.status === 'queued');
  $('btnStart').disabled = active;
  $('btnCancel').hidden = !active;
  $('progressBox').classList.remove('hidden');
  renderJob(j); renderParts(); renderQueue();
  const res = $('jobResult');
  if (j.status === 'done') { res.classList.remove('hidden'); res.innerHTML = '<span style="color:var(--ok)">Готово!</span> Файлы: ' + esc(j.out_dir || ''); }
  else if (j.status === 'cancelled') { res.classList.remove('hidden'); res.innerHTML = '<span style="color:var(--warn)">Остановлено.</span>'; }
  else if (j.status === 'error') { res.classList.remove('hidden'); res.innerHTML = '<span style="color:var(--err)">Ошибка:</span> ' + esc(j.error || ''); }
  else res.classList.add('hidden');
  $('btnOpenOut').hidden = !j.out_dir;
  if (active) S.jobTimer = setInterval(pollJob, 700);
}


/* ---- настройки ---- */
const NUM_FIELDS = ['max_part_chars', 'chunk_chars', 'batch_size', 'mp3_bitrate', 'pause_sentence_ms', 'pause_paragraph_ms', 'pause_verse_ms', 'chars_per_sec', 'notes_rate'];
const STR_FIELDS = ['workdir', 'books_dir', 'models_dir', 'model_size', 'device', 'attn', 'dtype', 'whisper_url', 'notes_prefix'];
const BOOL_FIELDS = ['read_titles', 'notes_enabled', 'overwrite'];

function renderSettings() {
  const s = S.settings;
  for (const f of NUM_FIELDS) { const e = $('s_' + f); if (e) e.value = s[f]; }
  for (const f of STR_FIELDS) { const e = $('s_' + f); if (e) e.value = s[f] == null ? '' : s[f]; }
  for (const f of BOOL_FIELDS) { const e = $('s_' + f); if (e) e.checked = !!s[f]; }
  $('chkOverwrite').checked = !!s.overwrite;
  const ms = $('modelSizeSelect'); if (ms) ms.value = s.model_size || '0.6B';
}

$('btnSaveSettings').addEventListener('click', async () => {
  const body = {};
  for (const f of NUM_FIELDS) { const e = $('s_' + f); if (e) body[f] = Number(e.value); }
  for (const f of STR_FIELDS) { const e = $('s_' + f); if (e) body[f] = e.value; }
  for (const f of BOOL_FIELDS) { const e = $('s_' + f); if (e) body[f] = e.checked; }
  try {
    const r = await api('PUT', '/api/settings', body);
    S.settings = r.settings;
    const ms = $('modelSizeSelect'); if (ms) ms.value = S.settings.model_size || '0.6B';
    $('settingsHint').textContent = r.need_restart ? 'Сохранено. Папка моделей / устройство применятся после перезапуска.' : 'Сохранено';
    toast('Настройки сохранены', 'ok');
    S.books = await api('GET', '/api/books');
    renderBooks(S.bookPath);
  } catch (e) { toast('Ошибка: ' + e.message, 'err'); }
});

/* ---- модели ---- */
function renderModels() {
  const box = $('modelsList'); box.innerHTML = '';
  for (const m of S.models) {
    const row = el('div', 'model-row');
    row.innerHTML = '<div class=grow><div class=mname>' + esc(m.label) + '</div><div class=mpurpose>' + esc(m.purpose) + ' · ' + m.size_gb + ' ГБ</div></div>';
    let stClass = 'mstate';
    let stText = 'не скачана';
    if (m.status === 'ready') { stClass += ' ok'; stText = 'скачана'; }
    else if (m.status === 'downloading') { stClass += ' warn'; stText = 'скачивание ' + m.progress + '% (' + m.downloaded_gb + ' ГБ)'; }
    else if (m.error) stText = 'ошибка: ' + String(m.error).slice(0, 60);
    const st = el('div', stClass, esc(stText));
    row.appendChild(st);
    if (m.status === 'missing') {
      const b = el('button', 'btn ghost small', 'Скачать');
      b.onclick = async () => { b.disabled = true; try { await api('POST', '/api/models/download', { key: m.key }); startModelsPolling(); } catch (e) { toast(e.message, 'err'); b.disabled = false; } };
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

async function refreshModels() {
  try { S.models = await api('GET', '/api/models'); renderModels(); } catch (e) {}
}

function startModelsPolling() {
  if (S.modelsTimer) return;
  S.modelsTimer = setInterval(async () => {
    try {
      S.models = await api('GET', '/api/models');
      renderModels();
      if (!S.models.some(m => m.status === 'downloading')) { clearInterval(S.modelsTimer); S.modelsTimer = null; toast('Загрузка моделей завершена', 'ok'); }
    } catch (e) {}
  }, 1500);
}

$('btnUnload').addEventListener('click', async () => {
  try { await api('POST', '/api/engine/unload', {}); toast('Модель выгружена из памяти', 'ok'); refreshEngine(); } catch (e) { toast(e.message, 'err'); }
});

/* ---- быстрый выбор модели ---- */
$('modelSizeSelect').addEventListener('change', async (e) => {
  const v = e.target.value;
  try {
    const r = await api('PUT', '/api/settings', { model_size: v });
    S.settings = r.settings;
    const ss = $('s_model_size'); if (ss) ss.value = v;
    if (v === '1.7B-ru') toast('1.7B + Ru-Stress: ударения работают для русских книг с голосами «по описанию» / «клон»', 'ok');
    else toast('Модель: ' + v, 'ok');
  } catch (err) { toast('Ошибка: ' + err.message, 'err'); }
});

/* ---- словарь ударений ---- */
async function loadStress() {
  try {
    const r = await api('GET', '/api/stress');
    $('stressText').value = r.text || '';
    $('stressHint').textContent = 'слов в словаре: ' + r.count;
  } catch (e) {}
}

$('btnSaveStress').addEventListener('click', async () => {
  try {
    const r = await api('PUT', '/api/stress', { text: $('stressText').value });
    $('stressHint').textContent = 'сохранено, слов: ' + r.count;
    toast('Словарь ударений сохранён (слов: ' + r.count + ')', 'ok');
  } catch (e) { toast('Ошибка: ' + e.message, 'err'); }
});

boot();

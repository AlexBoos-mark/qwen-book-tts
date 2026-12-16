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
function fmtChars(n) { return Math.round(n || 0).toLocaleString(UI_LANG === 'en' ? 'en-US' : 'ru-RU'); }

/* ---- язык интерфейса ---- */
function setLang(lang, save) {
  UI_LANG = (lang === 'en') ? 'en' : 'ru';
  $('langSelect').value = UI_LANG;
  applyI18n();
  if (save) {
    api('PUT', '/api/settings', { ui_lang: UI_LANG }).then((r) => { S.settings = r.settings; }).catch(() => {});
  }
  S.queueSig = '';
  renderEngineChip();
  if (S.bookInfo) renderBookInfo();
  renderParts();
  updateVoiceDesc();
  renderVoices();
  renderModels();
  renderQueue();
  if (S.job) { renderJob(S.job); renderJobResult(S.job); }
  loadSettingsHint();
  loadStressHint();
}

$('langSelect').addEventListener('change', (e) => {
  setLang(e.target.value, true);
  toast(T('lang.changed'), 'ok');
});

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
    UI_LANG = (S.settings.ui_lang === 'en') ? 'en' : 'ru';
    $('langSelect').value = UI_LANG;
    applyI18n();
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
    const active = jobs.find(j => j.status === 'running') || jobs.find(j => j.status === 'queued');
    if (active) { S.jobId = active.id; attachJob(active.id); }
  } catch (e) {
    toast(T('boot.error', { e: e.message }), 'err');
  }
}

function renderEngineChip() {
  const c = $('engineChip');
  const e = S.engine || (S.boot && S.boot.engine) || {};
  if (e.mock) { c.textContent = T('engine.mock'); c.className = 'chip warn'; c.title = ''; return; }
  if (e.loaded) {
    const label = e.label || e.loaded;
    const vram = (e.vram_gb != null) ? T('engine.vram', { v: Number(e.vram_gb).toFixed(1) }) : '';
    c.textContent = '✓ ' + label + vram;
    c.className = 'chip ok';
  } else {
    c.textContent = T('engine.none');
    c.className = 'chip';
  }
  c.title = (e.cuda && e.cuda.name) ? (e.cuda.name + (e.cuda.vram_gb ? (' (' + e.cuda.vram_gb + ' GB)') : '')) : '';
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
  if (!S.books.length) sel.appendChild(new Option(T('books.empty'), ''));
  for (const b of S.books) sel.appendChild(new Option(b.name, b.path));
  if (prev && S.books.some(b => b.path === prev)) sel.value = prev;
  if (sel.value) parseBook(sel.value);
  else { S.bookPath = ''; S.bookInfo = null; $('bookInfo').classList.add('hidden'); $('partsList').innerHTML = ''; }
}

$('bookSelect').addEventListener('change', (e) => parseBook(e.target.value));
$('btnBooksRefresh').addEventListener('click', async () => {
  try { S.books = await api('GET', '/api/books'); renderBooks(); toast(T('books.refreshed'), 'ok'); } catch (e) { toast(T('common.error', { e: e.message }), 'err'); }
});
$('bookUpload').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const fd = new FormData(); fd.append('file', f);
  $('bookHint').textContent = T('books.uploading');
  try {
    const r = await api('POST', '/api/books/upload', fd, true);
    S.books = await api('GET', '/api/books');
    $('bookHint').textContent = '';
    renderBooks(r.path);
    toast(T('books.uploaded'), 'ok');
  } catch (err) { $('bookHint').textContent = ''; toast(T('books.upload_err', { e: err.message }), 'err'); }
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
    $('bookInfo').innerHTML = '<div class=meta>' + T('books.parse_err', { e: esc(e.message) }) + '</div>';
    toast(T('books.parse_err_toast', { e: e.message }), 'err');
  }
}

function renderBookInfo() {
  const i = S.bookInfo; const box = $('bookInfo');
  if (!i) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  let h = '<div class=bt>' + esc(i.title) + '</div>';
  h += '<div class=meta>' + esc(i.author || T('books.author_unknown')) + T('books.meta', { lang: esc(i.lang), chapters: i.chapters.length, parts: i.parts.length }) + (i.notes ? T('books.notes_n', { n: i.notes }) : '') + '</div>';
  h += '<div class=meta>' + T('books.chars_est', { chars: fmtChars(i.total_chars), dur: fmtDur(i.duration_est) }) + '</div>';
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
    let meta = T('books.chars', { n: fmtChars(p.chars) });
    if (p.duration) meta += ' · ' + fmtDur(p.duration);
    else if (p.duration_est) meta += ' · ~' + fmtDur(p.duration_est);
    row.innerHTML = '<span class=pnum>' + String(p.index).padStart(3, '0') + '</span>' +
      '<span class=ptitle>' + esc(p.title) + '</span>' +
      '<span class=pmeta>' + meta + '</span>' +
      '<span class=pstate>' + (st === 'done' ? T('parts.done') : (st === 'running' ? T('parts.running') : '—')) + '</span>';
    if (st === 'done' && jobId) {
      const playing = (playingPart === p.index && playingJobId === jobId);
      if (playing) row.className += ' playing';
      const b = el('button', 'btn ghost pbtn', playing ? '■' : '▶');
      b.title = playing ? T('parts.stop') : T('parts.play');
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
  $('playerTitle').textContent = T('player.playing', { t: title });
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
function voiceTag(v) { return v.kind === 'preset' ? T('voice.kind.preset') : (v.kind === 'design' ? T('voice.kind.design') : T('voice.kind.clone')); }

function renderVoices(keepId) {
  const sel = $('voiceSelect');
  const cur = keepId || sel.value || (S.voices[0] && S.voices[0].id) || '';
  sel.innerHTML = '';
  const gp = document.createElement('optgroup'); gp.label = T('voice.group.presets');
  const gc = document.createElement('optgroup'); gc.label = T('voice.group.custom');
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
    else if (v.kind === 'design') dtext = T('voice.desc.prompt', { s: v.instruct || '' });
    else dtext = T('voice.desc.reftext', { s: v.ref_text || '—' });
    let h = '<div class=vname>' + esc(v.name) + '</div>';
    h += '<div class=vdesc>' + esc(dtext) + '</div>';
    h += '<div class=vrow><span class="vtag ' + v.kind + '">' + voiceTag(v) + '</span>';
    if (v.kind === 'preset' && v.native) h += '<span class=hint>' + esc(v.native) + '</span>';
    h += '<span class=grow></span>';
    h += '<button class="btn ghost small" data-act=preview>▶</button>';
    if (!v.builtin) h += '<button class="btn ghost small" data-act=delete title="' + esc(T('voice.delete.title')) + '">✕</button>';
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
    if (v.kind === 'preset') t = T('voice.desc.preset', { spk: v.speaker + (v.native ? (' (' + v.native + ')') : '') });
    else if (v.kind === 'design') t = T('voice.desc.design', { s: v.instruct || '' });
    else t = T('voice.desc.clone') + (v.x_vector_only ? T('voice.desc.clone.xvec') : '');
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
      if (!confirm(T('voice.confirm_del'))) return;
      try { await api('DELETE', '/api/voices/' + encodeURIComponent(id)); S.voices = await api('GET', '/api/voices'); renderVoices(); toast(T('voice.deleted'), 'ok'); }
      catch (err) { toast(T('common.error', { e: err.message }), 'err'); }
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
  if (S.previewBusy) { toast(T('preview.busy')); return; }
  S.previewBusy = true;
  const old = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  try {
    const r = await fetch('/api/voices/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voice_id: voiceId, language: S.lang || 'Russian' }) });
    if (!r.ok) { let d = 'HTTP ' + r.status; try { const j = await r.json(); d = j.detail || d; } catch (e) {} throw new Error(d); }
    const blob = await r.blob();
    playBlob(blob, $('previewAudio'));
    $('previewAudio').hidden = false;
  } catch (e) { toast(T('preview.err', { e: e.message }), 'err'); }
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
  if (!body.instruct) return toast(T('design.need_instruct'), 'err');
  if (!body.text) return toast(T('design.need_text'), 'err');
  $('btnDesign').disabled = true;
  $('designStatus').textContent = T('design.busy');
  try {
    const v = await api('POST', '/api/voices/design', body);
    S.voices = await api('GET', '/api/voices');
    renderVoices(v.id);
    $('designStatus').textContent = T('design.created', { name: v.name });
    toast(T('design.created_toast'), 'ok');
  } catch (e) { $('designStatus').textContent = ''; toast(T('common.error', { e: e.message }), 'err'); }
  $('btnDesign').disabled = false;
});

$('btnTranscribe').addEventListener('click', async () => {
  const f = $('cloneFile').files[0];
  if (!f) return toast(T('clone.need_file'), 'err');
  const fd = new FormData();
  fd.append('file', f);
  fd.append('language', $('cloneLang').value === 'English' ? 'en' : 'ru');
  $('btnTranscribe').disabled = true; $('cloneStatus').textContent = T('clone.transcribing');
  try {
    const r = await api('POST', '/api/voices/transcribe', fd, true);
    $('cloneText').value = r.text || '';
    $('cloneStatus').textContent = T('clone.transcribed');
  } catch (e) { $('cloneStatus').textContent = ''; toast(T('clone.whisper_err', { e: e.message }), 'err'); }
  $('btnTranscribe').disabled = false;
});

$('btnClone').addEventListener('click', async () => {
  const f = $('cloneFile').files[0];
  if (!f) return toast(T('clone.need_file'), 'err');
  const fd = new FormData();
  fd.append('file', f);
  fd.append('name', $('cloneName').value.trim());
  fd.append('ref_text', $('cloneText').value.trim());
  fd.append('language', $('cloneLang').value);
  $('btnClone').disabled = true; $('cloneStatus').textContent = T('clone.saving');
  try {
    const v = await api('POST', '/api/voices/clone', fd, true);
    S.voices = await api('GET', '/api/voices');
    renderVoices(v.id);
    $('cloneStatus').textContent = T('clone.saved', { name: v.name });
    toast(T('clone.saved_toast'), 'ok');
  } catch (e) { $('cloneStatus').textContent = ''; toast(T('common.error', { e: e.message }), 'err'); }
  $('btnClone').disabled = false;
});
/* ---- задания ---- */
$('btnStart').addEventListener('click', startJob);
$('btnCancel').addEventListener('click', cancelJob);
$('btnOpenOut').addEventListener('click', () => { if (S.job && S.job.out_dir) api('POST', '/api/open', { path: S.job.out_dir }).catch(e => toast(T('common.error', { e: e.message }), 'err')); });

async function startJob() {
  if (!S.bookPath) return toast(T('job.need_book'), 'err');
  const voiceId = $('voiceSelect').value;
  if (!voiceId) return toast(T('job.need_voice'), 'err');
  stopPlayback();
  try {
    const job = await api('POST', '/api/jobs', { book_path: S.bookPath, voice_id: voiceId, overwrite: $('chkOverwrite').checked });
    S.queueSig = '';
    await refreshJobs();
    const cur = (S.jobs || []).find(j => j.id === job.id);
    if (cur && cur.status === 'queued' && cur.queue_pos) toast(T('job.queued', { n: cur.queue_pos }), 'ok');
    else toast(T('job.started'), 'ok');
    const running = (S.jobs || []).find(j => j.status === 'running');
    attachJob(running ? running.id : job.id);
  } catch (e) { toast(T('job.start_err', { e: e.message }), 'err'); }
}

function attachJob(id) {
  S.jobId = id;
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
    $('btnCancel').hidden = !(j.status === 'running' || j.status === 'queued');
    if (j.status !== 'running' && j.status !== 'queued') finishJob(j);
  } catch (e) { /* временные ошибки сети игнорируем */ }
}

function renderJob(j) {
  $('progressBar').style.width = (Math.round((j.progress || 0) * 1000) / 10) + '%';
  const stName = (j.status === 'running') ? T('job.st.running') : (j.status === 'done' ? T('job.st.done') : (j.status === 'error' ? T('job.st.error') : (j.status === 'cancelled' ? T('job.st.cancelled') : T('job.st.queued'))));
  let txt = T('job.progress', { st: stName, done: fmtChars(j.done_chars), total: fmtChars(j.total_chars) });
  if (j.current_part) txt += T('job.part_n', { n: j.current_part });
  $('progressText').textContent = txt;
  let eta = '';
  if (j.eta_s != null) {
    eta = T('job.eta', { dur: fmtDur(j.eta_s) }) + (j.speed_cps ? (' · ' + T('job.speed', { cps: j.speed_cps })) : '');
  }
  $('progressEta').textContent = eta;
  const box = $('logBox');
  box.textContent = (j.log || []).join(String.fromCharCode(10));
  box.scrollTop = box.scrollHeight;
}

function renderJobResult(j) {
  const res = $('jobResult');
  if (!j) { res.classList.add('hidden'); return; }
  if (j.status === 'done') { res.classList.remove('hidden'); res.innerHTML = T('job.done_html', { dir: esc(j.out_dir || '') }); }
  else if (j.status === 'cancelled') { res.classList.remove('hidden'); res.innerHTML = (j.id === S.jobId) ? T('job.cancelled_html') : T('job.cancelled_html_short'); }
  else if (j.status === 'error') { res.classList.remove('hidden'); res.innerHTML = T('job.error_html', { e: esc(j.error || '') }); }
  else res.classList.add('hidden');
}

function finishJob(j) {
  clearInterval(S.jobTimer); S.jobTimer = null;
  $('btnCancel').hidden = true;
  renderJobResult(j);
  if (j.id === S.jobId) {
    if (j.status === 'done') toast(T('job.done_toast'), 'ok');
    else if (j.status === 'cancelled') toast(T('job.cancelled_toast'), 'ok');
    else toast(T('job.error_toast', { e: j.error || '' }), 'err');
  }
  $('btnOpenOut').hidden = !j.out_dir;
  if (j.parts && j.parts.length) { S.job = j; renderParts(); }
  refreshEngine();
  S.queueSig = '';
  refreshJobs();
}

async function cancelJob() {
  if (!S.jobId) return;
  try { await api('POST', '/api/jobs/' + S.jobId + '/cancel', {}); toast(T('job.cancelling')); } catch (e) { toast(T('common.error', { e: e.message }), 'err'); }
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
    const running = S.jobs.find(j => j.status === 'running');
    const cur = S.jobs.find(j => j.id === S.jobId);
    const curActive = cur && (cur.status === 'running' || cur.status === 'queued');
    if (!cur) {
      const active = running || S.jobs.find(j => j.status === 'queued');
      if (active) attachJob(active.id);
    } else if (!curActive) {
      const active = running || S.jobs.find(j => j.status === 'queued');
      if (active) attachJob(active.id);
    }
  } catch (e) {}
}

function renderQueue() {
  const list = S.jobs || [];
  const sig = UI_LANG + '|' + list.map(j => [j.id, j.status, Math.round((j.progress || 0) * 100), j.queue_pos || 0, j.current_part || 0].join(':')).join('|') + '#' + (S.jobId || '');
  if (sig === S.queueSig) return;
  S.queueSig = sig;
  const box = $('queueList'); box.innerHTML = '';
  const queued = list.filter(j => j.status === 'queued').length;
  $('queueHint').textContent = list.length ? (T('queue.total', { n: list.length }) + (queued ? (' · ' + T('queue.queued_n', { n: queued })) : '')) : '';
  if (!list.length) { box.appendChild(el('div', 'queue-empty', esc(T('queue.empty')))); return; }
  for (const j of list) {
    const row = el('div', 'queue-row' + (j.id === S.jobId ? ' sel' : ''));
    let stName = j.status;
    if (j.status === 'queued') stName = j.queue_pos ? T('queue.st.queued', { n: j.queue_pos }) : T('queue.st.queued_n');
    else if (j.status === 'running') stName = T('queue.st.running', { p: Math.round((j.progress || 0) * 100) });
    else if (j.status === 'done') stName = T('queue.st.done');
    else if (j.status === 'error') stName = T('queue.st.error');
    else if (j.status === 'cancelled') stName = T('queue.st.cancelled');
    row.innerHTML = '<span class="qstatus ' + j.status + '">' + esc(stName) + '</span>' +
      '<span class="qtitle">' + esc(j.book_title || '…') + '</span>' +
      '<span class="hint">' + esc(j.voice_name || '') + '</span>' +
      '<span class="grow"></span>';
    const b = el('button', 'btn ghost small');
    if (j.status === 'queued') {
      b.textContent = T('queue.btn.remove'); b.title = T('queue.btn.remove.title');
      b.onclick = (ev) => { ev.stopPropagation(); removeJob(j.id); };
      row.appendChild(b);
    } else if (j.status === 'running') {
      b.className = 'btn danger small'; b.textContent = T('queue.btn.stop');
      b.onclick = (ev) => { ev.stopPropagation(); cancelJobById(j.id); };
      row.appendChild(b);
    } else {
      b.textContent = T('queue.btn.dismiss'); b.title = T('queue.btn.dismiss.title');
      b.onclick = (ev) => { ev.stopPropagation(); removeJob(j.id); };
      row.appendChild(b);
    }
    row.onclick = () => selectJob(j.id);
    box.appendChild(row);
  }
}

async function cancelJobById(jid) {
  try { await api('POST', '/api/jobs/' + jid + '/cancel', {}); toast(T('job.cancelling')); await refreshJobs(); } catch (e) { toast(T('common.error', { e: e.message }), 'err'); }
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
      $('btnCancel').hidden = true;
      $('btnOpenOut').hidden = true;
      renderParts();
    }
    toast(T('queue.removed'), 'ok');
    S.queueSig = '';
    await refreshJobs();
  } catch (e) { toast(T('common.error', { e: e.message }), 'err'); }
}

function selectJob(jid) {
  const j = (S.jobs || []).find(x => x.id === jid);
  if (!j) return;
  clearInterval(S.jobTimer); S.jobTimer = null;
  S.jobId = jid; S.job = j;
  const active = (j.status === 'running' || j.status === 'queued');
  $('btnCancel').hidden = !active;
  $('progressBox').classList.remove('hidden');
  renderJob(j); renderParts(); renderQueue();
  renderJobResult(j);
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

function loadSettingsHint() { $('settingsHint').textContent = ''; }

$('btnSaveSettings').addEventListener('click', async () => {
  const body = {};
  for (const f of NUM_FIELDS) { const e = $('s_' + f); if (e) body[f] = Number(e.value); }
  for (const f of STR_FIELDS) { const e = $('s_' + f); if (e) body[f] = e.value; }
  for (const f of BOOL_FIELDS) { const e = $('s_' + f); if (e) body[f] = e.checked; }
  try {
    const r = await api('PUT', '/api/settings', body);
    S.settings = r.settings;
    const ms = $('modelSizeSelect'); if (ms) ms.value = S.settings.model_size || '0.6B';
    $('settingsHint').textContent = r.need_restart ? T('settings.saved_restart') : T('settings.saved');
    toast(T('settings.saved_toast'), 'ok');
    S.books = await api('GET', '/api/books');
    renderBooks(S.bookPath);
  } catch (e) { toast(T('common.error', { e: e.message }), 'err'); }
});

/* ---- модели ---- */
function renderModels() {
  const box = $('modelsList'); box.innerHTML = '';
  for (const m of S.models) {
    const row = el('div', 'model-row');
    row.innerHTML = '<div class=grow><div class=mname>' + esc(m.label) + '</div><div class=mpurpose>' + esc(m.purpose) + ' · ' + esc(T('models.gb', { size: m.size_gb })) + '</div></div>';
    let stClass = 'mstate';
    let stText = T('models.missing');
    if (m.status === 'ready') { stClass += ' ok'; stText = T('models.ready'); }
    else if (m.status === 'downloading') { stClass += ' warn'; stText = T('models.downloading', { p: m.progress, gb: m.downloaded_gb }); }
    else if (m.error) stText = T('models.error', { e: String(m.error).slice(0, 60) });
    const st = el('div', stClass, esc(stText));
    row.appendChild(st);
    if (m.status === 'missing') {
      const b = el('button', 'btn ghost small', T('models.download'));
      b.onclick = async () => { b.disabled = true; try { await api('POST', '/api/models/download', { key: m.key }); startModelsPolling(); } catch (e) { toast(T('common.error', { e: e.message }), 'err'); b.disabled = false; } };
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
      if (!S.models.some(m => m.status === 'downloading')) { clearInterval(S.modelsTimer); S.modelsTimer = null; toast(T('models.download_done'), 'ok'); }
    } catch (e) {}
  }, 1500);
}

$('btnUnload').addEventListener('click', async () => {
  try { await api('POST', '/api/engine/unload', {}); toast(T('models.unloaded'), 'ok'); refreshEngine(); } catch (e) { toast(T('common.error', { e: e.message }), 'err'); }
});

/* ---- быстрый выбор модели ---- */
$('modelSizeSelect').addEventListener('change', async (e) => {
  const v = e.target.value;
  try {
    const r = await api('PUT', '/api/settings', { model_size: v });
    S.settings = r.settings;
    const ss = $('s_model_size'); if (ss) ss.value = v;
    if (v === '1.7B-ru') toast(T('model.ru_hint'), 'ok');
    else toast(T('model.changed', { v: v }), 'ok');
  } catch (err) { toast(T('common.error', { e: err.message }), 'err'); }
});

/* ---- словарь ударений ---- */
async function loadStress() {
  try {
    const r = await api('GET', '/api/stress');
    $('stressText').value = r.text || '';
    $('stressHint').textContent = T('stress.count', { n: r.count });
  } catch (e) {}
}

function loadStressHint() {
  const t = $('stressHint').textContent || '';
  const m = t.match(/(\d+)/);
  if (m) $('stressHint').textContent = T('stress.count', { n: m[1] });
}

$('btnSaveStress').addEventListener('click', async () => {
  try {
    const r = await api('PUT', '/api/stress', { text: $('stressText').value });
    $('stressHint').textContent = T('stress.saved', { n: r.count });
    toast(T('stress.saved_toast', { n: r.count }), 'ok');
  } catch (e) { toast(T('common.error', { e: e.message }), 'err'); }
});

boot();

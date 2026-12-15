# -*- coding: utf-8 -*-
'''FastAPI-приложение: REST API для интерфейса.'''
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from engine import audio, fb2, textproc, whisper
from engine.jobs import JobManager
from engine.tts import MODEL_LABELS, MODEL_SPECS, TOKENIZER_REPO, create_engine
from engine.voices import VoiceStore
from server import settings as st

APP_DIR = st.APP_DIR
WEB_DIR = APP_DIR / 'web'

RU_PREVIEW = 'Зимний вечер опустился на город. Снег тихо падал на крыши домов, и в окнах зажигались тёплые огни.'
EN_PREVIEW = 'The winter evening fell over the city. Snow fell softly on the rooftops, and warm lights appeared in the windows.'


class Runtime:
    def __init__(self, mock: bool = False):
        self.mock = mock
        self.settings = st.load()
        os.environ.setdefault('HF_HOME', self.settings['models_dir'])
        os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
        self.logs = []
        self._log_lock = threading.Lock()
        for k in ('workdir', 'models_dir', 'books_dir', 'voices_dir'):
            Path(self.settings[k]).mkdir(parents=True, exist_ok=True)
        self.voices = VoiceStore(self.settings['voices_dir'])
        self.engine = create_engine(
            mock, self.settings['models_dir'],
            device=self.settings.get('device', 'cuda'),
            attn=self.settings.get('attn', 'sdpa'),
            dtype=self.settings.get('dtype', 'auto'),
            log=self.log,
        )
        self.downloads = {}
        self.jobs = JobManager(self)

    def log(self, s):
        line = time.strftime('%H:%M:%S') + '  ' + str(s)
        with self._log_lock:
            self.logs.append(line)
            if len(self.logs) > 300:
                del self.logs[:100]
        print('[engine] ' + str(s), flush=True)


# --------------------------------------------------------------------- модели
def _hf_model_dir(models_dir: str, repo: str) -> Path:
    return Path(models_dir) / 'hub' / ('models--' + repo.replace('/', '--'))


def _model_ready(models_dir: str, repo: str) -> bool:
    snaps = _hf_model_dir(models_dir, repo) / 'snapshots'
    if not snaps.exists():
        return False
    try:
        for snap in snaps.iterdir():
            if (snap / 'model.safetensors').exists() or any(snap.glob('*.safetensors')):
                return True
    except Exception:
        pass
    return False


def _dir_size(p: Path) -> int:
    total = 0
    try:
        for f in p.rglob('*'):
            try:
                if f.is_file():
                    total += f.stat().st_size
            except OSError:
                pass
    except Exception:
        pass
    return total


def model_status_list(rt: Runtime) -> list:
    out = []
    for spec in MODEL_SPECS:
        d = _hf_model_dir(rt.settings['models_dir'], spec['repo'])
        size = _dir_size(d)
        ready = _model_ready(rt.settings['models_dir'], spec['repo'])
        dl = rt.downloads.get(spec['key']) or {}
        running = bool(dl.get('running'))
        pct = 100 if ready else (0 if not spec['size_gb'] else int(min(99, 100.0 * (size / 1e9) / spec['size_gb'])))
        out.append({
            'key': spec['key'], 'repo': spec['repo'], 'label': spec['label'],
            'size_gb': spec['size_gb'], 'purpose': spec['purpose'],
            'status': 'ready' if ready else ('downloading' if running else 'missing'),
            'downloaded_gb': round(size / 1e9, 2), 'progress': pct, 'error': dl.get('error', ''),
        })
    return out


def start_download(rt: Runtime, key: str):
    spec = next((s for s in MODEL_SPECS if s['key'] == key), None)
    if spec is None:
        raise HTTPException(404, 'Неизвестная модель: ' + str(key))
    if (rt.downloads.get(key) or {}).get('running'):
        return
    rt.downloads[key] = {'running': True, 'error': ''}

    def work():
        try:
            from huggingface_hub import snapshot_download
            rt.log('Скачиваю модель: ' + spec['repo'])
            snapshot_download(repo_id=spec['repo'])
            try:
                snapshot_download(repo_id=TOKENIZER_REPO)
            except Exception:
                pass
            rt.downloads[key] = {'running': False, 'error': ''}
            rt.log('Модель скачана: ' + spec['repo'])
        except Exception as e:
            rt.downloads[key] = {'running': False, 'error': str(e)}
            rt.log('Ошибка скачивания ' + spec['repo'] + ': ' + str(e))

    threading.Thread(target=work, daemon=True).start()


# ------------------------------------------------------------------- утилиты
def voice_list(rt: Runtime) -> list:
    out = []
    for v in rt.voices.list():
        vv = dict(v)
        rp = rt.voices.ref_path(v)
        vv['has_ref'] = bool(rp and Path(rp).exists())
        out.append(vv)
    return out


def list_books(rt: Runtime) -> list:
    out = []
    d = Path(rt.settings['books_dir'])
    if d.exists():
        for f in sorted(d.glob('*.fb2'), key=lambda x: -x.stat().st_mtime):
            out.append({'name': f.name, 'path': str(f), 'size': f.stat().st_size})
    return out


def _tmp_dir(rt: Runtime) -> Path:
    d = Path(rt.settings['voices_dir']) / '_tmp'
    d.mkdir(parents=True, exist_ok=True)
    return d


def _voice_abs(rt: Runtime, voice: dict) -> dict:
    v = dict(voice)
    v['_ref_abs'] = str(rt.voices.ref_path(voice)) if voice.get('ref_audio') else ''
    return v


def engine_info(rt: Runtime) -> dict:
    e = rt.engine
    loaded = getattr(e, 'loaded', None)
    label = MODEL_LABELS.get(loaded, loaded or '')
    vram = None
    if not e.is_mock:
        try:
            import torch
            if torch.cuda.is_available():
                vram = round(torch.cuda.memory_allocated() / 1e9, 2)
        except Exception:
            vram = None
    busy = any(j.status in ('running', 'queued') for j in rt.jobs.jobs.values())
    return {'mock': bool(e.is_mock), 'loaded': loaded, 'label': label, 'vram_gb': vram,
            'busy': busy, 'cuda': _cuda_info()}


def create_app(mock: bool = False) -> FastAPI:
    rt = Runtime(mock=mock)
    app = FastAPI(title='Qwen Book TTS', docs_url=None, redoc_url=None)
    app.state.rt = rt

    @app.get('/')
    def index():
        return FileResponse(str(WEB_DIR / 'index.html'))

    @app.get('/api/bootstrap')
    def bootstrap():
        return {
            'settings': rt.settings, 'voices': voice_list(rt), 'models': model_status_list(rt),
            'books': list_books(rt), 'jobs': rt.jobs.list(),
            'engine': engine_info(rt),
            'app_dir': str(APP_DIR),
        }

    @app.get('/api/engine')
    def get_engine():
        return engine_info(rt)

    @app.get('/api/stress')
    def get_stress():
        return {'text': textproc.stress_file_text(), 'count': textproc.stress_count()}

    @app.put('/api/stress')
    def put_stress(body: dict):
        text = (body or {}).get('text') or ''
        cnt = len(textproc.parse_stress_text(text))
        try:
            textproc.STRESS_PATH.write_text(text, encoding='utf-8')
        except Exception as e:
            raise HTTPException(500, 'Не удалось сохранить словарь: ' + str(e))
        return {'ok': True, 'count': cnt}

    @app.put('/api/settings')
    def put_settings(body: dict):
        old = dict(rt.settings)
        cur = st.save(body or {})
        rt.settings.update(cur)
        for k in ('workdir', 'books_dir'):
            try:
                Path(cur[k]).mkdir(parents=True, exist_ok=True)
            except Exception:
                pass
        need_restart = any(old.get(k) != cur.get(k) for k in ('models_dir', 'device', 'attn', 'dtype'))
        return {'settings': cur, 'need_restart': need_restart}

    # --------------------------------------------------------------------- книги
    @app.get('/api/books')
    def books():
        return list_books(rt)

    @app.post('/api/books/parse')
    def book_parse(body: dict):
        path = (body or {}).get('path') or ''
        if not path or not Path(path).exists():
            raise HTTPException(400, 'Файл не найден: ' + str(path))
        try:
            book = fb2.parse_fb2(path)
        except Exception as e:
            raise HTTPException(400, 'Не удалось разобрать FB2: ' + str(e))
        parts = fb2.split_parts(book, int(rt.settings.get('max_part_chars', 15000)))
        cps = float(rt.settings.get('chars_per_sec', 14.0))
        return {
            'path': path, 'title': book.title, 'author': book.author, 'lang': book.lang,
            'qwen_lang': book.qwen_lang, 'annotation': (book.annotation or '')[:400],
            'notes': len(book.notes), 'total_chars': book.chars,
            'chapters': [{'index': i + 1, 'title': c.title, 'chars': c.chars} for i, c in enumerate(book.chapters)],
            'parts': [{'index': p.index, 'title': p.title, 'chars': p.chars,
                       'duration_est': int(p.chars / cps)} for p in parts],
            'duration_est': int(book.chars / cps),
        }

    @app.post('/api/books/upload')
    async def book_upload(file: UploadFile = File(...)):
        name = os.path.basename(file.filename or 'book.fb2')
        if not name.lower().endswith('.fb2'):
            name = name + '.fb2'
        dst = Path(rt.settings['books_dir']) / name
        with open(dst, 'wb') as f:
            while True:
                chunk = await file.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
        return {'path': str(dst), 'name': name}

    # -------------------------------------------------------------------- голоса
    @app.get('/api/voices')
    def voices():
        return voice_list(rt)

    @app.post('/api/voices/design')
    def voice_design(body: dict):
        name = (body.get('name') or '').strip() or 'Голос по описанию'
        instruct = (body.get('instruct') or '').strip()
        text = (body.get('text') or '').strip()
        language = body.get('language') or 'Russian'
        if not instruct:
            raise HTTPException(400, 'Опишите голос')
        if not text:
            raise HTTPException(400, 'Нужен текст-образец')
        if language not in ('Russian', 'English'):
            raise HTTPException(400, 'Язык: Russian или English')
        try:
            wav, sr = rt.engine.design_voice(instruct, text, language)
        except Exception as e:
            raise HTTPException(500, 'Не удалось сгенерировать голос: ' + str(e))
        import soundfile as sf
        tmp = _tmp_dir(rt) / ('design_' + uuid.uuid4().hex[:8] + '.wav')
        sf.write(str(tmp), np.asarray(wav, dtype=np.float32), int(sr))
        lang_code = 'en' if language == 'English' else 'ru'
        v = rt.voices.add_design(name, instruct, str(tmp), text, lang_code)
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
        return v

    @app.post('/api/voices/clone')
    async def voice_clone(file: UploadFile = File(...), name: str = Form(''), ref_text: str = Form(''),
                          language: str = Form('Russian'), x_vector_only: str = Form('')):
        td = _tmp_dir(rt)
        src = td / (uuid.uuid4().hex[:8] + '_' + os.path.basename(file.filename or 'ref'))
        src.write_bytes(await file.read())
        wav = td / (uuid.uuid4().hex[:8] + '.wav')
        ok = audio.convert_to_wav(str(src), str(wav))
        try:
            src.unlink(missing_ok=True)
        except Exception:
            pass
        if not ok:
            raise HTTPException(400, 'Не удалось конвертировать аудио (проверьте ffmpeg)')
        dur = audio.audio_duration(str(wav))
        if dur < 1.5:
            raise HTTPException(400, 'Слишком короткий образец (нужно от 3 секунд)')
        xv = str(x_vector_only).lower() in ('1', 'true', 'yes', 'on') or not (ref_text or '').strip()
        lang_code = 'en' if language == 'English' else 'ru'
        v = rt.voices.add_clone(name.strip() or 'Мой голос', str(wav), ref_text.strip(), xv, lang_code)
        try:
            wav.unlink(missing_ok=True)
        except Exception:
            pass
        return v

    @app.post('/api/voices/transcribe')
    async def voice_transcribe(file: UploadFile = File(...), language: str = Form('')):
        td = _tmp_dir(rt)
        src = td / (uuid.uuid4().hex[:8] + '_' + os.path.basename(file.filename or 'ref'))
        src.write_bytes(await file.read())
        wav = td / (uuid.uuid4().hex[:8] + '.wav')
        ok = audio.convert_to_wav(str(src), str(wav))
        try:
            src.unlink(missing_ok=True)
        except Exception:
            pass
        if not ok:
            raise HTTPException(400, 'Не удалось конвертировать аудио')
        try:
            text = whisper.transcribe(str(wav), rt.settings.get('whisper_url', ''), language=(language or None))
        except Exception as e:
            raise HTTPException(500, 'Whisper недоступен: ' + str(e))
        finally:
            try:
                wav.unlink(missing_ok=True)
            except Exception:
                pass
        return {'text': text}

    @app.post('/api/voices/preview')
    def voice_preview(body: dict):
        vid = (body or {}).get('voice_id')
        voice = rt.voices.get(vid)
        if voice is None:
            raise HTTPException(404, 'Голос не найден')
        language = body.get('language') or 'Russian'
        text = (body.get('text') or '').strip() or (EN_PREVIEW if language == 'English' else RU_PREVIEW)
        ms = rt.settings.get('model_size', '0.6B')
        if ms == '1.7B-ru' and language == 'Russian' and voice.get('kind') != 'preset':
            text = textproc.apply_stress(text)
        try:
            wavs, sr = rt.engine.synthesize([text], language, _voice_abs(rt, voice), model_size=ms)
        except Exception as e:
            raise HTTPException(500, 'Ошибка синтеза: ' + str(e))
        mp3 = audio.encode_mp3_bytes(np.asarray(wavs[0], dtype=np.float32), int(sr),
                                     int(rt.settings.get('mp3_bitrate', 96)))
        return Response(content=mp3, media_type='audio/mpeg')

    @app.get('/api/voices/{vid}/ref.wav')
    def voice_ref(vid: str):
        voice = rt.voices.get(vid)
        if voice is None:
            raise HTTPException(404, 'Голос не найден')
        rp = rt.voices.ref_path(voice)
        if not rp or not Path(rp).exists():
            raise HTTPException(404, 'У голоса нет образца')
        return FileResponse(str(rp), media_type='audio/wav')

    @app.delete('/api/voices/{vid}')
    def voice_delete(vid: str):
        v = rt.voices.get(vid)
        if v is None:
            raise HTTPException(404, 'Голос не найден')
        if v.get('builtin'):
            raise HTTPException(400, 'Встроенный голос удалить нельзя')
        rt.voices.delete(vid)
        return {'ok': True}

    # -------------------------------------------------------------------- задания
    @app.post('/api/jobs')
    def job_create(body: dict):
        body = body or {}
        book_path = body.get('book_path')
        voice_id = body.get('voice_id')
        if not book_path or not Path(book_path).exists():
            raise HTTPException(400, 'Книга не найдена')
        voice = rt.voices.get(voice_id)
        if not voice_id or voice is None:
            raise HTTPException(400, 'Голос не найден')
        try:
            title = fb2.parse_fb2(book_path).title
        except Exception:
            title = Path(book_path).stem
        job = rt.jobs.submit({'book_path': book_path, 'voice_id': voice_id, 'parts': body.get('parts')})
        job.book_title = title
        job.voice_name = voice.get('name', '')
        if 'overwrite' in body:
            job.settings_snapshot['overwrite'] = bool(body.get('overwrite'))
        return job.to_dict()

    @app.get('/api/jobs')
    def job_list():
        return rt.jobs.list()

    @app.get('/api/jobs/{jid}')
    def job_get(jid: str):
        j = rt.jobs.get(jid)
        if j is None:
            raise HTTPException(404, 'Задание не найдено')
        return j.to_dict()

    @app.delete('/api/jobs/{jid}')
    def job_delete(jid: str):
        ok, msg = rt.jobs.remove(jid)
        if not ok:
            raise HTTPException(404 if msg == 'Задание не найдено' else 409, msg)
        return {'ok': True}

    @app.post('/api/jobs/{jid}/cancel')
    def job_cancel(jid: str):
        ok = rt.jobs.cancel(jid)
        j = rt.jobs.get(jid)
        if j is None:
            raise HTTPException(404, 'Задание не найдено')
        return {'ok': ok, 'job': j.to_dict()}

    @app.get('/api/jobs/{jid}/audio/{index}')
    def job_audio(jid: str, index: int):
        j = rt.jobs.get(jid)
        if j is None:
            raise HTTPException(404, 'Задание не найдено')
        p = next((x for x in j.parts if int(x['index']) == int(index)), None)
        if not p:
            raise HTTPException(404, 'Часть не найдена')
        fp = Path(j.out_dir) / p['file']
        if not fp.exists():
            raise HTTPException(404, 'Файл ещё не готов')
        return FileResponse(str(fp), media_type='audio/mpeg', filename=p['file'])

    # --------------------------------------------------------------------- модели
    @app.get('/api/models')
    def models():
        return model_status_list(rt)

    @app.post('/api/models/download')
    def models_download(body: dict):
        key = (body or {}).get('key')
        start_download(rt, key)
        return {'ok': True, 'models': model_status_list(rt)}

    @app.post('/api/engine/unload')
    def engine_unload():
        busy = any(j.status in ('running', 'queued') for j in rt.jobs.jobs.values())
        if busy:
            raise HTTPException(409, 'Идёт озвучка — нельзя выгрузить модель')
        rt.engine.unload()
        return {'ok': True, 'engine': {'mock': bool(rt.engine.is_mock), 'loaded': getattr(rt.engine, 'loaded', None)}}

    # --------------------------------------------------------------------- прочее
    @app.post('/api/open')
    def open_path(body: dict):
        path = (body or {}).get('path') or ''
        p = Path(path)
        if not p.exists():
            raise HTTPException(404, 'Не найдено: ' + str(path))
        try:
            if os.name == 'nt':
                os.startfile(str(p))  # type: ignore
            elif sys.platform == 'darwin':
                subprocess.Popen(['open', str(p)])
            else:
                subprocess.Popen(['xdg-open', str(p)])
        except Exception as e:
            raise HTTPException(500, str(e))
        return {'ok': True}

    @app.get('/api/log')
    def get_log():
        with rt._log_lock:
            return {'log': list(rt.logs)}

    if WEB_DIR.exists():
        app.mount('/static', StaticFiles(directory=str(WEB_DIR)), name='static')
    return app


def _cuda_info() -> dict:
    try:
        import torch
        if torch.cuda.is_available():
            return {'available': True, 'name': torch.cuda.get_device_name(0),
                    'vram_gb': round(torch.cuda.get_device_properties(0).total_memory / 1e9, 1),
                    'torch': torch.__version__}
        return {'available': False, 'torch': torch.__version__}
    except Exception as e:
        return {'available': False, 'error': str(e)}

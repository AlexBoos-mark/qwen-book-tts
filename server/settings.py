# -*- coding: utf-8 -*-
'''Настройки приложения (settings.json в корне проекта).'''
from __future__ import annotations

import json
import os
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
SETTINGS_FILE = Path(os.environ.get('QB_TTS_SETTINGS') or (APP_DIR / 'settings.json'))

DEFAULTS = {
    'workdir': str(APP_DIR / 'output'),
    'models_dir': str(APP_DIR / 'models'),
    'books_dir': str(APP_DIR / 'books'),
    'voices_dir': str(APP_DIR / 'voices'),
    'model_size': '0.6B',
    'max_part_chars': 15000,
    'chunk_chars': 300,
    'batch_size': 4,
    'pause_sentence_ms': 220,
    'pause_paragraph_ms': 650,
    'pause_verse_ms': 500,
    'mp3_bitrate': 96,
    'chars_per_sec': 14.0,
    'read_titles': True,
    'notes_enabled': True,
    'notes_rate': 1.1,
    'notes_prefix': 'Примечание!',
    'overwrite': False,
    'device': 'cuda',
    'attn': 'sdpa',
    'dtype': 'auto',
    'whisper_url': 'http://127.0.0.1:10300',
    'ui_lang': 'ru',
}


def load() -> dict:
    data = dict(DEFAULTS)
    try:
        if SETTINGS_FILE.exists():
            saved = json.loads(SETTINGS_FILE.read_text(encoding='utf-8'))
            if isinstance(saved, dict):
                for k, v in saved.items():
                    if k in DEFAULTS:
                        data[k] = v
    except Exception:
        pass
    return data


def save(data: dict) -> dict:
    cur = load()
    for k, v in (data or {}).items():
        if k in DEFAULTS:
            cur[k] = v
    SETTINGS_FILE.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding='utf-8')
    return cur

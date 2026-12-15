# -*- coding: utf-8 -*-
'''Хранилище голосов: встроенные пресеты CustomVoice + пользовательские (design / clone).'''
from __future__ import annotations

import json
import re
import shutil
import time
import uuid
from pathlib import Path

PRESETS = [
    {'id': 'preset_aiden', 'speaker': 'Aiden', 'name': 'Эйден — солнечный мужской', 'desc': 'Sunny American male voice, clear midrange', 'native': 'English'},
    {'id': 'preset_ryan', 'speaker': 'Ryan', 'name': 'Райан — энергичный мужской', 'desc': 'Dynamic male voice with strong rhythmic drive', 'native': 'English'},
    {'id': 'preset_uncle_fu', 'speaker': 'Uncle_Fu', 'name': 'Дядюшка Фу — низкий бархатный мужской', 'desc': 'Seasoned male voice, low mellow timbre', 'native': 'Chinese'},
    {'id': 'preset_vivian', 'speaker': 'Vivian', 'name': 'Вивиан — яркий молодой женский', 'desc': 'Bright, slightly edgy young female voice', 'native': 'Chinese'},
    {'id': 'preset_serena', 'speaker': 'Serena', 'name': 'Серена — тёплый мягкий женский', 'desc': 'Warm, gentle young female voice', 'native': 'Chinese'},
    {'id': 'preset_dylan', 'speaker': 'Dylan', 'name': 'Дилан — молодой чистый мужской', 'desc': 'Youthful Beijing male voice, clear natural timbre', 'native': 'Chinese (Beijing)'},
    {'id': 'preset_eric', 'speaker': 'Eric', 'name': 'Эрик — живой мужской с хрипотцой', 'desc': 'Lively Chengdu male voice, slightly husky', 'native': 'Chinese (Sichuan)'},
    {'id': 'preset_ono_anna', 'speaker': 'Ono_Anna', 'name': 'Оно Анна — игривый женский', 'desc': 'Playful Japanese female voice, light nimble timbre', 'native': 'Japanese'},
    {'id': 'preset_sohee', 'speaker': 'Sohee', 'name': 'Сохи — тёплый женский с эмоциями', 'desc': 'Warm Korean female voice with rich emotion', 'native': 'Korean'},
]

KIND_LABEL = {'preset': 'готовый', 'design': 'по описанию', 'clone': 'клон'}


class VoiceStore:
    def __init__(self, voices_dir: str):
        self.dir = Path(voices_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.file = self.dir / 'voices.json'
        self.custom: list = []
        self.load()

    def load(self):
        try:
            data = json.loads(self.file.read_text(encoding='utf-8'))
            self.custom = [v for v in data.get('voices', []) if isinstance(v, dict) and v.get('id')]
        except Exception:
            self.custom = []

    def save(self):
        tmp = self.file.with_suffix('.tmp')
        tmp.write_text(json.dumps({'voices': self.custom}, ensure_ascii=False, indent=2), encoding='utf-8')
        tmp.replace(self.file)

    def list(self) -> list:
        presets = []
        for p in PRESETS:
            presets.append({
                'id': p['id'], 'name': p['name'], 'kind': 'preset', 'builtin': True,
                'desc': p['desc'], 'speaker': p['speaker'], 'native': p['native'],
                'instruct': '', 'ref_audio': '', 'ref_text': '', 'x_vector_only': False,
                'language': 'ru',
            })
        return presets + self.custom

    def get(self, vid: str):
        for v in self.list():
            if v['id'] == vid:
                return v
        return None

    def ref_path(self, voice: dict):
        ra = voice.get('ref_audio') or ''
        if not ra:
            return None
        p = Path(ra)
        return p if p.is_absolute() else (self.dir / p)

    def _new_id(self, prefix: str) -> str:
        return prefix + '_' + uuid.uuid4().hex[:8]

    def _voice_dir(self, vid: str) -> Path:
        d = self.dir / vid
        d.mkdir(parents=True, exist_ok=True)
        return d

    def add_design(self, name: str, instruct: str, ref_wav: str, ref_text: str, language: str = 'ru'):
        vid = self._new_id('design')
        d = self._voice_dir(vid)
        dst = d / 'ref.wav'
        shutil.copyfile(ref_wav, dst)
        v = {
            'id': vid, 'name': name or 'Голос по описанию', 'kind': 'design', 'builtin': False,
            'instruct': instruct, 'ref_audio': vid + '/ref.wav', 'ref_text': ref_text,
            'x_vector_only': False, 'language': language, 'created': int(time.time()),
        }
        self.custom.append(v)
        self.save()
        return v

    def add_clone(self, name: str, ref_wav: str, ref_text: str, x_vector_only: bool = False, language: str = 'ru'):
        vid = self._new_id('clone')
        d = self._voice_dir(vid)
        dst = d / 'ref.wav'
        shutil.copyfile(ref_wav, dst)
        v = {
            'id': vid, 'name': name or 'Мой голос', 'kind': 'clone', 'builtin': False,
            'instruct': '', 'ref_audio': vid + '/ref.wav', 'ref_text': ref_text,
            'x_vector_only': bool(x_vector_only or not ref_text), 'language': language,
            'created': int(time.time()),
        }
        self.custom.append(v)
        self.save()
        return v

    def delete(self, vid: str) -> bool:
        before = len(self.custom)
        self.custom = [v for v in self.custom if v['id'] != vid]
        if len(self.custom) == before:
            return False
        self.save()
        d = self.dir / vid
        if d.exists() and d.is_dir():
            shutil.rmtree(d, ignore_errors=True)
        return True

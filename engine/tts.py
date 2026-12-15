# -*- coding: utf-8 -*-
'''Движок синтеза: обёртка над qwen_tts (custom_voice / voice_design / base-клон) + mock.'''
from __future__ import annotations

import gc
import os
import threading
import time

import numpy as np

MODEL_REPOS = {
    ('custom_voice', '0.6B'): 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice',
    ('custom_voice', '1.7B'): 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice',
    ('base', '0.6B'): 'Qwen/Qwen3-TTS-12Hz-0.6B-Base',
    ('base', '1.7B'): 'Qwen/Qwen3-TTS-12Hz-1.7B-Base',
    ('voice_design', '1.7B'): 'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign',
    ('base', '1.7B-ru'): 'siriusfreak/qwen3-tts-12hz-1.7b-ru-stress-cf',
}

MODEL_SPECS = [
    {'key': 'custom_voice_0.6B', 'repo': MODEL_REPOS[('custom_voice', '0.6B')], 'label': 'Готовые голоса 0.6B', 'size_gb': 2.5, 'purpose': '9 встроенных голосов'},
    {'key': 'base_0.6B', 'repo': MODEL_REPOS[('base', '0.6B')], 'label': 'Клонирование 0.6B', 'size_gb': 2.5, 'purpose': 'свой голос и голос по описанию'},
    {'key': 'voice_design_1.7B', 'repo': MODEL_REPOS[('voice_design', '1.7B')], 'label': 'Дизайн голоса 1.7B', 'size_gb': 4.5, 'purpose': 'создание голоса по описанию'},
    {'key': 'custom_voice_1.7B', 'repo': MODEL_REPOS[('custom_voice', '1.7B')], 'label': 'Готовые голоса 1.7B', 'size_gb': 4.5, 'purpose': 'пресеты в высоком качестве'},
    {'key': 'base_1.7B', 'repo': MODEL_REPOS[('base', '1.7B')], 'label': 'Клонирование 1.7B', 'size_gb': 4.5, 'purpose': 'клон/дизайн в высоком качестве'},
    {'key': 'base_1.7B-ru', 'repo': MODEL_REPOS[('base', '1.7B-ru')], 'label': 'Русские ударения 1.7B', 'size_gb': 4.6, 'purpose': 'ударения по словарю (голоса по описанию / клон)'},
]

MODEL_LABELS = {s['key']: s['label'] for s in MODEL_SPECS}

TOKENIZER_REPO = 'Qwen/Qwen3-TTS-Tokenizer-12Hz'


class MockEngine:
    '''Заглушка для тестов пайплайна без GPU/моделей: тона вместо речи.'''

    sr = 24000
    is_mock = True

    def __init__(self, log=None):
        self._log = log or (lambda s: None)
        self.loaded = 'mock'

    def synthesize(self, texts, language, voice, model_size='0.6B', gen_kwargs=None):
        out = []
        for t in texts:
            dur = max(0.3, len(t) / 14.0)
            n = max(1, int(dur * self.sr))
            tt = np.arange(n, dtype=np.float32) / self.sr
            freq = 110.0 + (sum(map(ord, str(t))) % 120)
            env = 0.55 + 0.45 * np.sin(2 * np.pi * 3.0 * tt)
            wav = (0.22 * np.sin(2 * np.pi * freq * tt) * env).astype(np.float32)
            out.append(wav)
        return out, self.sr

    def design_voice(self, instruct, text, language):
        wavs, sr = self.synthesize([text], language, {'kind': 'preset'})
        return wavs[0], sr

    def unload(self):
        self.loaded = 'mock'


class QwenEngine:
    def __init__(self, models_dir: str, device: str = 'cuda', attn: str = 'sdpa',
                 dtype: str = 'auto', log=None):
        self.models_dir = models_dir
        self.device = device or 'cuda'
        self.attn = attn or 'sdpa'
        self.dtype = dtype or 'auto'
        self._log = log or (lambda s: None)
        self.lock = threading.RLock()
        self._model = None
        self._key = None
        self._prompts = {}
        self.loaded = None
        self.is_mock = False

    # ------------------------------------------------------------- внутреннее
    def _torch(self):
        import torch
        return torch

    def _dev(self) -> str:
        d = (self.device or 'cuda').lower()
        if d == 'cuda':
            return 'cuda:0'
        return d

    def _torch_dtype(self):
        torch = self._torch()
        if self._dev().startswith('cuda') and torch.cuda.is_available():
            if self.dtype == 'bf16':
                return torch.bfloat16
            if self.dtype == 'fp16':
                return torch.float16
            return torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        return torch.float32

    def _unload(self):
        self._model = None
        self._key = None
        self._prompts = {}
        self.loaded = None
        gc.collect()
        try:
            torch = self._torch()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass

    def _ensure(self, kind: str, size: str):
        if kind == 'custom_voice' and size == '1.7B-ru':
            size = '1.7B'
        key = (kind, size)
        if self._key == key and self._model is not None:
            return self._model
        repo = MODEL_REPOS[key]
        self._log('Загрузка модели ' + repo + ' ...')
        self._unload()
        t0 = time.time()
        from qwen_tts import Qwen3TTSModel
        kwargs = {'attn_implementation': self.attn, 'dtype': self._torch_dtype(), 'device_map': self._dev()}
        self._model = Qwen3TTSModel.from_pretrained(repo, **kwargs)
        self._key = key
        self.loaded = key[0] + '_' + key[1]
        self._log('Модель ' + self.loaded + ' загружена за ' + str(round(time.time() - t0, 1)) + ' с')
        return self._model

    def _prompt(self, model, voice: dict):
        vp = voice.get('_ref_abs') or voice.get('ref_audio') or ''
        if not vp or not os.path.exists(vp):
            raise RuntimeError('Нет файла-образца голоса: ' + str(vp))
        key = (voice.get('id'), vp, os.path.getmtime(vp))
        if key in self._prompts:
            return self._prompts[key]
        xv = bool(voice.get('x_vector_only'))
        rt = voice.get('ref_text') or None
        self._log('Готовлю промт клонирования для «' + voice.get('name', '') + '»')
        prompt = model.create_voice_clone_prompt(ref_audio=str(vp), ref_text=rt, x_vector_only_mode=xv)
        self._prompts[key] = prompt
        return prompt

    # ---------------------------------------------------------------- публичное
    def synthesize(self, texts, language, voice: dict, model_size: str = '0.6B', gen_kwargs=None):
        with self.lock:
            texts = list(texts)
            kwargs = dict(gen_kwargs or {})
            kind = voice.get('kind', 'preset')
            if kind == 'preset':
                m = self._ensure('custom_voice', model_size)
                wavs, sr = m.generate_custom_voice(text=texts, language=language, speaker=voice['speaker'], **kwargs)
            else:
                m = self._ensure('base', model_size)
                prompt = self._prompt(m, voice)
                wavs, sr = m.generate_voice_clone(text=texts, language=language, voice_clone_prompt=prompt, **kwargs)
            return list(wavs), int(sr)

    def design_voice(self, instruct: str, text: str, language: str):
        with self.lock:
            m = self._ensure('voice_design', '1.7B')
            wavs, sr = m.generate_voice_design(text=text, language=language, instruct=instruct)
            return list(wavs)[0], int(sr)

    def unload(self):
        with self.lock:
            self._unload()


def create_engine(mock: bool, models_dir: str, device: str = 'cuda', attn: str = 'sdpa',
                  dtype: str = 'auto', log=None):
    if mock:
        return MockEngine(log)
    return QwenEngine(models_dir, device=device, attn=attn, dtype=dtype, log=log)

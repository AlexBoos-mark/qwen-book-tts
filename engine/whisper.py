# -*- coding: utf-8 -*-
'''Распознавание речи через локальный Whisper-сервер (OpenAI-совместимый /v1/audio/transcriptions).'''
from __future__ import annotations

import os

import httpx


def transcribe(wav_path: str, base_url: str = 'http://127.0.0.1:10300', language: str = None,
               timeout: float = 600.0) -> str:
    base = (base_url or '').strip().rstrip('/')
    if not base:
        raise RuntimeError('Адрес Whisper-сервера не задан')
    url = base + '/v1/audio/transcriptions'
    data = {'response_format': 'json'}
    if language:
        data['language'] = language
    with open(wav_path, 'rb') as f:
        content = f.read()
    files = {'file': (os.path.basename(wav_path), content, 'audio/wav')}
    r = httpx.post(url, files=files, data=data, timeout=timeout)
    r.raise_for_status()
    d = r.json()
    return (d.get('text') or '').strip()

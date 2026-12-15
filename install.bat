@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set PYURL=https://github.com/astral-sh/python-build-standalone/releases/download/20261211/cpython-3.12.16+20261211-x86_64-pc-windows-msvc-install_only.tar.gz
set PY=python\python.exe

echo ============================================
echo  Qwen Book TTS - установка окружения
echo ============================================
echo.

if exist "%PY%" goto have_python

echo [0/5] Скачиваю переносимый Python 3.12 (около 47 МБ)...
where curl >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Не найден curl.exe. Скачайте Python вручную и распакуйте в папку python\ под именем файла: %PYURL%
  goto err
)
curl -L --fail -o "%TEMP%\python312.tar.gz" "%PYURL%"
if errorlevel 1 goto err
if not exist "python" mkdir python
tar -xzf "%TEMP%\python312.tar.gz" -C python --strip-components=1
if errorlevel 1 (
  echo [ERROR] Не удалось распаковать архив Python (нужен tar из Windows 10 1803+).
  goto err
)
del /q python\*.pdb >nul 2>&1
del "%TEMP%\python312.tar.gz" >nul 2>&1
echo Python установлен в python\
echo.
goto step1

:have_python
echo Переносимый Python уже на месте.
echo.

:step1
echo [1/5] Обновление pip...
"%PY%" -m pip install --upgrade pip
if errorlevel 1 goto err

echo [2/5] Установка PyTorch (CUDA 12.8)... Это большой пакет, подождите.
"%PY%" -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128
if errorlevel 1 goto err

echo [3/5] Установка qwen-tts (без тяжёлых лишних зависимостей)...
"%PY%" -m pip install --no-deps qwen-tts==0.1.1
if errorlevel 1 goto err

echo [4/5] Установка остальных зависимостей...
"%PY%" -m pip install -r requirements.txt
if errorlevel 1 goto err

echo [5/5] Проверка CUDA...
"%PY%" -c "import torch; print('torch', torch.__version__, '| cuda:', torch.cuda.is_available(), '|', torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'no gpu')"
if errorlevel 1 goto err

echo.
echo Готово! Запускайте run.bat
pause
exit /b 0

:err
echo.
echo [ERROR] Установка прервана с ошибкой.
pause
exit /b 1

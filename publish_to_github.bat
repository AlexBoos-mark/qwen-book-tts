@echo off
chcp 65001 >nul
cd /d "%~dp0"

set REPO=https://github.com/AlexBoos-mark/qwen-book-tts.git

echo ============================================
echo  Публикация Qwen Book TTS на GitHub
echo ============================================
echo.

git --version >nul 2>&1
if errorlevel 1 (
  echo [ERROR] git не найден в PATH. Установите Git for Windows.
  pause
  exit /b 1
)

if not exist ".git" (
  git init
  git symbolic-ref HEAD refs/heads/main
)

git config user.name "AlexBoos-mark"
git config user.email "AlexBoos-mark@users.noreply.github.com"

git add -A
git commit -m "Qwen Book TTS: озвучка FB2 в MP3 на Qwen3-TTS (0.6B/1.7B, голоса, веб-интерфейс)"
if errorlevel 1 (
  echo [i] Коммитить нечего или ошибка коммита — см. сообщение выше.
)

git remote remove origin >nul 2>&1
git remote add origin %REPO%

echo.
echo Пушу на GitHub (может открыться окно входа через браузер)...
git push -u origin main
if errorlevel 1 (
  echo.
  echo [ERROR] Push не удался.
  echo  - Если репозиторий на GitHub создан с README/LICENSE — он не пустой, пересоздайте пустым.
  echo  - Если пишет про safe.directory:  git config --global --add safe.directory "%CD%"
  echo  - Если нет входа: при запросе выберите вход через браузер (Sign in with your browser).
  pause
  exit /b 1
)

echo.
echo Готово: https://github.com/AlexBoos-mark/qwen-book-tts
pause

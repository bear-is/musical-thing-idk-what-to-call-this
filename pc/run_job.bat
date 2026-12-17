@echo off
rem Runs a lyrics job and logs to job.log. Can be started from a scheduled task so it survives an ssh disconnect.
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
set PYTHONUNBUFFERED=1
set HF_HUB_OFFLINE=1
echo === %DATE% %TIME% %* >> job.log
.venv-lyrics\Scripts\python.exe %* >> job.log 2>&1
echo === done %DATE% %TIME% >> job.log

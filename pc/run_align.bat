@echo off
cd /d "%~dp0"
set PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
set PYTHONWARNINGS=ignore
.venv-lyrics\Scripts\python -u align_words.py words.jsonl --ids-file align_ids.txt > align.log 2>&1
echo === done %date% %time% >> align.log

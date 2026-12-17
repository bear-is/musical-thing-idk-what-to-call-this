@echo off
rem Example lyrics batch (resumable: rerun this file to continue). Progress: job.log. Output: whisper.jsonl, calib_stem.jsonl
cd /d "%~dp0"
call run_job.bat transcribe.py calib_stem.jsonl --ids-file calib_pos_ids.txt --stem-only --config stem
call run_job.bat transcribe.py whisper.jsonl --ids-file batch_ids.txt --model large-v3 --lang detect --config v2-large-v3-demucs-detect

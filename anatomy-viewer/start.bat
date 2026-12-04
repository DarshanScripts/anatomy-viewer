@echo off
rem Serves this folder at http://localhost:8080 and opens it in the browser.
rem serve.py also segments new CTs when TotalSegmentator is installed (pip install totalsegmentator).
cd /d "%~dp0"
start "" http://localhost:8080
where python >nul 2>nul && (python serve.py 8080 & goto :eof)
where py >nul 2>nul && (py serve.py 8080 & goto :eof)
where npx >nul 2>nul && (npx --yes serve -l 8080 . & goto :eof)
echo Neither Python nor Node.js was found. Install one of them, then run this file again.
pause

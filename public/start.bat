@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set PORT=8765
where py >nul 2>nul && (set PY=py) || (where python >nul 2>nul && (set PY=python) || (set PY=))
if not "%PY%"=="" (
  echo Long Rally: http://localhost:%PORT%/
  start "" "http://localhost:%PORT%/"
  %PY% -m http.server %PORT%
  goto :eof
)
where node >nul 2>nul && (
  echo Long Rally: http://localhost:%PORT%/
  start "" "http://localhost:%PORT%/"
  npx --yes serve -l %PORT% .
  goto :eof
)
echo.
echo Python or Node.js not found.
echo Install Python (https://python.org) or Node.js (https://nodejs.org)
echo then run this file again.
echo.
pause

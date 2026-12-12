@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set PORT=8765

REM Auto-generate cars/manifest.json from folders in cars/ (so a new car = just a new folder).
where node >nul 2>nul && (
  node "%~dp0update-cars-manifest.mjs" >nul 2>nul
) || (
  where powershell >nul 2>nul && (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-cars-manifest.ps1" >nul 2>nul
  )
)

REM Auto-generate tracks/manifest.json from every *.longrally-track.json in tracks/.
where node >nul 2>nul && (
  node "%~dp0update-tracks-manifest.mjs" >nul 2>nul
) || (
  where powershell >nul 2>nul && (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-tracks-manifest.ps1" >nul 2>nul
  )
)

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

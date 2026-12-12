$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$tracksDir = Join-Path $root 'tracks'
if (-not (Test-Path $tracksDir)) { exit 0 }
try {
  $files = Get-ChildItem -Path $tracksDir -File -Filter '*.longrally-track.json' |
    Select-Object -ExpandProperty Name | Sort-Object
  $json = $files | ConvertTo-Json -Depth 2
  [System.IO.File]::WriteAllText((Join-Path $tracksDir 'manifest.json'), $json + "`n", [System.Text.Encoding]::UTF8)
  Write-Host "[LongRally] tracks manifest: $($files.Count) track(s)"
} catch {
  Write-Host "[LongRally] failed to update tracks manifest: $_"
}

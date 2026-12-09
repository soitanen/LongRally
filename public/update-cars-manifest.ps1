$ErrorActionPreference = "SilentlyContinue"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$carsDir = Join-Path $root "cars"
if (!(Test-Path $carsDir)) { exit 0 }

$items = @()
Get-ChildItem -Path $carsDir -Directory | Sort-Object Name | ForEach-Object {
  $carJson = Join-Path $_.FullName "car.json"
  if (Test-Path $carJson) {
    $items += ($_.Name + "/car.json")
  }
}

$manifest = [ordered]@{ cars = $items }
$json = $manifest | ConvertTo-Json -Depth 4
$path = Join-Path $carsDir "manifest.json"
[IO.File]::WriteAllText($path, $json + "`n", [Text.UTF8Encoding]::new($false))
Write-Output ("[LongRally] cars manifest: " + $items.Count + " car(s)")

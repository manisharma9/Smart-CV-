$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$nodePath = if ($nodeCommand) {
  $nodeCommand.Source
} else {
  Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
}

if (-not (Test-Path $nodePath)) {
  Write-Error "Node.js was not found. Install Node or update start-site.ps1 with the correct runtime path."
  exit 1
}

Write-Host "Starting CV radar server on http://localhost:4173"
$url = "http://localhost:4173"
Start-Process $url | Out-Null
& $nodePath (Join-Path $PSScriptRoot "server.js")

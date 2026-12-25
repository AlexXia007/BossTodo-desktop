param(
    [ValidateRange(1024, 65535)][int]$ApiPort = 12549,
    [ValidateRange(1024, 65535)][int]$RendererPort = 5185,
    [string]$CloudUrl = 'http://127.0.0.1:14318/bosstodo'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtimeDir = Join-Path $projectRoot '.runtime'
$stateFile = Join-Path $runtimeDir 'bosstodo-dev.json'
$node = (Get-Command node -ErrorAction Stop).Source
if (!(Test-Path -LiteralPath (Join-Path $projectRoot 'node_modules/electron/dist/electron.exe'))) {
    throw 'Desktop dependencies are missing. Run npm ci in the BossTodo desktop project first.'
}
if (Test-Path -LiteralPath $stateFile) {
    $saved = Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $existing = Get-CimInstance Win32_Process -Filter "ProcessId=$($saved.processId)" -ErrorAction SilentlyContinue
    if ($existing -and $existing.CommandLine -like '*dev-start.js*' -and $existing.ExecutablePath -eq $node) {
        Invoke-RestMethod -Uri "http://127.0.0.1:$($saved.apiPort)/api/health" -TimeoutSec 5 | Out-Null
        Write-Output "Desktop already running. API: $($saved.apiPort), renderer: $($saved.rendererPort)."
        return
    }
}
foreach ($port in @($ApiPort, $RendererPort)) {
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
        throw "Port $port is occupied. Stop the previous local instance or choose another port."
    }
}
New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
$settings = @{
    NODE_ENV = 'development'
    BOSSTODO_USER_DATA_DIR = (Join-Path $runtimeDir 'bosstodo-dev')
    BOSSTODO_CACHE_DIR = (Join-Path $runtimeDir 'bosstodo-dev-cache')
    BOSSTODO_API_PORT = [string]$ApiPort
    VITE_DEV_PORT = [string]$RendererPort
    BOSSTODO_CLOUD_ORIGIN = $CloudUrl
    BOSSTODO_ALLOW_LOOPBACK_CLOUD = '1'
    BOSSTODO_E2E_SKIP_SINGLE_INSTANCE = '1'
}
$previous = @{}
try {
    foreach ($key in $settings.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $settings[$key], 'Process')
    }
    $process = Start-Process -FilePath $node -ArgumentList 'dev-start.js' -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtimeDir 'bosstodo-dev.out.log') -RedirectStandardError (Join-Path $runtimeDir 'bosstodo-dev.err.log')
} finally {
    foreach ($key in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process')
    }
}
@{processId=$process.Id; apiPort=$ApiPort; rendererPort=$RendererPort} | ConvertTo-Json | Set-Content -LiteralPath $stateFile -Encoding UTF8
$ready = $false
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    $process.Refresh()
    if ($process.HasExited) { throw 'Desktop startup exited. Check .runtime/bosstodo-dev.err.log.' }
    try {
        $health = Invoke-RestMethod -Uri "http://127.0.0.1:$ApiPort/api/health" -TimeoutSec 1
        if ($health.ok) { $ready = $true; break }
    } catch {}
    Start-Sleep -Milliseconds 500
}
if (!$ready) { throw 'Desktop health check timed out. Check .runtime/bosstodo-dev.err.log.' }
Write-Output "Desktop started. API: http://127.0.0.1:$ApiPort/api/health"
Write-Output "Renderer: http://127.0.0.1:$RendererPort/index.html (use Electron for IPC)."
Write-Output 'Development data: .runtime/bosstodo-dev. Quit from the desktop tray to stop.'

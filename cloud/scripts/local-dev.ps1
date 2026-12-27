param(
    [ValidateSet('Start', 'Stop', 'Status', 'Logs', 'Rebuild')][string]$Action = 'Start',
    [string]$Distro = 'Ubuntu'
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$projectRoot = Split-Path -Parent $PSScriptRoot
$composeFile = Join-Path $projectRoot 'docker-compose.local.yml'
$docker = Get-Command docker -ErrorAction SilentlyContinue
$useWsl = !$docker
if ($useWsl) {
    $windowsPath = $composeFile.Replace('\', '/')
    $converted = & wsl -d $Distro -- wslpath -a -u $windowsPath
    if ($LASTEXITCODE -ne 0 -or !$converted) { throw "Cannot access project in WSL distribution $Distro." }
    $composeFile = $converted.Trim()
    if ($Action -in @('Start', 'Rebuild')) {
        & wsl -d $Distro -u root -- systemctl start docker
        if ($LASTEXITCODE -ne 0) { throw 'Unable to start the local Docker service.' }
    }
}
$composeArgs = switch ($Action) {
    'Start' { @('up', '-d', '--remove-orphans') }
    'Rebuild' { @('up', '-d', '--build', '--remove-orphans') }
    'Stop' { @('stop') }
    'Status' { @('ps', '-a') }
    'Logs' { @('logs', '--tail=60') }
}
if ($useWsl) {
    & wsl -d $Distro -u root -- docker compose -f $composeFile @composeArgs
} else {
    & $docker.Source compose -f $composeFile @composeArgs
}
if ($LASTEXITCODE -ne 0) { throw "Local Compose action failed: $Action" }
if ($Action -in @('Start', 'Rebuild')) {
    $checks = @(
        'http://127.0.0.1:14318/health/ready',
        'http://127.0.0.1:14319/health/ready',
        'http://127.0.0.1:14321/health/ready',
        'http://127.0.0.1:14320/health/ready',
        'http://127.0.0.1:18081/realms/bosstodo-mcp/.well-known/openid-configuration',
        'http://127.0.0.1:18081/realms/bosstodo-admin/.well-known/openid-configuration'
    )
    $deadline = (Get-Date).AddSeconds(120)
    $pending = @($checks)
    while ($pending.Count -and (Get-Date) -lt $deadline) {
        $pending = @($pending | Where-Object {
            try { (Invoke-WebRequest -Uri $_ -TimeoutSec 2 -UseBasicParsing).StatusCode -ne 200 } catch { $true }
        })
        if ($pending.Count) { Write-Output "Waiting for $($pending.Count) local endpoints..."; Start-Sleep -Seconds 2 }
    }
    if ($pending.Count) { throw "Local readiness timed out: $($pending -join ', ')" }
    Write-Output 'Local cloud ready. Admin: http://127.0.0.1:14321/admin/'
}

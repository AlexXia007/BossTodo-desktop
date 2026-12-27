param(
    [string]$Server = 'ai.zhongcaowa.cn',
    [string]$User = 'root',
    [string]$AdminUrl = 'https://ai.zhongcaowa.cn/bosstodo/admin/'
)
$ErrorActionPreference = 'Stop'
$uri = [Uri]$AdminUrl
if ($uri.Scheme -ne 'https' -or $uri.Port -ne 443 -or $uri.Host -ne 'ai.zhongcaowa.cn') {
    throw 'Use the configured HTTPS origin on port 443.'
}
if ($Server -notmatch '^[a-zA-Z0-9.-]+$' -or $User -notmatch '^[a-zA-Z0-9_-]+$') {
    throw 'Invalid SSH host or user.'
}
$port = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 443)
try { $port.Start() } catch { throw 'Local port 443 is in use. Close its service or use another computer.' } finally { $port.Stop() }
$browserPaths = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)
$browser = $browserPaths | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $browser) { throw 'Install Chrome or Edge before using this helper.' }
$ssh = Start-Process -FilePath 'ssh.exe' -ArgumentList @(
    '-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'StrictHostKeyChecking=ask',
    '-L', '127.0.0.1:443:127.0.0.1:443', "$User@$Server"
) -PassThru -WindowStyle Normal
Write-Output 'Finish SSH authentication in the opened terminal. Credentials are not stored by this helper.'
$connected = $false
for ($attempt = 0; $attempt -lt 120; $attempt++) {
    if ($ssh.HasExited) { throw 'SSH tunnel exited before opening the administrator page.' }
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $connect = $client.ConnectAsync('127.0.0.1', 443)
        if ($connect.Wait(250) -and $client.Connected) { $connected = $true; break }
    } catch { } finally { $client.Dispose() }
    Start-Sleep -Milliseconds 500
}
if (-not $connected) { throw 'SSH tunnel was not ready. Close its terminal and retry.' }
$probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$probe.Start()
$proxyPort = $probe.LocalEndpoint.Port
$probe.Stop()
$proxyScript = Join-Path $PSScriptRoot 'admin-loopback-proxy.ps1'
if (-not (Test-Path -LiteralPath $proxyScript)) { throw 'Administrator connection helper is missing.' }
$proxyProcess = Start-Process -FilePath 'powershell.exe' -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$proxyScript`"",
    '-ListenPort', $proxyPort, '-TargetPort', 443, '-LifetimeProcessId', $ssh.Id
) -PassThru -WindowStyle Hidden
$proxyReady = $false
for ($attempt = 0; $attempt -lt 100; $attempt++) {
    if ($proxyProcess.HasExited) { throw 'Administrator connection helper failed to start.' }
    $probeClient = [Net.Sockets.TcpClient]::new()
    try {
        $pending = $probeClient.ConnectAsync('127.0.0.1', $proxyPort)
        if ($pending.Wait(100) -and $probeClient.Connected) { $proxyReady = $true; break }
    } catch { } finally { $probeClient.Dispose() }
    Start-Sleep -Milliseconds 100
}
if (-not $proxyReady) { throw 'Administrator connection helper is not ready.' }
$profile = Join-Path $env:LOCALAPPDATA "BossTodoAdminSetup\browser-$proxyPort"
Start-Process -FilePath $browser -ArgumentList @(
    "--user-data-dir=`"$profile`"", '--no-first-run',
    "--proxy-server=http://127.0.0.1:$proxyPort", '--disable-quic', $AdminUrl
) -WindowStyle Normal
Write-Output 'Administrator access is restricted to this SSH tunnel. Close its terminal when finished.'

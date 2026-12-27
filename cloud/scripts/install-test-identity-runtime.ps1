$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Join-Path $PSScriptRoot '..\.runtime'
[void](New-Item -ItemType Directory -Path $root -Force)
$root = (Resolve-Path -LiteralPath $root).Path

function Get-VerifiedArchive($url, $checksum, $filename) {
    $target = Join-Path $root $filename
    $valid = (Test-Path -LiteralPath $target) -and ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -eq $checksum.ToLowerInvariant())
    if (!$valid) {
        $partial = "$target.partial"
        & curl.exe --fail --location --silent --show-error --connect-timeout 15 --max-time 600 --speed-time 60 --speed-limit 1024 --output $partial $url
        if ($LASTEXITCODE -ne 0) { throw "Download failed: $filename" }
        if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash.ToLowerInvariant() -ne $checksum.ToLowerInvariant()) { throw "Checksum mismatch: $filename" }
        Move-Item -LiteralPath $partial -Destination $target -Force
    }
    $actual = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $checksum.ToLowerInvariant()) { throw "Checksum mismatch: $filename" }
    return $target
}

$package = @{
    link = 'https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.4.1%2B1/OpenJDK25U-jdk_x64_windows_hotspot_25.0.4.1_1.zip'
    checksum = '00c847d804f4a78e9f04f2683faf14fed898535b177b7fc704486cb0284e9283'
    name = 'OpenJDK25U-jdk_x64_windows_hotspot_25.0.4.1_1.zip'
}
$javaArchive = Get-VerifiedArchive $package.link $package.checksum $package.name
$javaDir = Join-Path $root 'java'
if (!(Test-Path -LiteralPath $javaDir)) {
    Expand-Archive -LiteralPath $javaArchive -DestinationPath $javaDir
}
$keycloakArchive = Get-VerifiedArchive 'https://github.com/keycloak/keycloak/releases/download/26.7.4/keycloak-26.7.4.zip' 'a286e98b4296d4e75ee88d8527c7cd463b307caa022f088c9f22cffccc741fa1' 'keycloak-26.7.4.zip'
$keycloakDir = Join-Path $root 'keycloak-26.7.4'
if (!(Test-Path -LiteralPath $keycloakDir)) {
    Expand-Archive -LiteralPath $keycloakArchive -DestinationPath $root
}
$java = Get-ChildItem -LiteralPath $javaDir -Directory | Select-Object -First 1
[pscustomobject]@{ javaHome = $java.FullName; keycloakHome = $keycloakDir } | ConvertTo-Json

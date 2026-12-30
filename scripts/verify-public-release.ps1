$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$output = Join-Path $root "tmp/release-$version/windows"
$trialRoot = Join-Path $root ("tmp/release-$version/check-" + [Guid]::NewGuid().ToString('N'))
$stage = Join-Path $trialRoot 'skills-package'
$installTrial = Join-Path $trialRoot 'install'
$conflictTrial = Join-Path $trialRoot 'conflict'
$previousOutput = $env:BOSSTODO_BUILD_OUTPUT_DIR
$previousTestExe = $env:BOSSTODO_TEST_EXECUTABLE
$previousScreenshot = $env:BOSSTODO_TEST_SCREENSHOT
$previousBytecode = $env:PYTHONDONTWRITEBYTECODE
Push-Location $root
try {
    $env:PYTHONDONTWRITEBYTECODE = '1'
    New-Item -ItemType Directory -Path $output, $installTrial, $conflictTrial, $stage -Force | Out-Null
    node scripts/verify-release-version.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Package and lock versions are not synchronized.' }
    node scripts/test-release-version.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Release version rules failed.' }
    node scripts/public-release-check.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Release source validation failed.' }
    python -X utf8 skills/bosstodo/scripts/check_secretary_skill.py --check --json
    if ($LASTEXITCODE -ne 0) { throw 'Secretary Skill validation failed.' }
    python -X utf8 skills/bosstodo/scripts/test_skill_navigation.py
    if ($LASTEXITCODE -ne 0) { throw 'Skill navigation validation failed.' }

    foreach ($skill in @('bosstodo')) {
        $source = Join-Path $root "skills/$skill"
        foreach ($file in Get-ChildItem -LiteralPath $source -Recurse -File | Where-Object {
            $_.FullName -notmatch '[\\/]__pycache__[\\/]' -and $_.Extension -ne '.pyc'
        }) {
            $relative = $file.FullName.Substring($source.Length).TrimStart('\', '/')
            $target = Join-Path $stage "skills/$skill/$relative"
            New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
            Copy-Item -LiteralPath $file.FullName -Destination $target
        }
    }
    foreach ($relative in @('scripts/install-skills.ps1', 'docs/AGENT-INSTALL.md', 'docs/SKILL-INVENTORY.md', 'LICENSE', 'NOTICE')) {
        $target = Join-Path $stage $relative
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $root $relative) -Destination $target
    }
    & pwsh -NoProfile -File (Join-Path $stage 'scripts/install-skills.ps1') -Scope Project -ProjectRoot $installTrial
    if ($LASTEXITCODE -ne 0) { throw 'Isolated Skill installation failed.' }
    & pwsh -NoProfile -File (Join-Path $stage 'scripts/install-skills.ps1') -Scope Project -ProjectRoot $installTrial
    if ($LASTEXITCODE -ne 0) { throw 'Identical Skill reinstallation failed.' }
    $conflictFile = Join-Path $conflictTrial '.agents/skills/bosstodo/SKILL.md'
    New-Item -ItemType Directory -Path (Split-Path -Parent $conflictFile) -Force | Out-Null
    [IO.File]::WriteAllText($conflictFile, 'existing user customization', [Text.UTF8Encoding]::new($false))
    $conflictOutput = & pwsh -NoProfile -File (Join-Path $stage 'scripts/install-skills.ps1') -Scope Project -ProjectRoot $conflictTrial 2>&1
    if ($LASTEXITCODE -eq 0) { throw 'Differing Skill installation was not rejected.' }
    if ([IO.File]::ReadAllText($conflictFile) -ne 'existing user customization') { throw 'Existing Skill was changed.' }
    if (Test-Path -LiteralPath (Join-Path $conflictTrial '.agents/skills/bosstodo/references')) { throw 'Conflict caused a partial install.' }

    npm test
    if ($LASTEXITCODE -ne 0) { throw 'Desktop tests failed.' }
    $env:BOSSTODO_BUILD_OUTPUT_DIR = $output
    npm run build:win
    if ($LASTEXITCODE -ne 0) { throw 'Windows build failed.' }
    $installer = Join-Path $output "BossTodo Setup $version.exe"
    $unpacked = Join-Path $output 'win-unpacked'
    if (!(Test-Path -LiteralPath $installer -PathType Leaf)) { throw 'Installer missing.' }
    foreach ($skill in @('bosstodo')) {
        $source = Join-Path $root "skills/$skill"
        $packaged = Join-Path $unpacked "resources/skills/$skill"
        foreach ($file in Get-ChildItem -LiteralPath $source -Recurse -File | Where-Object {
            $_.FullName -notmatch '[\\/]__pycache__[\\/]' -and $_.Extension -ne '.pyc'
        }) {
            $relative = $file.FullName.Substring($source.Length).TrimStart('\', '/')
            $target = Join-Path $packaged $relative
            if (!(Test-Path -LiteralPath $target -PathType Leaf)) { throw "Packaged Skill file missing: $relative" }
            if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
                throw "Packaged Skill differs: $relative"
            }
        }
    }
    foreach ($relative in @('scripts/install-skills.ps1', 'docs/AGENT-INSTALL.md', 'docs/SKILL-INVENTORY.md')) {
        if (!(Test-Path -LiteralPath (Join-Path $unpacked "resources/$relative") -PathType Leaf)) {
            throw "Packaged installation resource missing: $relative"
        }
    }
    $env:BOSSTODO_TEST_EXECUTABLE = Join-Path $unpacked 'BossTodo.exe'
    $env:BOSSTODO_TEST_SCREENSHOT = Join-Path $output 'login-default.png'
    node scripts/public-smoke.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Packaged login UI verification failed.' }
    node scripts/secretary-start-e2e.cjs
    if ($LASTEXITCODE -ne 0) { throw 'Packaged AI secretary onboarding verification failed.' }

    # Fixed entry order and timestamps keep the archive bytes stable, so the
    # SHA-256 advertised by the cloud can be checked against this build.
    Add-Type -AssemblyName System.IO.Compression
    function Write-SkillZip([string]$Source, [string]$Destination) {
        $stamp = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
        $names = [string[]]@(Get-ChildItem -LiteralPath $Source -Recurse -File |
            ForEach-Object { $_.FullName.Substring($Source.Length + 1).Replace('\', '/') })
        [Array]::Sort($names, [StringComparer]::Ordinal)
        $stream = [IO.File]::Open($Destination, [IO.FileMode]::Create)
        try {
            $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $false)
            try {
                foreach ($name in $names) {
                    $entry = $zip.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
                    $entry.LastWriteTime = $stamp
                    $input = [IO.File]::OpenRead((Join-Path $Source $name))
                    try {
                        $target = $entry.Open()
                        try { $input.CopyTo($target) } finally { $target.Dispose() }
                    } finally { $input.Dispose() }
                }
            } finally { $zip.Dispose() }
        } finally { $stream.Dispose() }
    }
    $skillZip = Join-Path $output "BossTodo-Skills-$version.zip"
    Write-SkillZip -Source $stage -Destination $skillZip
    $archive = [IO.Compression.ZipFile]::OpenRead($skillZip)
    try {
        if (!$archive.GetEntry('skills/bosstodo/SKILL.md')) {
            throw 'Standalone Skill archive layout is wrong.'
        }
        if (@($archive.Entries | Where-Object { $_.FullName -match '^skills/.+[^/]$' }).Count -ne 28) {
            throw 'Standalone archive does not have all 28 Skill files.'
        }
        if (@($archive.Entries | Where-Object { $_.FullName -match '__pycache__|[.]pyc$' }).Count) {
            throw 'Standalone archive contains generated bytecode.'
        }
    } finally { $archive.Dispose() }
    $skillsZipSha256 = (Get-FileHash -LiteralPath $skillZip -Algorithm SHA256).Hash.ToLowerInvariant()
    foreach ($config in @('cloud/docker-compose.server.yml', 'cloud/.env.example')) {
        if (!(Get-Content -LiteralPath (Join-Path $root $config) -Raw).Contains($skillsZipSha256)) {
            throw "$config must advertise the Skill package SHA-256 $skillsZipSha256 (BOSSTODO_SKILLS_SHA256)."
        }
    }
    $receipt = [ordered]@{
        version = $version
        defaultCloudUrl = 'https://ai.zhongcaowa.cn/bosstodo'
        installer = Split-Path -Leaf $installer
        installerBytes = (Get-Item -LiteralPath $installer).Length
        installerSha256 = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
        skillsZip = Split-Path -Leaf $skillZip
        skillsZipSha256 = $skillsZipSha256
        skillFiles = 28
        packagedLoginUiVerified = $true
        packagedSecretaryOnboardingVerified = $true
        skillInstallAndConflictVerified = $true
        cloudRegistrationAndSyncVerified = $false
        cloudVerification = 'This build checks the packaged sign-in UI in isolation; it does not register or sync a live account.'
    }
    $json = $receipt | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText((Join-Path $output 'package-verification.json'), $json + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
    Write-Output $json
} finally {
    $env:BOSSTODO_BUILD_OUTPUT_DIR = $previousOutput
    $env:BOSSTODO_TEST_EXECUTABLE = $previousTestExe
    $env:BOSSTODO_TEST_SCREENSHOT = $previousScreenshot
    $env:PYTHONDONTWRITEBYTECODE = $previousBytecode
    Pop-Location
}

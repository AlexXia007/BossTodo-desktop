[CmdletBinding()]
param(
    [ValidateSet('User', 'Project')][string]$Scope = 'User',
    [string]$ProjectRoot
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$packageRoot = Split-Path -Parent $PSScriptRoot
$skillNames = @('ai-secretary-codex-core', 'bosstodo-mcp')

if ($Scope -eq 'User') {
    $installRoot = Join-Path $env:USERPROFILE '.agents/skills'
} else {
    if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
        throw 'Project scope requires -ProjectRoot pointing to the target workspace.'
    }
    $resolvedProject = (Resolve-Path -LiteralPath $ProjectRoot).Path
    $installRoot = Join-Path $resolvedProject '.agents/skills'
}

$pending = @()
foreach ($skillName in $skillNames) {
    $source = Join-Path $packageRoot "skills/$skillName"
    $destination = Join-Path $installRoot $skillName
    if (!(Test-Path -LiteralPath (Join-Path $source 'SKILL.md') -PathType Leaf)) {
        throw "Skill package is incomplete: $skillName"
    }
    foreach ($file in Get-ChildItem -LiteralPath $source -Recurse -File | Where-Object {
        $_.FullName -notmatch '[\\/]__pycache__[\\/]' -and $_.Extension -ne '.pyc'
    }) {
        $relative = $file.FullName.Substring($source.Length).TrimStart([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
        $targetFile = Join-Path $destination $relative
        if (Test-Path -LiteralPath $targetFile) {
            $sourceHash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
            $targetHash = (Get-FileHash -LiteralPath $targetFile -Algorithm SHA256).Hash
            if ($sourceHash -ne $targetHash) {
                throw "An existing Skill file differs; review it before updating: $targetFile"
            }
        } else {
            $pending += [pscustomobject]@{ Source = $file.FullName; Destination = $targetFile }
        }
    }
}

foreach ($item in $pending) {
    $parent = Split-Path -Parent $item.Destination
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
    Copy-Item -LiteralPath $item.Source -Destination $item.Destination
}

foreach ($skillName in $skillNames) {
    $entry = Join-Path $installRoot "$skillName/SKILL.md"
    if (!(Test-Path -LiteralPath $entry -PathType Leaf)) { throw "Skill entry missing after install: $entry" }
}
Write-Output "Installed $($skillNames.Count) BossTodo Skills under $installRoot. Start a new Agent session to load them."

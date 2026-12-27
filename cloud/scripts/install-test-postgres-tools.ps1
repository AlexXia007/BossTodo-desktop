$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$directory = [System.IO.Path]::GetFullPath((Join-Path $root '.runtime\postgres-tools'))
if (-not $directory.StartsWith($root + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'PostgreSQL tool directory must be inside the private workspace.'
}
New-Item -ItemType Directory -Path $directory -Force | Out-Null
$archive = Join-Path $directory 'postgresql-18.6-4-windows-x64-binaries.zip'
$url = 'https://get.enterprisedb.com/postgresql/postgresql-18.6-4-windows-x64-binaries.zip'
# Pinned SHA-256 recorded when this official distribution was verified in the
# isolated Windows fixture. It is not a vendor signature or trust attestation.
$expected = '1DF55002AFE95B945D934C078B13E82C1603FA546731E511D068AA983B4EAD28'
if (-not (Test-Path -LiteralPath $archive)) {
    Invoke-WebRequest -Uri $url -OutFile $archive
}
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $expected) {
    throw 'Archive checksum mismatch. Refusing extraction; inspect or remove only this archive before retrying.'
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($archive)
try {
    foreach ($entry in $zip.Entries) {
        if ($entry.FullName -notmatch '^pgsql/bin/(pg_dump\.exe|pg_restore\.exe|[^/\\]+\.dll)$') { continue }
        $target = [System.IO.Path]::GetFullPath((Join-Path $directory $entry.Name))
        if ([System.IO.Path]::GetDirectoryName($target) -ne $directory) {
            throw 'Unexpected archive entry outside the tool directory.'
        }
        if (Test-Path -LiteralPath $target) {
            $entryStream = $entry.Open()
            $hasher = [System.Security.Cryptography.SHA256]::Create()
            try {
                $entryHash = [System.BitConverter]::ToString($hasher.ComputeHash($entryStream)).Replace('-', '')
            } finally {
                $entryStream.Dispose()
                $hasher.Dispose()
            }
            if ((Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash -ne $entryHash) {
                throw 'Installed PostgreSQL tool does not match the pinned archive. Refusing to execute it.'
            }
        } else {
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target)
        }
    }
} finally {
    $zip.Dispose()
}
& (Join-Path $directory 'pg_dump.exe') --version
if ($LASTEXITCODE -ne 0) { throw 'pg_dump verification failed.' }
& (Join-Path $directory 'pg_restore.exe') --version
if ($LASTEXITCODE -ne 0) { throw 'pg_restore verification failed.' }

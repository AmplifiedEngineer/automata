# Copies the ae Codex agents into Codex's agent folder. It keeps a copy of each file it installs, so
# on the next run it can tell an older shipped version (replaced) from a user's edit (kept unless
# -Force). Agents that no longer ship are removed when the user has not edited them.
# Runs on Windows PowerShell 5.1 and PowerShell 7. Start it with -ExecutionPolicy Bypass, because 5.1
# blocks script files by default on desktop Windows. The flag lasts for that one process.
[CmdletBinding()]
param([switch]$Force)

$ErrorActionPreference = 'Stop'

# Codex reads every agent from one shared folder, so the prefix keeps ours apart from the user's.
# check.mjs fails when this differs from INSTALL_FILE_PREFIX in .github/scripts/codex-agents.mjs.
$prefix = 'ae-'
$pluginRoot = Join-Path $PSScriptRoot (Join-Path '..' (Join-Path '..' '..'))
$source = Join-Path $pluginRoot 'agents'
if (-not (Test-Path -Path $source -PathType Container)) {
    [Console]::Error.WriteLine("agents folder not found: $source. Install the ae plugin and run this script from it.")
    exit 1
}
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
$dest = Join-Path $codexHome 'agents'
$recordDir = Join-Path $codexHome 'ae-agents-installed'
New-Item -ItemType Directory -Force -Path $dest, $recordDir | Out-Null

function Get-Content64([string]$path) {
    [Convert]::ToBase64String([IO.File]::ReadAllBytes($path))
}

# Get-FileHash is missing when PowerShell 7 starts 5.1, because 5.1 inherits the module path of 7.
# Base64 needs -ceq, because -eq ignores case.
function Test-SameFile([string]$a, [string]$b) {
    (Test-Path $a) -and (Test-Path $b) -and ((Get-Content64 $a) -ceq (Get-Content64 $b))
}

# True when the user changed the installed file since this script last wrote it.
function Test-Edited([string]$target, [string]$record) {
    (Test-Path $target) -and -not (Test-SameFile $target $record)
}

$status = 0
foreach ($file in Get-ChildItem -Path $source -Filter '*.toml') {
    $name = $prefix + $file.Name
    $target = Join-Path $dest $name
    $record = Join-Path $recordDir $name
    if (-not (Test-SameFile $file.FullName $target) -and (Test-Edited $target $record) -and -not $Force) {
        [Console]::Error.WriteLine("refused: $target was edited. Run with -Force to replace it.")
        $status = 1
        continue
    }
    Copy-Item -Path $file.FullName -Destination $target -Force
    Copy-Item -Path $file.FullName -Destination $record -Force
    Write-Output "installed: $target"
}

foreach ($record in Get-ChildItem -Path $recordDir -Filter "$prefix*.toml") {
    if (Test-Path (Join-Path $source $record.Name.Substring($prefix.Length))) { continue }
    $target = Join-Path $dest $record.Name
    if ((Test-Edited $target $record.FullName) -and -not $Force) {
        [Console]::Error.WriteLine("kept: $target no longer ships but was edited. Delete it by hand or run with -Force.")
        continue
    }
    Remove-Item -Path $target, $record.FullName -Force -ErrorAction SilentlyContinue
    Write-Output "removed: $target"
}
exit $status

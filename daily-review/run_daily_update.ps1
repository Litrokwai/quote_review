param(
    [Parameter(Mandatory = $false)]
    [string]$Through
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$python = (Get-Command py -ErrorAction Stop).Source
$args = @('-3.12', '-B', (Join-Path $PSScriptRoot 'run_daily_update.py'))
if ($Through) { $args += @('--through', $Through) }
& $python @args
exit $LASTEXITCODE

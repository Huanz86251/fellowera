<# Query the portable project map. Use -PythonExecutable for an existing isolated Python. #>
[CmdletBinding(PositionalBinding = $false)]
param(
    [string]$PythonExecutable = 'python',
    [Parameter(Position = 0, ValueFromRemainingArguments = $true)][string[]]$MapArgs
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
& $PythonExecutable -X utf8 (Join-Path $projectRoot 'tools/project_map.py') --root $projectRoot @MapArgs
exit $LASTEXITCODE

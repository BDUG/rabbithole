# Examples: .\build.ps1 desktop --install-deps; .\build.ps1 vscode
$ErrorActionPreference = 'Stop'
if ($env:PYTHON) {
    $buildPython = $env:PYTHON
} elseif (Test-Path (Join-Path $PSScriptRoot '.venv/Scripts/python.exe')) {
    $buildPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
} elseif ($args -contains '--install-deps' -and $args -notcontains '--dry-run') {
    & python -m venv (Join-Path $PSScriptRoot '.venv')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $buildPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
} else {
    $buildPython = 'python'
}
& $buildPython (Join-Path $PSScriptRoot 'build.py') @args
exit $LASTEXITCODE

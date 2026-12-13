# Examples: .\build.ps1 vscode --install-deps; .\build.ps1 sdks --install-deps
$ErrorActionPreference = 'Stop'
$buildTarget = ''
foreach ($argument in $args) {
    if ($argument -in @('vscode', 'python', 'javascript', 'rust', 'sdks', 'all')) {
        $buildTarget = $argument
        break
    }
}
$needsPythonDeps = ($buildTarget -in @('python', 'sdks', 'all')) -and ($args -contains '--install-deps') -and ($args -notcontains '--dry-run')
if ($env:PYTHON) {
    $buildPython = $env:PYTHON
} elseif (Test-Path (Join-Path $PSScriptRoot '.venv/Scripts/python.exe')) {
    $buildPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
} elseif ($needsPythonDeps) {
    & python -m venv (Join-Path $PSScriptRoot '.venv')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $buildPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
} else {
    $buildPython = 'python'
}
& $buildPython (Join-Path $PSScriptRoot 'build.py') @args
exit $LASTEXITCODE

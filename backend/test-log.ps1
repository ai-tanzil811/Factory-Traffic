$ErrorActionPreference = "Continue"
$output = & npm.cmd test 2>&1
$exitCode = $LASTEXITCODE
$logPath = Join-Path $PSScriptRoot "test-results.log"
$encoding = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllLines($logPath, [string[]]$output, $encoding)
$output
exit $exitCode

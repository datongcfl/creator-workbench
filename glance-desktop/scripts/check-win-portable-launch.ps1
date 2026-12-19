$ErrorActionPreference = 'Stop'
$exe = $env:WORKBENCH_VERIFY_EXE
$profileDir = $env:WORKBENCH_VERIFY_PROFILE
$version = $env:WORKBENCH_VERIFY_VERSION
$diagnosticsPath = Join-Path $profileDir 'runtime-diagnostics.json'
$process = $null
try {
    # This is the normal packaged entry point. Use only a fresh CI profile and no real CLI config.
    $argsForApp = @(
        "--user-data-dir=`"$profileDir`""
        '--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost"'
    )
    $process = Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) -ArgumentList $argsForApp -PassThru
    $deadline = (Get-Date).AddSeconds(35)
    $ready = $false
    do {
        Start-Sleep -Milliseconds 250
        $process.Refresh()
        if ($process.HasExited) { throw 'Packaged Electron exited before a window appeared' }
        if ($process.MainWindowHandle -eq [IntPtr]::Zero -or $process.MainWindowTitle -ne 'GitHub 工作台') { continue }
        if (-not (Test-Path -LiteralPath $diagnosticsPath -PathType Leaf)) { continue }
        $diagnostics = Get-Content -Raw -LiteralPath $diagnosticsPath | ConvertFrom-Json
        $ready = $diagnostics.appRunning -eq $true -and $diagnostics.appPid -eq $process.Id -and $diagnostics.appVersion -eq $version
    } while (-not $ready -and (Get-Date) -lt $deadline)
    if (-not $ready) { throw 'Packaged app did not open the expected window and bind the isolated profile' }
    if ($diagnostics.account.bound -ne $false -or $diagnostics.policy.readOnly -ne $true -or $diagnostics.policy.allowGitHubWrites -ne $false) {
        throw 'Package startup did not remain offline, unbound, and read-only'
    }
    if (-not $process.CloseMainWindow() -or -not $process.WaitForExit(12000) -or $process.ExitCode -ne 0) {
        throw 'Packaged app did not close normally'
    }
    $closed = Get-Content -Raw -LiteralPath $diagnosticsPath | ConvertFrom-Json
    if ($closed.appRunning -ne $false -or $closed.appPid -ne $process.Id) { throw 'Packaged app did not persist closed state' }
    Write-Output 'PACKAGED_WINDOW_OPEN_AND_CLOSE_PASSED'
} finally {
    if ($null -ne $process -and -not $process.HasExited) {
        Stop-Process -Id $process.Id -Force
        $null = $process.WaitForExit(5000)
    }
}

param([switch]$NoOpen)
. "$PSScriptRoot\Common.ps1"

$mutex = [Threading.Mutex]::new($false, 'Local\CS2InspectPanelStartup')
$acquired = $false
try {
    try { $acquired = $mutex.WaitOne(10000) }
    catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { throw '控制台启动繁忙，请稍后再试。' }
    $worker = $null
    if (!(Get-InspectProcess $node $panelScript)) {
        $worker = Start-Process $node -ArgumentList "`"$panelScript`"" -WorkingDirectory "$base\web" -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput "$base\logs\web.log" -RedirectStandardError "$base\logs\web-error.log"
    }
    $ready = $false
    for ($attempt = 0; $attempt -lt 25; $attempt++) {
        if ($worker -and $worker.HasExited) { break }
        try {
            $session = Invoke-RestMethod ($panelUrl + 'api/session') -TimeoutSec 2
            if ($session.token -and (Get-InspectProcess $node $panelScript)) { $ready = $true; break }
        } catch { Start-Sleep -Milliseconds 300 }
    }
    if (!$ready) { throw "本地控制台启动失败，请查看 $base\logs\web-error.log。" }
    if (!$NoOpen) { Start-Process $panelUrl }
} finally {
    if ($acquired) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}

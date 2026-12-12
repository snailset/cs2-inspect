param([switch]$KeepPanel)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. "$PSScriptRoot\Common.ps1"

$guard = [Threading.Mutex]::new($false, 'Local\CS2InspectGameUpdate')
$acquired = $false
try {
    try { $acquired = $guard.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { throw '服务正在启动或更新，请稍后停止。' }
    $game = Get-InspectProcess $dedicated '-dedicated'
    if ($game) {
        try { & $node "$base\web\rcon-cli.mjs" quit 2>$null | Out-Null } catch { Write-Verbose "$_" }
        foreach ($entry in $game) {
            $process = Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue
            if ($process -and $process.Path -eq $dedicated -and !$process.WaitForExit(10000)) {
                $process.Kill()
                if (!$process.WaitForExit(5000)) { throw '检视服务端仍在运行，请稍后重试。' }
            }
        }
    }
    $database = Get-InspectProcess $db "$base\data\mariadb.ini"
    if ($database) {
        & $node "$base\web\shutdown.mjs"
        if ($LASTEXITCODE -ne 0) { throw "数据库关闭失败，请查看 $base\logs\mariadb-error.log。" }
        foreach ($entry in $database) {
            $process = Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue
            if ($process -and !$process.WaitForExit(20000)) { throw '数据库仍在保存数据，请稍后检查。' }
        }
    }
    if (!$KeepPanel) {
        Get-InspectProcess $node $panelScript | ForEach-Object { Stop-Process -Id $_.ProcessId }
    }
    Write-Output '本地检视服务已停止。请完全退出检视客户端，再从 Steam 启动官匹。'
} finally {
    if ($acquired) { $guard.ReleaseMutex() }
    $guard.Dispose()
}

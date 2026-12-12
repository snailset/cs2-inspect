param(
    [switch]$OpenPage,
    [ValidateSet('de_dust2','de_mirage','de_inferno','de_nuke','de_overpass','de_ancient','de_anubis','de_train','de_vertigo','de_cache')]
    [string]$Map = 'de_dust2'
)
. "$PSScriptRoot\Common.ps1"

function Start-InspectDatabase {
    $ini = "$base\data\mariadb.ini"
    $databaseProcess = $null
    $port = if ($settings.databasePort) { [int]$settings.databasePort } else { 3307 }
    if (!(Get-InspectProcess $db $ini)) {
        $databaseProcess = Start-Process $db -ArgumentList "--defaults-file=`"$ini`"" -WindowStyle Hidden -PassThru `
            -WorkingDirectory "$base\tools\mariadb-11.4.13-winx64" -RedirectStandardOutput "$base\logs\database-stdout.log" `
            -RedirectStandardError "$base\logs\database-stderr.log"
    }
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        if ($databaseProcess -and $databaseProcess.HasExited) { break }
        try {
            $connection = [Net.Sockets.TcpClient]::new('127.0.0.1', $port)
            $connection.Dispose()
            if (Get-InspectProcess $db $ini) { return }
        } catch { Start-Sleep -Milliseconds 500 }
    }
    throw "本地数据库未就绪，请查看 $base\logs\mariadb-error.log。"
}

$guard = [Threading.Mutex]::new($false, 'Local\CS2InspectGameUpdate')
$acquired = $false
try {
    try { $acquired = $guard.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { throw '检视服正在启动或更新，请稍后再试。' }
    if (!$insideUpdateValidation -and (Test-Path -LiteralPath "$base\backups\pending-game-update.txt")) {
        throw '上次更新中断，请先运行更新检视服查看恢复路径。'
    }
    if (!(Test-Path -LiteralPath "$base\server\game\csgo\maps\$Map.vpk")) { throw "缺少地图 $Map。" }
    Assert-InspectIsolation
    & "$PSScriptRoot\Open-Panel.ps1" -NoOpen:(!$OpenPage)
    Start-InspectDatabase
    if (!(Get-InspectProcess $dedicated '-dedicated')) {
        $arguments = "-dedicated -insecure -console -condebug -conclearlog -usercon -ip 127.0.0.1 -port 27015 -maxplayers 2 +sv_lan 1 +game_type 0 +game_mode 0 +map $Map +exec inspect_server.cfg"
        Start-Process $dedicated -ArgumentList $arguments -WorkingDirectory "$base\server\game" -WindowStyle Hidden
    }
    & $node "$base\web\wait-server.mjs"
    if ($LASTEXITCODE -ne 0 -or !(Get-InspectProcess $dedicated '-dedicated')) {
        throw "服务器未完成地图加载，请查看 $base\logs 和服务端 console.log。"
    }
    if (Test-Path -LiteralPath "$base\backups\awaiting-game-validation.txt") {
        & "$PSScriptRoot\Update-Game.ps1" -ConfirmDeferred
    }
    Write-Output "检视服已就绪，控制台地址 $panelUrl"
} finally {
    if ($acquired) { $guard.ReleaseMutex() }
    $guard.Dispose()
}

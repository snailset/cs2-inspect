param(
    [switch]$ServicesOnly,
    [switch]$OpenPage,
    [string]$Map = 'de_dust2'
)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. "$PSScriptRoot\Common.ps1"
$clients = @(Get-CimInstance Win32_Process -Filter "Name='cs2.exe'" | Where-Object { $_.ExecutablePath -ne $dedicated })
if (!$ServicesOnly -and @($clients | Where-Object { $_.CommandLine -notmatch '(^|\s)-insecure(\s|$)' }).Count) {
    throw '请先退出当前普通模式的 CS2，再启动本地检视。'
}
& "$PSScriptRoot\Start-Services.ps1" -Map $Map -OpenPage:$OpenPage
if ($ServicesOnly) { return }
if (!$clients.Count) {
    Start-Process $settings.steamExe -ArgumentList '-applaunch 730 -insecure -console +connect 127.0.0.1:27015' -WindowStyle Hidden
} else {
    Write-Output '检视客户端已经运行。如尚未连接，请使用页面上的连接指令。'
}

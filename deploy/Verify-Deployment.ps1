param([Parameter(Mandatory=$true)][string]$InstallRoot, [switch]$Online)
$ErrorActionPreference = 'Stop'
$install = (Resolve-Path -LiteralPath $InstallRoot).ProviderPath
. "$install\scripts\Common.ps1"
if ($base -ine $install) { throw '安装根目录与脚本路径不一致。' }
$pluginRoot = 'server\game\csgo\addons\counterstrikesharp\plugins'
$required = @(
    'web\server.mjs', 'web\node_modules\mysql2\package.json', 'web\index.html', '使用说明.md',
    'data\secrets.json', 'data\profile.json', 'data\mariadb\mysql', 'server\game\bin\win64\cs2.exe',
    'scripts\Update-Game.ps1', 'scripts\Update-Files.ps1', 'scripts\Update-CounterStrikeSharp.ps1',
    "$pluginRoot\LocalInspectBridge\LocalInspectBridge.dll", "$pluginRoot\WeaponPaints\WeaponPaints.dll"
)
foreach ($relative in $required) {
    if (!(Test-Path -LiteralPath (Join-Path $base $relative))) { throw "缺少文件 $relative" }
}
if (Test-Path -LiteralPath "$base\backups\pending-game-update.txt") { throw '上次更新中断，请先检查恢复目录。' }

# Steam may have updated since installation. Compare with this build's independent copy.
$source = $settings.sourceGamePath
$gameinfo = 'game\csgo\gameinfo.gi'
$original = [IO.File]::ReadAllText((Join-Path $source $gameinfo))
$local = [IO.File]::ReadAllText("$base\server\$gameinfo")
$loader = '(?im)^[ \t]*Game[ \t]+csgo/addons/metamod\b'
if ($original -match $loader -or [regex]::Matches($local, $loader).Count -ne 1) {
    throw '请检查原版与检视服的 Metamod 加载路径。'
}
$reference = "$base\backups\gameinfo-upstream.gi"
if (!(Test-Path -LiteralPath $reference)) { $reference = "$base\backups\server-gameinfo-original.gi" }
if ([IO.File]::ReadAllText($reference) -cne $original) { throw 'gameinfo.gi 已更新，请运行更新检视服.cmd。' }
foreach ($relative in 'game\csgo\steam.inf','game\bin\win64\cs2.exe','game\csgo\bin\win64\client.dll','game\csgo\bin\win64\server.dll') {
    $current = (Get-FileHash -LiteralPath (Join-Path $source $relative)).Hash
    $copy = (Get-FileHash -LiteralPath "$base\server\$relative").Hash
    if ($current -ine $copy) { throw "Steam 与检视服的 $relative 不一致，请运行更新检视服.cmd。" }
}
$cfg = [IO.File]::ReadAllText("$base\server\game\csgo\cfg\inspect_server.cfg")
if ($cfg -notmatch '(?m)^sv_infinite_ammo 2\s*$' -or $cfg -notmatch '(?m)^sv_lan 1\s*$') {
    throw '检视服换弹或局域网配置不正确。'
}
Assert-InspectIsolation
Write-Host '安装文件、当前游戏版本、关键文件哈希、服务端配置及防火墙检查通过。'
if (Test-Path -LiteralPath "$base\backups\awaiting-game-validation.txt") {
    Write-Host '文件已同步，等待下次启动时确认地图与插件。'
}
if ($Online) {
    & $node "$base\web\verify-deployment.mjs"
    if ($LASTEXITCODE -ne 0) { throw '在线验收未通过。' }
}

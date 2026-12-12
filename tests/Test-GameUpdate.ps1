param([string]$TempRoot='D:\codex')
$ErrorActionPreference = 'Stop'
$fixture = Join-Path $TempRoot ('cs2-update-test-' + [guid]::NewGuid().ToString('N'))
$base = Join-Path $fixture 'inspect'
$server = Join-Path $base 'server'
$library = Join-Path $fixture 'Steam library\steamapps'
$source = Join-Path $library 'common\CS2'
$manifest = Join-Path $library 'appmanifest_730.acf'
$gi = 'game\csgo\gameinfo.gi'
$versionFile = 'game\csgo\steam.inf'
$map = 'game\csgo\maps\de_dust2.vpk'
$plugin = 'game\csgo\addons\metamod\plugin.dll'
$cfg = 'game\csgo\cfg\gamemode_casual_server.cfg'
$updater = Join-Path $base 'scripts\Update-Game.ps1'
$cache = Join-Path $fixture 'update temp'
$batches = Join-Path $cache 'cs2-inspect-game-updates'

function Put([string]$name, [string]$value) {
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($name)) | Out-Null
    [IO.File]::WriteAllText($name,$value)
}
function Assert-True([bool]$ok, [string]$message) { if (!$ok) { throw $message } }
function Expect-Failure([scriptblock]$action, [string]$expected) {
    try { & $action } catch { if ($_ -notmatch $expected) { throw }; return }
    throw "Expected failure matching $expected"
}
$acf = @'
"appid" "730"
"installdir" "CS2"
"StateFlags" "4"
"buildid" "1234"
'@
$nl = [Environment]::NewLine
$vanilla = "   Game_LowViolence csgo_lv // comment" + $nl
$legacy = $vanilla.Replace('csgo_lv', ('csgo_lv' + $nl + ([string][char]9)*3 + 'Game' + [char]9 + 'csgo/addons/metamod'))
$freshGi = $vanilla + '   Game platform' + $nl
$oldInf = "PatchVersion=1.1$nl" + "ServerVersion=11$nl"
$newInf = "PatchVersion=1.2$nl" + "ServerVersion=12$nl"
Put $updater ''
Copy-Item -LiteralPath "$PSScriptRoot\..\runtime\scripts\Update-Files.ps1" -Destination "$base\scripts"
Copy-Item -LiteralPath "$PSScriptRoot\..\runtime\scripts\Update-Game.ps1" -Destination $updater -Force
$helper = Join-Path $base 'scripts\Update-CounterStrikeSharp.ps1'
Copy-Item -LiteralPath "$PSScriptRoot\..\runtime\scripts\Update-CounterStrikeSharp.ps1" -Destination $helper
# Serve the two tiny package fixtures through the real download/checksum/staging code.
Add-Content -Encoding UTF8 -LiteralPath $helper -Value @'
function Invoke-RestMethod($Uri,$TimeoutSec,$ErrorAction) {
    if (Test-Path "$base\network-error") { throw 'fixture network offline' }
    $v = if ($Uri -like '*/latest') { [IO.File]::ReadAllText("$base\latest") } else { ($Uri -split '/v')[-1] }
    $name = "counterstrikesharp-with-runtime-windows-$v.zip"
    $zip = Get-Item -LiteralPath "$base\$name"
    $hash = (Get-FileHash -LiteralPath $zip.FullName).Hash
    if (Test-Path "$base\bad-digest") { $hash = '0' * 64 }
    @{ tag_name="v$v"; assets=@(@{name=$name;size=$zip.Length;digest="sha256:$hash";browser_download_url="https://github.com/roflmuffin/CounterStrikeSharp/releases/download/v$v/$name"}) }
}
function Invoke-WebRequest($Uri,[switch]$UseBasicParsing,$OutFile,$TimeoutSec,$ErrorAction) {
    Copy-Item -LiteralPath (Join-Path $base ($Uri -split '/')[-1]) -Destination $OutFile
}
function Get-InstalledCssVersion($root) { [version][IO.File]::ReadAllText("$root\api\CounterStrikeSharp.API.dll") }
function Test-UpdatedServer([version]$expected) {
    if (Test-Path "$base\no-start") { throw 'deferred update attempted to start services' }
    Confirm-InspectRuntime $expected
}
function Confirm-InspectRuntime([version]$expected) {
    if ((Get-InstalledCssVersion $cssRoot) -ne $expected -or (Test-Path "$base\fail-start")) { throw 'fixture startup failed' }
}
'@
$css = "$server\game\csgo\addons\counterstrikesharp"
$parts = @('api\CounterStrikeSharp.API.dll','bin\win64\counterstrikesharp.dll','gamedata\gamedata.json','dotnet\fixture.dll')
$protected = @('plugins\WeaponPaints\WeaponPaints.dll','configs\plugins\WeaponPaints\WeaponPaints.json','gamedata\custom.json','shared\local.dll')
Add-Type -AssemblyName System.IO.Compression.FileSystem
foreach ($v in '1.0.380','1.0.381') {
    $pkg = "$fixture\package-$v"
    foreach ($part in ($parts + $protected)) { Put "$pkg\addons\counterstrikesharp\$part" $v }
    if ($v -eq '1.0.381') { Put "$pkg\addons\counterstrikesharp\api\new.dll" $v }
    [IO.Compression.ZipFile]::CreateFromDirectory($pkg,"$base\counterstrikesharp-with-runtime-windows-$v.zip")
}
foreach ($part in $parts) { Put "$css\$part" '1.0.380' }
foreach ($part in $protected) { Put "$css\$part" 'user copy' }
Put "$base\latest" '1.0.380'
Put "$base\data\settings.json" (@{sourceGamePath=$source;tempRoot=$cache} | ConvertTo-Json)
Put "$base\data\outfit-groups.json" 'fixture outfit'
Put "$base\backups\server-gameinfo-original.gi" $vanilla
Put "$server\$gi" $legacy
Put "$source\$gi" $freshGi
Put "$source\game\bin\win64\cs2.exe" 'fixture executable'
Put "$server\$map" 'old map'
Put "$source\$map" 'new fixture map'
Put "$server\$plugin" 'inspect plugin'
Put "$source\$plugin" 'client plugin'
Put "$server\$cfg" 'inspect config'
Put "$source\$cfg" 'client config'
Put "$server\$versionFile" $oldInf
Put "$source\$versionFile" $newInf
Put $manifest ($acf.Replace('"4"','"2"'))
Expect-Failure { & $updater } 'Steam'
Put $manifest $acf
& $updater -CheckOnly
Assert-True (([IO.File]::ReadAllText("$server\$gi") -ceq $legacy) -and !(Test-Path $batches)) 'Dry run wrote files'
Put "$server\$gi" ($legacy + 'custom override')
Expect-Failure { & $updater } 'gameinfo.gi'
Assert-True (!(Test-Path $batches)) 'Gameinfo conflict should fail before copying'
Put "$server\$gi" $legacy
Put "$batches\another-batch\keep.txt" 'other recovery data'
[IO.File]::SetAttributes("$server\$map", [IO.FileAttributes]::ReadOnly)
# Lock the last file so earlier changes must be rolled back after a partial update.
$lock = [IO.File]::Open("$server\$versionFile", 'Open', 'Read', 'Read')
try { Expect-Failure { & $updater } 'Delete' } finally { $lock.Dispose() }
Assert-True (([IO.File]::ReadAllText("$server\$map") -ceq 'old map') -and ([IO.File]::ReadAllText("$server\$gi") -ceq $legacy)) 'Rollback lost old files'
Assert-True ([bool]([IO.File]::GetAttributes("$server\$map") -band [IO.FileAttributes]::ReadOnly)) 'Rollback lost read-only attribute'
Assert-True (!(Test-Path "$server\game\bin\win64\cs2.exe") -and !(Test-Path "$base\backups\gameinfo-upstream.gi")) 'Rollback left new files'
Assert-True (@(Get-ChildItem -Force -LiteralPath $batches).Count -eq 1) 'Completed rollback left its batch'
& $updater
$result = [IO.File]::ReadAllText("$server\$gi")
Assert-True (($result -match 'Game platform') -and ([regex]::Matches($result,'csgo/addons/metamod').Count -eq 1)) 'Gameinfo merge failed'
Assert-True (([IO.File]::ReadAllText("$server\$map") -ceq 'new fixture map') -and ([IO.File]::ReadAllText("$server\$versionFile") -ceq $newInf)) 'Game update missing'
Assert-True (([IO.File]::ReadAllText("$server\$plugin") -ceq 'inspect plugin') -and ([IO.File]::ReadAllText("$server\$cfg") -ceq 'inspect config')) 'Overwrote local files'
Assert-True (([IO.File]::ReadAllText("$source\$gi") -ceq $freshGi) -and ([IO.File]::ReadAllText("$base\data\outfit-groups.json") -ceq 'fixture outfit')) 'Source or outfit changed'
Assert-True (@(Get-ChildItem -Force -LiteralPath $batches).Count -eq 1 -and [IO.File]::ReadAllText("$batches\another-batch\keep.txt") -ceq 'other recovery data') 'Success did not clean only the current batch'
Assert-True (!(Test-Path "$base\backups\game-updates")) 'Wrote a permanent game update backup'
& $updater
Assert-True (@(Get-ChildItem -Force -LiteralPath $batches).Count -eq 1) 'Repeat update created an unnecessary backup'

# The Steam game is already synchronized. Only a framework update is available.
Put "$base\latest" '1.0.381'
Put "$base\data\database\fixture.ibd" 'private data'
& $updater -CheckOnly
Assert-True (([IO.File]::ReadAllText("$css\$($parts[0])") -ceq '1.0.380') -and @(Get-ChildItem -Force $batches).Count -eq 1) 'CSS dry run wrote files'
Put "$base\network-error" ''
Expect-Failure { & $updater } 'fixture network offline'
[IO.File]::Delete("$base\network-error")
Put "$base\bad-digest" ''
Expect-Failure { & $updater } 'SHA256|校验失败'
[IO.File]::Delete("$base\bad-digest")
Put "$css\$($parts[2])" 'custom gamedata'
Expect-Failure { & $updater } '自定义框架文件'
Assert-True ([IO.File]::ReadAllText("$css\$($parts[2])") -ceq 'custom gamedata') 'Custom gamedata overwritten'
Put "$css\$($parts[2])" '1.0.380'
# Local edits between download and replacement must survive preflight, even after staging.
& {
    function Write-Progress($Activity,$Status,$PercentComplete,[switch]$Completed) {
        if ($Status -like '*gamedata.json') { Put "$css\gamedata\gamedata.json" 'newer local edit' }
    }
    Expect-Failure { & $updater } '框架文件发生变化'
}
Assert-True ([IO.File]::ReadAllText("$css\gamedata\gamedata.json") -ceq 'newer local edit') 'Lost framework edit made after preflight'
Put "$css\gamedata\gamedata.json" '1.0.380'
Put "$base\fail-start" ''
Expect-Failure { & $updater } 'fixture startup failed'
foreach ($part in $parts) { Assert-True ([IO.File]::ReadAllText("$css\$part") -ceq '1.0.380') "Rollback lost $part" }
Assert-True (!(Test-Path "$css\api\new.dll")) 'Rollback left new framework file'
[IO.File]::Delete("$base\fail-start")
& $updater
foreach ($part in ($parts + 'api\new.dll')) { Assert-True ([IO.File]::ReadAllText("$css\$part") -ceq '1.0.381') "Failed to upgrade $part" }
foreach ($part in $protected) { Assert-True ([IO.File]::ReadAllText("$css\$part") -ceq 'user copy') "Overwrote $part" }
Assert-True ([IO.File]::ReadAllText("$base\data\database\fixture.ibd") -ceq 'private data' -and [IO.File]::ReadAllText("$base\data\outfit-groups.json") -ceq 'fixture outfit') 'Lost user data'
& $updater
Assert-True (@(Get-ChildItem -Force $batches).Count -eq 1) 'Left download or archive after CSS update'

# Deferred validation must retain old files until the first successful panel start.
$awaiting = "$base\backups\awaiting-game-validation.txt"
$pendingMarker = "$base\backups\pending-game-update.txt"
Put "$base\no-start" ''
Put "$source\$map" 'deferred map'
Expect-Failure { & $updater -CheckOnly -DeferValidation } '只能选择一种'
& $updater -DeferValidation
$deferred = [IO.File]::ReadAllText($awaiting)
Assert-True (([IO.File]::ReadAllText("$deferred\server\$map") -ceq 'new fixture map') -and !(Test-Path $pendingMarker)) 'Deferred upgrade lost recovery batch or still blocks startup'
Assert-True ([IO.File]::ReadAllText("$server\$map") -ceq 'deferred map') 'Deferred update did not apply files'
Expect-Failure { & $updater } '等待启动验证'
& $updater -CheckOnly
Put "$base\network-error" ''
Put "$base\fail-start" ''
Expect-Failure { & $updater -ConfirmDeferred } 'fixture startup failed'
Assert-True ((Test-Path $awaiting) -and (Test-Path "$deferred\changes.txt")) 'Failed delayed startup destroyed backup'
[IO.File]::Delete("$base\fail-start")
Put $awaiting "$batches\another-batch"
Expect-Failure { & $updater -ConfirmDeferred } '路径无效'
Assert-True (Test-Path "$batches\another-batch\keep.txt") 'Altered marker deleted unrelated directory'
Put $awaiting $deferred
& $updater -ConfirmDeferred
& $updater -ConfirmDeferred
Assert-True (!(Test-Path $awaiting) -and !(Test-Path $deferred)) 'Successful validation retained its backup'
[IO.File]::Delete("$base\network-error")
[IO.File]::Delete("$base\no-start")

# Hold the updated map open while the final version-file replacement fails.
# Recovery must keep the original map available if it cannot put it back.
Put "$source\$map" 'another map revision'
Put "$source\$versionFile" ($newInf.Replace('1.2','1.3'))
$locks = @{ mapFile = $null }
$lock = [IO.File]::Open("$server\$versionFile", 'Open', 'Read', 'Read')
try {
    & {
        function Write-Progress($Activity,$Status,$PercentComplete,[switch]$Completed) {
            if ($Status -like '*steam.inf') { $locks.mapFile = [IO.File]::Open("$server\$map", 'Open', 'Read', 'Read') }
        }
        Expect-Failure { & $updater } 'cs2-inspect-game-updates.*de_dust2'
    }
} finally {
    $lock.Dispose()
    if ($locks.mapFile) { $locks.mapFile.Dispose() }
}
$retained = @(Get-ChildItem -LiteralPath $batches -Directory -Filter '1234-*')
Assert-True ($retained.Count -eq 1 -and [IO.File]::ReadAllText((Join-Path $retained[0].FullName "server\$map")) -ceq 'deferred map') 'Partial rollback lost the recovery copy'
Expect-Failure { & $updater } '上次更新中断'
Write-Host 'PASS: verified game and framework updates, concurrent edit protection, deferred validation, rollback, recovery and idempotence.'

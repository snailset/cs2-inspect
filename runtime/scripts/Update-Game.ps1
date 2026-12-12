param(
    [switch]$CheckOnly,
    [string]$SourceGamePath,
    [switch]$DeferValidation,
    [switch]$ConfirmDeferred
)
$ErrorActionPreference = 'Stop'
$base = Split-Path -Parent $PSScriptRoot
$server = Join-Path $base 'server'
$backups = Join-Path $base 'backups'
$gi = 'game\csgo\gameinfo.gi'
$versionFile = 'game\csgo\steam.inf'
$exe = 'game\bin\win64\cs2.exe'
$cssRoot = Join-Path $server 'game\csgo\addons\counterstrikesharp'
. "$PSScriptRoot\Update-Files.ps1"
. "$PSScriptRoot\Update-CounterStrikeSharp.ps1"

function Get-SteamBuild {
    $acf = [IO.File]::ReadAllText($manifest)
    $fields = @{}
    foreach ($m in [regex]::Matches($acf, '(?m)^\s*"(appid|installdir|StateFlags|buildid)"\s+"([^"]+)"')) {
        $fields[$m.Groups[1].Value] = $m.Groups[2].Value
    }
    if ($fields.appid -ne '730' -or $fields.installdir -ne (Split-Path -Leaf $source) -or
        $fields.StateFlags -ne '4' -or $fields.buildid -notmatch '^\d+$') {
        throw 'Steam 尚未完成此 CS2 安装的更新。请在 Steam 下载页确认完成后重试。'
    }
    return $fields.buildid
}

function Add-Metamod([string]$vanilla) {
    $anchor = [regex]'(?im)^([ \t]*)(Game_LowViolence[ \t]+csgo_lv\b[^\r\n]*)(\r?\n)'
    if ($anchor.Matches($vanilla).Count -ne 1 -or $vanilla -match '(?im)^\s*Game\s+csgo/addons/metamod\b') {
        throw '新版 gameinfo.gi 的搜索路径需要人工检查。'
    }
    return $anchor.Replace($vanilla, { param($m)
        return $m.Value + $m.Groups[1].Value + "Game" + [char]9 + 'csgo/addons/metamod' + $m.Groups[3].Value
    })
}

function Add-Entry($from, $to, $name, $content, $beforeHash = $null) {
    $entries.Add([pscustomobject]@{From=$from; To=$to; Name=$name; Content=$content; BeforeHash=$beforeHash; HadOriginal=$false})
}

function Assert-Stopped {
    foreach ($p in @(Get-Process -Name cs2 -ErrorAction SilentlyContinue)) {
        if (!$p.Path -or $p.Path -in @("$server\$exe","$source\$exe")) { throw '请先退出 CS2，并在检视网页停止检视服务，再运行更新。' }
    }
}

function Add-GameFiles {
    $upstreamPath = Join-Path $backups 'gameinfo-upstream.gi'
    $reference = $upstreamPath
    if (!(Test-Path -LiteralPath $reference)) { $reference = Join-Path $backups 'server-gameinfo-original.gi' }
    foreach ($path in @("$source\$gi","$source\$versionFile","$server\$gi",$reference,$upstreamPath)) { Assert-NoLink $path }
    $oldGi = [IO.File]::ReadAllText($reference)
    $newGi = [IO.File]::ReadAllText("$source\$gi")
    $localGi = if ([IO.File]::Exists("$server\$gi")) { [IO.File]::ReadAllText("$server\$gi") } else { '' }
    $merged = Add-Metamod $newGi
    $legacyGi = [regex]::Replace($oldGi,'(Game_LowViolence\s+csgo_lv)', {
        param($m) return $m.Value + [Environment]::NewLine + ([string][char]9)*3 + 'Game' + [char]9 + 'csgo/addons/metamod'
    })
    if ($oldGi -cne $newGi -or $localGi -notmatch '(?im)^[ \t]*Game[ \t]+csgo/addons/metamod\b') {
        if ($localGi -cne $merged) {
            if ($localGi -and $localGi -cne $oldGi -and $localGi -cne $newGi -and
                $localGi -cne $legacyGi -and $localGi -cne (Add-Metamod $oldGi)) {
                throw '服务端 gameinfo.gi 有自定义内容，需要人工合并。本次尚未复制文件。'
            }
            Add-Entry $null "$server\$gi" "server\$gi" $merged
        }
        if ($oldGi -cne $newGi) { Add-Entry "$source\$gi" $upstreamPath 'backups\gameinfo-upstream.gi' $null }
    }
    $inf = [IO.File]::ReadAllText("$source\$versionFile")
    if ($inf -notmatch '(?m)^PatchVersion=([^\r\n]+)' -or $inf -notmatch '(?m)^ServerVersion=\d+\s*$') { throw 'Steam 中的 CS2 版本文件不完整。' }
    $version = [regex]::Match($inf,'(?m)^PatchVersion=([^\r\n]+)').Groups[1].Value
    Write-Host "正在检查 Steam CS2 $version（Build $build）与本地检视服的差异……"
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push('')
    while ($pending.Count) {
        $rel = $pending.Pop()
        foreach ($item in [IO.DirectoryInfo]::new([IO.Path]::Combine($source,$rel)).EnumerateFileSystemInfos()) {
            $r = [IO.Path]::Combine($rel,$item.Name)
            if ($item.Name -match '^(addons|_iconcache|save|replays|rpt|logs|screenshots|workshop)$|^~vss' -or
                $r -match '\.(log|dmp|iic|dem)$|(^|\\)ServerConfig\.vdf$|^game\\csgo\\cfg\\(server|inspect_server|autoexec|gamemode_.+_server)\.cfg$' -or $r -eq $gi) { continue }
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "原版目录含链接，请检查：$r" }
            $dst = Join-Path $server $r
            if (([IO.File]::Exists($dst) -or [IO.Directory]::Exists($dst)) -and
                ([IO.File]::GetAttributes($dst) -band [IO.FileAttributes]::ReparsePoint)) { throw "检视服目录含链接，请检查：$r" }
            if ($item -is [IO.DirectoryInfo]) {
                if ([IO.File]::Exists($dst)) { throw "目标目录被同名文件占用：$r" }
                $pending.Push($r)
                continue
            }
            if ([IO.Directory]::Exists($dst)) { throw "目标文件被同名目录占用：$r" }
            $file = [IO.FileInfo]::new($dst)
            if ($r -eq $versionFile) { continue }
            if ($file.Exists -and $file.Length -eq $item.Length) {
                if ($file.LastWriteTimeUtc -eq $item.LastWriteTimeUtc) { continue }
                if ((Get-Digest $item.FullName) -ceq (Get-Digest $dst)) { continue }
            }
            Add-Entry $item.FullName $dst "server\$r" $null
        }
    }
    $serverInf = Join-Path $server $versionFile
    if (![IO.File]::Exists($serverInf) -or [IO.File]::ReadAllText($serverInf) -cne $inf) {
        Add-Entry "$source\$versionFile" $serverInf "server\$versionFile" $null
    }
    return $version
}

if (($ConfirmDeferred -and ($CheckOnly -or $DeferValidation -or $SourceGamePath)) -or ($CheckOnly -and $DeferValidation)) {
    throw '检查、延迟启动验证、完成启动验证三种模式只能选择一种。'
}
$config = $null
$settings = Join-Path $base 'data\settings.json'
if (Test-Path -LiteralPath $settings) { $config = Get-Content -Raw -Encoding UTF8 -LiteralPath $settings | ConvertFrom-Json }
$tempRoot = if ($config.tempRoot) { $config.tempRoot } else { 'D:\codex' }
$archiveRoot = [IO.Path]::GetFullPath((Join-Path $tempRoot 'cs2-inspect-game-updates'))
Assert-NoLink $server
Assert-NoLink $backups
$mutex = [Threading.Mutex]::new($false, 'Local\CS2InspectGameUpdate')
$owned = $false
$stage = $null
try {
    try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if (!$owned) { throw '另一个检视服更新正在进行。' }
    $marker = Join-Path $backups 'pending-game-update.txt'
    Assert-NoLink $marker
    if ([IO.File]::Exists($marker)) { throw "上次更新中断，请检查恢复目录：$([IO.File]::ReadAllText($marker))。恢复后移除 $marker 再运行。" }
    $awaiting = Join-Path $backups 'awaiting-game-validation.txt'
    Assert-NoLink $awaiting
    if ($ConfirmDeferred) {
        Confirm-DeferredUpdate
        return
    }
    if ([IO.File]::Exists($awaiting)) {
        $message = "上次更新等待启动验证，请先从检视网页启动一次。恢复目录：$([IO.File]::ReadAllText($awaiting))"
        if (!$CheckOnly) { throw $message }
        Write-Host $message
    }

    if (!$SourceGamePath) {
        if ($config) {
            $SourceGamePath = $config.sourceGamePath
        } else {
            $old = Get-Content -Raw -Encoding UTF8 -LiteralPath "$backups\original-game-hashes.json" | ConvertFrom-Json
            $entry = @($old | Where-Object { $_.Path -like "*\$gi" }) | Select-Object -First 1
            if ($entry) { $SourceGamePath = $entry.Path.Substring(0, $entry.Path.Length - $gi.Length - 1) }
        }
    }
    if (!$SourceGamePath -or !(Test-Path -LiteralPath $SourceGamePath -PathType Container)) {
        throw '找不到 Steam 游戏目录。可用 -SourceGamePath 指定 Steam 库中 CS2 的目录。'
    }
    $source = (Get-Item -LiteralPath $SourceGamePath).FullName.TrimEnd('\')
    Assert-NoLink $source
    if (($base+'\').StartsWith($source+'\', [StringComparison]::OrdinalIgnoreCase) -or
        ($source+'\').StartsWith($base+'\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Steam 原版与检视服目录必须独立。' }
    if (!(Test-Path -LiteralPath "$source\$exe" -PathType Leaf) -or
        !(Test-Path -LiteralPath "$server\game\csgo\addons\metamod" -PathType Container)) { throw '原版游戏或检视服路径不完整。' }
    $manifest = Join-Path (Split-Path -Parent (Split-Path -Parent $source)) 'appmanifest_730.acf'
    $build = Get-SteamBuild
    $installed = Get-InstalledCssVersion $cssRoot
    try { $release = Get-CssRelease } catch { throw "无法检查 CounterStrikeSharp 官方稳定版，请检查网络后重试。原因：$_" }
    $upgrade = $release.Version -gt $installed
    $expected = if ($upgrade) { $release.Version } else { $installed }
    Write-Host "CounterStrikeSharp 本机 $installed，官方稳定版 $($release.Version)。"
    $entries = [Collections.Generic.List[object]]::new()
    $version = Add-GameFiles
    if ((Get-SteamBuild) -ne $build) { throw '扫描期间 Steam 版本发生变化，请重新运行。' }
    if (!$entries.Count -and !$upgrade) { Write-Host "CS2 $version 和 CounterStrikeSharp $installed 无需更新。"; return }
    if ($CheckOnly) {
        Write-Host "待同步游戏文件：$($entries.Count)。"
        $entries | ForEach-Object { Write-Output $_.Name }
        if ($upgrade) { Write-Host "待升级 CounterStrikeSharp：$installed → $expected。" }
        return
    }

    Assert-Stopped
    foreach ($protected in @($source,$base)) {
        if (($archiveRoot+'\').StartsWith($protected+'\', [StringComparison]::OrdinalIgnoreCase)) { throw '临时备份目录位于安装目录中。' }
    }
    Assert-NoLink $archiveRoot
    $batchName = "$build-" + [guid]::NewGuid().ToString('N')
    if ($upgrade) {
        $stageName = "$batchName-packages"
        $stage = Join-Path $archiveRoot $stageName
        [IO.Directory]::CreateDirectory($stage) | Out-Null
        Write-Host "正在校验官方安装包并准备升级至 $expected……"
        Add-CssFiles $installed $release $stage
    }
    Assert-UpdateSpace
    Assert-Stopped
    if ((Get-SteamBuild) -ne $build) { throw '准备期间 Steam 版本发生变化，请重新运行。' }
    Install-UpdateBatch
    if ($DeferValidation) { Write-Host "文件同步校验通过，等待下次启动检视时验证地图和插件。备份：$archiveRoot\$batchName" }
} finally {
    if ($stage -and [IO.Directory]::Exists($stage)) { Clear-UpdateBatch $archiveRoot $stageName }
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}

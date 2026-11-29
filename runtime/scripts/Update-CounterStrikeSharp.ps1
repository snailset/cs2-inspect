# Loaded by Update-Game.ps1. Both components share a backup and rollback transaction.
function Get-CssRelease([string]$ref = 'latest') {
    $repo = 'roflmuffin/CounterStrikeSharp'
    $release = Invoke-RestMethod "https://api.github.com/repos/$repo/releases/$ref" -TimeoutSec 25 -ErrorAction Stop
    if ($release.draft -or $release.prerelease -or $release.tag_name -cnotmatch '^v(\d+\.\d+\.\d+)$') {
        throw 'CounterStrikeSharp 发布信息无效。'
    }
    $number = $Matches[1]
    $name = "counterstrikesharp-with-runtime-windows-$number.zip"
    $asset = @($release.assets | Where-Object { $_.name -ceq $name })
    $url = "https://github.com/$repo/releases/download/v$number/$name"
    if ($asset.Count -ne 1 -or $asset[0].browser_download_url -cne $url -or
        $asset[0].digest -notmatch '^sha256:([0-9a-f]{64})$' -or $asset[0].size -le 0) {
        throw '官方 Windows 安装包或 SHA256 缺失。'
    }
    [pscustomobject]@{Version=[version]$number; Name=$name; Url=$url; Hash=$asset[0].digest.Substring(7); Size=[long]$asset[0].size}
}

function Get-InstalledCssVersion([string]$root) {
    $dll = Join-Path $root 'api\CounterStrikeSharp.API.dll'
    Assert-NoLink $dll
    $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($dll)
    if ($v.FileMajorPart -le 0) { throw "无法识别 CounterStrikeSharp 版本：$dll" }
    [version]::new($v.FileMajorPart,$v.FileMinorPart,$v.FileBuildPart)
}

function Save-CssPackage($release,[string]$directory) {
    $file = Join-Path $directory $release.Name
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest $release.Url -UseBasicParsing -OutFile $file -TimeoutSec 180 -ErrorAction Stop
    $stream = [IO.File]::OpenRead($file)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hex = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') }
    finally { $sha.Dispose(); $stream.Dispose() }
    if ($hex -ine $release.Hash -or [IO.FileInfo]::new($file).Length -ne $release.Size) {
        throw "官方安装包校验失败：$($release.Name)"
    }
    return $file
}

function Get-ZipDigest($entry) {
    $stream = $entry.Open()
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [Convert]::ToBase64String($sha.ComputeHash($stream)) }
    finally { $sha.Dispose(); $stream.Dispose() }
}

function Add-CssFiles($installed,$release,[string]$directory) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $oldRelease = Get-CssRelease "tags/v$installed"
    if ($oldRelease.Version -ne $installed) { throw '旧版官方安装包版本不匹配。' }
    $oldZip = Save-CssPackage $oldRelease $directory
    $newZip = Save-CssPackage $release $directory
    $old = [IO.Compression.ZipFile]::OpenRead($oldZip)
    try {
        $new = [IO.Compression.ZipFile]::OpenRead($newZip)
        try {
            $oldEntries = @{}
            foreach ($entry in $old.Entries) { $oldEntries[$entry.FullName.Replace('\','/')] = $entry }
            $seen = @{}
            $prefix = 'addons/counterstrikesharp/'
            foreach ($entry in $new.Entries) {
                $name = $entry.FullName.Replace('\','/')
                if (!$name.StartsWith($prefix) -or $name.EndsWith('/')) { continue }
                $rel = $name.Substring($prefix.Length)
                if ($rel -notmatch '^(api/|bin/win64/|dotnet/|gamedata/gamedata\.json$)') { continue }
                foreach ($part in ($rel -split '/')) {
                    if ($part -notmatch '^[a-z0-9_+.-]+$' -or $part.EndsWith('.') -or $part -match '^(con|prn|nul|aux|com[1-9]|lpt[1-9])(\.|$)') { throw "无效安装包路径：$rel" }
                }
                if ($seen.ContainsKey($rel)) { throw "安装包内有重复路径：$rel" }
                $seen[$rel] = $true
                $target = Join-Path $cssRoot $rel
                Assert-NoLink $target
                if ([IO.File]::Exists($target)) {
                    $hash = Get-Digest $target
                    if ($hash -ceq (Get-ZipDigest $entry)) { continue }
                    # The original 1.0.380 deployment ships one known gamedata overlay.
                    $knownOverlay = $installed -eq [version]'1.0.380' -and $rel -eq 'gamedata/gamedata.json' -and
                        [BitConverter]::ToString([Convert]::FromBase64String($hash)).Replace('-','') -eq 'edad399385d8a441db282f2e6cf8eff1aa7af546a3bbc79f01750ac935ee9d73'
                    if (!$knownOverlay -and (!$oldEntries.ContainsKey($name) -or $hash -cne (Get-ZipDigest $oldEntries[$name]))) {
                        throw "发现本地自定义框架文件，本次尚未替换文件：$target"
                    }
                }
                $staged = Join-Path (Join-Path $directory 'new') $rel
                [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($staged)) | Out-Null
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$staged)
                Add-Entry $staged $target ('server\game\csgo\' + $name.Replace('/','\')) $null
            }
            foreach ($required in 'bin/win64/counterstrikesharp.dll','api/CounterStrikeSharp.API.dll','gamedata/gamedata.json') {
                if (!$seen.ContainsKey($required)) { throw "官方包缺少组件：$required" }
            }
        } finally { $new.Dispose() }
    } finally { $old.Dispose() }
}

function Confirm-InspectRuntime([version]$expected,[string]$nodeExe) {
    if (!@(Get-Process -Name cs2 -ErrorAction SilentlyContinue | Where-Object Path -eq "$server\$exe").Count) { throw '检视服务端进程未运行。' }
    $meta = & $nodeExe "$base\web\rcon-cli.mjs" meta list
    if ($LASTEXITCODE -ne 0 -or ($meta -join ' ') -notmatch ('CounterStrikeSharp\s+\(v'+[regex]::Escape("$expected")+'(?:\s|\))')) { throw '地图启动后，框架加载版本未通过验证。' }
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    do {
        $ready = & $nodeExe "$base\web\rcon-cli.mjs" inspect_ready
        if ($LASTEXITCODE -eq 0 -and ($ready -join ' ') -match '\bINSPECT_READY [1-9]\d*\b') { return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw '饰品插件未就绪。'
}

function Test-UpdatedServer([version]$expected) {
    $dbExe = "$base\tools\mariadb-11.4.13-winx64\bin\mariadbd.exe"
    $nodeExe = "$base\tools\node-v24.22.3-win-x64\node.exe"
    $dbWasUp = @(Get-Process -Name mariadbd -ErrorAction SilentlyContinue | Where-Object Path -eq $dbExe).Count -gt 0
    $webWasUp = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq $nodeExe -and $_.CommandLine -like "*$base\web\server.mjs*" }).Count -gt 0
    $insideUpdateValidation = $true
    try {
        & "$base\scripts\Start-From-Panel.ps1" -ServicesOnly -Map de_dust2
        Confirm-InspectRuntime $expected $nodeExe
    } finally {
        $game = @(Get-Process -Name cs2 -ErrorAction SilentlyContinue | Where-Object Path -eq "$server\$exe")
        if ($game.Count) {
            try { & $nodeExe "$base\web\rcon-cli.mjs" quit 2>$null | Out-Null } catch { Write-Verbose "$_" }
            foreach ($p in $game) { if (!$p.WaitForExit(10000)) { $p.Kill(); if (!$p.WaitForExit(10000)) { throw '测试服务端进程未退出。' } } }
        }
        if (!$dbWasUp -and @(Get-Process -Name mariadbd -ErrorAction SilentlyContinue | Where-Object Path -eq $dbExe).Count) {
            & $nodeExe "$base\web\shutdown.mjs" | Out-Null
        }
        if (!$webWasUp) {
            Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ExecutablePath -eq $nodeExe -and $_.CommandLine -like "*$base\web\server.mjs*" } | ForEach-Object { Stop-Process -Id $_.ProcessId }
        }
    }
}

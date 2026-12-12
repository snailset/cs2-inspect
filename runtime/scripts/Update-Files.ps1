function Assert-NoLink([string]$path) {
    while ($path) {
        if (Test-Path -LiteralPath $path) {
            if ((Get-Item -Force -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "目录或文件使用了重解析点，无法安全同步：$path"
            }
        }
        $path = [IO.Path]::GetDirectoryName($path)
    }
}

function Get-StreamDigest($stream) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') }
    finally { $sha.Dispose(); $stream.Dispose() }
}

function Get-Digest([string]$path) {
    Get-StreamDigest ([IO.File]::OpenRead($path))
}

function Clear-UpdateBatch([string]$archiveRoot,[string]$batchName) {
    $archive = Join-Path $archiveRoot $batchName
    try {
        Assert-NoLink $archive
        $path = (Resolve-Path -LiteralPath $archive).ProviderPath
        $root = (Resolve-Path -LiteralPath $archiveRoot).ProviderPath
        if ([IO.Path]::GetDirectoryName($path) -ine $root -or [IO.Path]::GetFileName($path) -cne $batchName) {
            throw '临时备份路径与当前更新批次不符。'
        }
        $dirs = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
        $dirs.Push([IO.DirectoryInfo]::new($path))
        while ($dirs.Count) {
            foreach ($item in $dirs.Pop().EnumerateFileSystemInfos()) {
                if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "备份内含链接：$($item.FullName)" }
                if ($item -is [IO.DirectoryInfo]) { $dirs.Push($item) }
            }
        }
        Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction Stop
    } catch {
        Write-Warning "临时备份清理未完成，目录为 $archive。原因：$_"
    }
}

function Assert-UpdateSpace {
    $bytes = 0L
    $backupBytes = 0L
    $growth = 0L
    foreach ($e in $entries) {
        $size = if ($e.From) { [IO.FileInfo]::new($e.From).Length } else { [Text.Encoding]::UTF8.GetByteCount($e.Content) }
        $oldSize = if ([IO.File]::Exists($e.To)) { [IO.FileInfo]::new($e.To).Length } else { 0L }
        $bytes += $size
        $backupBytes += $oldSize
        $growth += [Math]::Max(0L, [long]($size - $oldSize))
    }
    Write-Host ('需同步 {0} 个文件，共 {1:N2} GiB。' -f $entries.Count, ($bytes / 1GB))
    $serverDrive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($base))
    $backupDrive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($archiveRoot))
    if ($serverDrive.Name -eq $backupDrive.Name) { $growth += $backupBytes }
    if ($serverDrive.AvailableFreeSpace -lt ($growth + 32MB)) { throw '检视服所在磁盘空间不足。' }
    if ($backupDrive.AvailableFreeSpace -lt ($backupBytes + 32MB)) { throw "临时备份所在磁盘空间不足：$archiveRoot" }
}

function Confirm-DeferredUpdate {
    if (![IO.File]::Exists($awaiting)) { return }
    $archive = [IO.File]::ReadAllText($awaiting)
    $batchName = [IO.Path]::GetFileName($archive)
    if ($batchName -cnotmatch '^\d+-[a-f0-9]{32}$' -or $archive -ine (Join-Path $archiveRoot $batchName)) {
        throw "待验证备份的路径无效，请检查 $awaiting。"
    }
    Assert-NoLink "$archive\validation.json"
    try {
        $record = [IO.File]::ReadAllText("$archive\validation.json") | ConvertFrom-Json
        if ($record.install -ine $base -or $record.steamHash -cne (Get-Digest "$server\$versionFile")) {
            throw '当前安装目录或游戏版本与待验证的备份不一致。'
        }
        Confirm-InspectRuntime ([version]$record.css) "$base\tools\node-v24.22.3-win-x64\node.exe"
    } catch {
        throw "更新验证失败：$_。已保留恢复目录 $archive"
    }
    [IO.File]::Delete($awaiting)
    Clear-UpdateBatch $archiveRoot $batchName
    Write-Host '检视服更新验证通过。'
}

function Install-UpdateBatch {
    $archive = Join-Path $archiveRoot $batchName
    [IO.Directory]::CreateDirectory($archive) | Out-Null
    Write-Host "本次临时备份：$archive"
    $applied = [Collections.Generic.Stack[object]]::new()
    [IO.File]::WriteAllText($marker,$archive)
    try {
        [IO.File]::WriteAllLines("$archive\files.txt", [string[]]@($entries | ForEach-Object { $_.Name }))
        $index = 0
        foreach ($e in $entries) {
            $index++
            Write-Progress -Activity '同步并校验 CS2 检视服' -Status "$index / $($entries.Count)  $($e.Name)" -PercentComplete (100*$index/$entries.Count)
            $old = Join-Path $archive $e.Name
            Assert-NoLink $e.To
            if ($null -ne $e.BeforeHash) {
                $actual = if ([IO.File]::Exists($e.To)) { Get-Digest $e.To } else { '' }
                if ($actual -cne $e.BeforeHash) { throw "准备更新时框架文件发生变化：$($e.Name)" }
            }
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($e.To)) | Out-Null
            if ([IO.File]::Exists($e.To)) {
                [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($old)) | Out-Null
                [IO.File]::Copy($e.To,$old)
                if ((Get-Digest $old) -cne (Get-Digest $e.To)) { throw "临时备份校验失败：$($e.Name)" }
                [IO.File]::AppendAllText("$archive\changes.txt","restore $($e.Name)`r`n")
                $attrs = [IO.File]::GetAttributes($e.To)
                $readOnly = $attrs -band [IO.FileAttributes]::ReadOnly
                if ($readOnly) { [IO.File]::SetAttributes($e.To, ($attrs -bxor [IO.FileAttributes]::ReadOnly)) }
                try { [IO.File]::Delete($e.To) } catch {
                    if ($readOnly) { [IO.File]::SetAttributes($e.To,$attrs) }
                    throw
                }
                $e.HadOriginal = $true
            } else {
                [IO.File]::AppendAllText("$archive\changes.txt","create $($e.Name)`r`n")
            }
            $applied.Push($e)
            if ($e.From) {
                [IO.File]::Copy($e.From,$e.To)
                if ((Get-Digest $e.From) -cne (Get-Digest $e.To)) { throw "校验失败：$($e.Name)" }
            } else {
                [IO.File]::WriteAllText($e.To,$e.Content,[Text.UTF8Encoding]::new($false))
                if ([IO.File]::ReadAllText($e.To) -cne $e.Content) { throw "写入校验失败：$($e.Name)" }
            }
        }
        if ((Get-SteamBuild) -ne $build) { throw '同步期间 Steam 版本发生变化，请重新运行。' }
        if ((Get-InstalledCssVersion $cssRoot) -ne $expected) { throw '更新后的框架文件版本与目标版本不符。' }
        if ($DeferValidation) {
            $record = @{ install = $base; css = "$expected"; steamHash = (Get-Digest "$server\$versionFile") }
            [IO.File]::WriteAllText("$archive\validation.json", ($record | ConvertTo-Json))
            # Atomic transition: until this rename succeeds an interrupted update blocks startup.
            [IO.File]::Move($marker,$awaiting)
            return
        }
        Write-Host '正在启动本地测试地图，检查框架和饰品插件……'
        Test-UpdatedServer $expected
    } catch {
        $failure = $_
        $unrestored = @()
        while ($applied.Count) {
            $e = $applied.Pop()
            $old = Join-Path $archive $e.Name
            try {
                if ([IO.File]::Exists($e.To)) {
                    [IO.File]::SetAttributes($e.To, [IO.FileAttributes]::Normal)
                    [IO.File]::Delete($e.To)
                }
                if ($e.HadOriginal) {
                    [IO.File]::Copy($old,$e.To)
                    if ((Get-Digest $old) -cne (Get-Digest $e.To)) { throw "回滚校验失败：$($e.Name)" }
                }
            } catch { $unrestored += $e.Name }
        }
        if ($unrestored.Count) { throw "更新失败：$failure。需要从 $archive 手动恢复：$($unrestored -join ', ')" }
        [IO.File]::Delete($marker)
        Clear-UpdateBatch $archiveRoot $batchName
        throw $failure
    } finally { Write-Progress -Activity '同步并校验 CS2 检视服' -Completed }
    [IO.File]::Delete($marker)
    Clear-UpdateBatch $archiveRoot $batchName
    Write-Host "更新完成，已校验 $($entries.Count) 个文件。现在可以启动检视。"
}

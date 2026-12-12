$ErrorActionPreference = 'Stop'
$base = Split-Path -Parent $PSScriptRoot
$settings = Get-Content -Encoding UTF8 -LiteralPath "$base\data\settings.json" -Raw | ConvertFrom-Json
$env:TEMP = $settings.tempRoot
$env:TMP = $env:TEMP
$env:DOTNET_CLI_HOME = "$base\data\dotnet"
$env:NUGET_PACKAGES = Join-Path $env:TEMP 'nuget'
$env:CS2INSPECT_ROOT = $base
[IO.Directory]::CreateDirectory($env:TEMP) | Out-Null

$node = Join-Path $base 'tools\node-v24.22.3-win-x64\node.exe'
$db = Join-Path $base 'tools\mariadb-11.4.13-winx64\bin\mariadbd.exe'
$dedicated = Join-Path $base 'server\game\bin\win64\cs2.exe'
$panelScript = Join-Path $base 'web\server.mjs'
$panelPort = if ($settings.webPort) { [int]$settings.webPort } else { 17830 }
$panelUrl = "http://127.0.0.1:$panelPort/"

function Get-InspectProcess([string]$Executable, [string]$Argument) {
    $name = [IO.Path]::GetFileName($Executable)
    Get-CimInstance Win32_Process -Filter "Name='$name'" | Where-Object {
        $_.ExecutablePath -eq $Executable -and
            (!$Argument -or $_.CommandLine.IndexOf($Argument, [StringComparison]::OrdinalIgnoreCase) -ge 0)
    }
}

function Assert-InspectIsolation {
    if (!(Test-Path -LiteralPath "$base\data\isolation-enabled.json")) {
        throw '请先运行 Enable-Local-Isolation.cmd 设置本机隔离。'
    }
    $policy = New-Object -ComObject HNetCfg.FwPolicy2
    # Older installations enabled Private and Public only. Always cover every active network.
    $profiles = @('Private', 'Public')
    if (!$settings.legacyPrivatePublic -or ($policy.CurrentProfileTypes -band 1)) { $profiles += 'Domain' }
    $enabled = @(Get-NetFirewallProfile -Name $profiles | Where-Object Enabled -eq $true)
    if ($enabled.Count -ne $profiles.Count) { throw '防火墙配置未启用，请运行 Enable-Local-Isolation.cmd。' }
    $addresses = @{
        IPv4 = '0.0.0.0-126.255.255.255,128.0.0.0-255.255.255.255'
        IPv6 = '::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'
    }
    foreach ($family in $addresses.Keys) {
        try { $rule = $policy.Rules.Item("CS2Inspect: block external $family") }
        catch { throw "缺少 $family 规则，请运行 Enable-Local-Isolation.cmd。" }
        if (!$rule.Enabled -or $rule.Direction -ne 1 -or $rule.Action -ne 0 -or
            $rule.ApplicationName -ine $dedicated -or $rule.Profiles -ne 2147483647 -or
            $rule.Protocol -ne 256 -or $rule.RemoteAddresses -ine $addresses[$family]) {
            throw "$family 隔离规则与当前安装不匹配，请运行 Enable-Local-Isolation.cmd。"
        }
    }
}

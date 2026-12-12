param([Parameter(Mandatory=$true)][string]$FixtureRoot)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$fixture = (Resolve-Path -LiteralPath $FixtureRoot).ProviderPath
$config = Get-Content -Raw -Encoding UTF8 -LiteralPath "$fixture\data\settings.json" | ConvertFrom-Json
if ($config.steamExe -ne 'unused' -or $config.databasePort -ne 13307 -or $config.webPort -ne 17831 -or
    (Test-Path -LiteralPath "$fixture\server\game\bin\win64\cs2.exe")) { throw 'Expected a game-free fixture.' }

# Use the real launch scripts, the isolated database and the isolated web listener.
# All external launches, game responses and OS policy checks are simulated in this fixture.
$scripts = "$fixture\scripts"
foreach ($name in 'Start-Inspect','Start-From-Panel','Start-Services','Open-Panel') {
    Copy-Item -LiteralPath "$repo\runtime\scripts\$name.ps1" -Destination $scripts -Force
}
$events = [Collections.Generic.List[string]]::new()
$simulated = @{ client=$false; fail=$false; server=$false }
$marker = "$fixture\backups\awaiting-game-validation.txt"
[IO.File]::WriteAllText($marker, 'fixture only')
[IO.File]::WriteAllText("$scripts\Update-Game.ps1", @'
param([switch]$ConfirmDeferred)
if (!$ConfirmDeferred) { throw 'Expected a deferred validation' }
$events.Add('validation')
if ($simulated.fail) { throw 'Simulated plugin failure' }
'@)
Add-Content -LiteralPath "$scripts\Common.ps1" -Encoding UTF8 -Value @'
$node = 'Invoke-FixtureNode'
function Invoke-FixtureNode($script) {
    if ($script -notlike '*\wait-server.mjs') { throw 'Unexpected Node entry' }
    $events.Add('map-ready')
    $script:LASTEXITCODE = 0
}
function Assert-InspectIsolation { $events.Add('isolation') }
function Get-InspectProcess($Executable, $Argument) {
    if ($Executable -eq $dedicated) { return $simulated.server }
    return $Executable -eq $db -or $Executable -eq $node
}
function Get-CimInstance {
    if ($simulated.client) { [pscustomobject]@{ExecutablePath='fixture-client'; CommandLine='cs2.exe'} }
}
function Start-Process($FilePath, $ArgumentList) {
    if ($FilePath -eq $dedicated) {
        if ($ArgumentList -notmatch '-dedicated -insecure' -or $ArgumentList -notmatch '\+map de_mirage ') { throw 'Wrong server launch' }
        $simulated.server = $true
        $events.Add('dedicated')
    } elseif ($FilePath -eq 'unused' -and $ArgumentList -match '730 -insecure .*connect 127.0.0.1:27015') {
        $events.Add('steam')
    } elseif ($FilePath -eq $panelUrl) { $events.Add('browser') }
    else { throw 'Unexpected launch' }
}
'@
try {
    $simulated.fail = $true
    try {
        & "$scripts\Start-From-Panel.ps1" -Map de_mirage
        throw 'Should have rejected a failed plugin check'
    } catch { if ($_.Exception.Message -ne 'Simulated plugin failure') { throw } }
    if (($events -join ',') -ne 'isolation,dedicated,map-ready,validation') { throw "Unexpected failure sequence: $events" }

    $events.Clear()
    $simulated.fail = $false
    & "$scripts\Start-From-Panel.ps1" -ServicesOnly
    if (($events -join ',') -ne 'isolation,map-ready,validation') { throw "Unexpected services sequence: $events" }
    $events.Clear()
    & "$scripts\Start-Inspect.ps1"
    if (($events -join ',') -ne 'isolation,browser,map-ready,validation,steam') { throw "Unexpected start sequence: $events" }

    $events.Clear()
    $simulated.client = $true
    try {
        & "$scripts\Start-From-Panel.ps1"
        throw 'Normal client check missing'
    } catch { if ($_.Exception.Message -notmatch 'CS2') { throw } }
    if ($events.Count) { throw 'Started a service alongside a normal client' }
    Write-Host 'Simulated launch order, failed validation, services-only and normal-client guards passed.'
} finally {
    Copy-Item -LiteralPath "$repo\runtime\scripts\Common.ps1" -Destination $scripts -Force
    [IO.File]::Delete($marker)
}

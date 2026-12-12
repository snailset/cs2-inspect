using namespace Microsoft.CodeAnalysis
using namespace Microsoft.CodeAnalysis.CSharp

param(
    [Parameter(Mandatory=$true)][string]$ServerRoot,
    [string]$OutputPath=(Join-Path $PSScriptRoot 'prebuilt\LocalInspectBridge.dll'),
    [string]$TempRoot='D:\codex\cs2inspect-cache'
)
$ErrorActionPreference='Stop'
if($PSVersionTable.PSVersion.Major -lt 7 -or [Environment]::Version.Major -lt 10){throw 'Use PowerShell 7 on .NET 10 or newer, or the .NET 10 SDK with the csproj.'}
$env:TEMP=$TempRoot;$env:TMP=$TempRoot
New-Item -ItemType Directory -Path $TempRoot,(Split-Path -Parent $OutputPath) -Force|Out-Null
if(Test-Path -LiteralPath $OutputPath){throw 'OutputPath already exists. Choose a new output file, review it, then replace prebuilt explicitly.'}
$css = Join-Path $ServerRoot 'game\csgo\addons\counterstrikesharp'
# Compile against the server's .NET 10 even when PowerShell itself runs a newer runtime.
$runtime = Get-ChildItem -LiteralPath "$css\dotnet\shared\Microsoft.NETCore.App" -Directory -Filter '10.*' |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (!$runtime) { throw 'The complete CounterStrikeSharp package with .NET 10 runtime is required.' }
$references = @(
    Get-ChildItem -LiteralPath $runtime.FullName -Filter 'System.*.dll' | Where-Object Name -NotLike '*.Native.dll'
    Get-ChildItem -LiteralPath "$css\api" -Filter '*.dll'
) | Group-Object Name | ForEach-Object { [MetadataReference]::CreateFromFile($_.Group[0].FullName) }

$source = Get-Content -LiteralPath "$PSScriptRoot\LocalInspectBridge.cs" -Raw -Encoding UTF8
$tree = [CSharpSyntaxTree]::ParseText($source)
$options = [CSharpCompilationOptions]::new([OutputKind]::DynamicallyLinkedLibrary)
$options = $options.WithNullableContextOptions([NullableContextOptions]::Enable)
$options = $options.WithOptimizationLevel([OptimizationLevel]::Release).WithDeterministic($true)
$compiler = [CSharpCompilation]::Create('LocalInspectBridge', [SyntaxTree[]]@($tree), [MetadataReference[]]$references, $options)
$assembly = [IO.MemoryStream]::new()
try {
    $result = $compiler.Emit($assembly)
    if (!$result.Success) { throw ($result.Diagnostics -join [Environment]::NewLine) }
    $stream = [IO.File]::Open($OutputPath, [IO.FileMode]::CreateNew)
    try { $assembly.WriteTo($stream) } finally { $stream.Dispose() }
} finally { $assembly.Dispose() }
Write-Output $OutputPath

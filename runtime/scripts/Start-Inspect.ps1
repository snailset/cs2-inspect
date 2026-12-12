. "$PSScriptRoot\Common.ps1"
$clients = Get-CimInstance Win32_Process -Filter "Name='cs2.exe'" | Where-Object { $_.ExecutablePath -ne $dedicated }
if ($clients) { throw '请先完全退出正在运行的 CS2，再启动本地检视。' }
& "$PSScriptRoot\Start-From-Panel.ps1" -OpenPage

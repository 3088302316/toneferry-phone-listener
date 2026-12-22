# 构建单文件安装包 PhoneListener-Setup-<版本>.exe
# 依赖：Windows 自带的 .NET Framework 4.x 编译器 csc.exe（无需 Visual Studio）、项目根目录里已有的 Toneferry.exe 与 node.exe
# 用法（在项目根目录执行）：
#   powershell -ExecutionPolicy Bypass -File installer\build.ps1
param(
    [string]$Version = '1.1.1',
    [string]$NodeExe = ''
)
$ErrorActionPreference = 'Stop'

$here    = $PSScriptRoot                      # ...\installer
$root    = Split-Path -Parent $here           # 项目根
$build   = Join-Path (Split-Path -Parent $root) '_installer_build'
$payload = Join-Path $build 'payload'
$zip     = Join-Path $build 'payload.zip'
$out     = Join-Path $build ("PhoneListener-Setup-$Version.exe")

# 找 node.exe：优先根目录自带，其次 PATH
if (-not $NodeExe) {
    $cand = Join-Path $root 'node.exe'
    if (Test-Path -LiteralPath $cand) { $NodeExe = $cand }
    else { $NodeExe = (Get-Command node.exe).Source }
}
if (-not (Test-Path -LiteralPath (Join-Path $root 'Toneferry.exe'))) { throw "根目录缺少 Toneferry.exe" }

# 1) 准备 payload
if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $payload 'll') -Force | Out-Null

Copy-Item -LiteralPath (Join-Path $root 'Toneferry.exe')      -Destination (Join-Path $payload 'Toneferry.exe')
Copy-Item -LiteralPath $NodeExe                               -Destination (Join-Path $payload 'node.exe')
foreach ($f in 'gui.ps1', 'launch.vbs', 'uninstall.ps1', 'toneferry-icon.ico', 'README.md', 'LICENSE', 'LICENSE-node.txt') {
    $p = Join-Path $root $f
    if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $payload $f) }
}
# 编译麦克风播放助手 audiosink.exe（winmm waveOut）
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) { throw "找不到 csc.exe：$csc" }
$sinkSrc = Join-Path $root 'll\audiosink.cs'
$sinkExe = Join-Path $root 'll\audiosink.exe'
& $csc /nologo /target:exe /platform:anycpu /optimize+ /codepage:65001 "/out:$sinkExe" $sinkSrc
if ($LASTEXITCODE -ne 0) { throw "audiosink.cs 编译失败 ($LASTEXITCODE)" }

foreach ($f in 'server.js', 'player.html', 'qrcode.js', 'NoSleep.min.js', 'audiosink.exe') {
    Copy-Item -LiteralPath (Join-Path $root "ll\$f") -Destination (Join-Path $payload "ll\$f")
}

# 2) 压缩为 payload.zip
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
[System.IO.Compression.ZipFile]::CreateFromDirectory($payload, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

# 3) 用 .NET Framework 的 csc 编译安装程序，并把 payload.zip 作为嵌入资源
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) { throw "找不到 csc.exe：$csc" }
$args = @(
    '/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', '/codepage:65001',
    "/out:$out",
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
    '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll',
    '/r:Microsoft.CSharp.dll', '/r:System.Core.dll',
    "/resource:$zip,payload.zip",
    (Join-Path $here 'installer.cs')
)
& $csc @args
if ($LASTEXITCODE -ne 0) { throw "csc 编译失败 ($LASTEXITCODE)" }
Write-Host "已生成：$out"

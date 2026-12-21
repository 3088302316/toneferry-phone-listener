# 手机听筒 · 卸载脚本：停服务 → 删快捷方式与卸载登记 → 延迟自删安装目录
$ErrorActionPreference = 'SilentlyContinue'
$dir = $PSScriptRoot

# 1) 停掉正在运行的启动器（gui.ps1）以及 3089 / 30880 两个服务
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -like '*gui.ps1*' -and $_.CommandLine -like '*Toneferry*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
foreach ($port in 3089, 30880) {
    Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique |
        ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
}
Start-Sleep -Milliseconds 800

# 2) 删快捷方式
$desktop = [Environment]::GetFolderPath('Desktop')
$progs = [Environment]::GetFolderPath('Programs')
Remove-Item -LiteralPath (Join-Path $desktop '手机听筒.lnk') -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path $progs '手机听筒.lnk') -Force -ErrorAction SilentlyContinue

# 3) 删卸载登记
Remove-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ToneferryPhoneListener' -Recurse -Force -ErrorAction SilentlyContinue

# 4) 等本脚本退出后删除整个安装目录
Start-Process -FilePath "$env:WINDIR\System32\cmd.exe" -ArgumentList ('/c ping 127.0.0.1 -n 3 >nul & rmdir /s /q "' + $dir + '"') -WindowStyle Hidden

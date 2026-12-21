' 无声启动：用 wscript（GUI 子系统，无控制台）隐藏地拉起 gui.ps1
Dim sh, fso, dir, cmd
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\gui.ps1"""
sh.Run cmd, 0, False
Set sh = Nothing
Set fso = Nothing

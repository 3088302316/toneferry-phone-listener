Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$ErrorActionPreference = 'SilentlyContinue'
$dir = $PSScriptRoot
if (-not $dir) { $dir = Split-Path -Parent $MyInvocation.MyCommand.Path }

# 找 Node.js（Toneferry 的网页服务 server.js 需要 Node 22+）；安装版优先用随程序附带的 node.exe
$nodeExe = $null
$bundledNode = Join-Path $dir 'node.exe'
if (Test-Path -LiteralPath $bundledNode) { $nodeExe = $bundledNode }
if (-not $nodeExe) {
    $nc = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($nc) { $nodeExe = $nc.Source }
}
if (-not $nodeExe) {
    foreach ($cand in @("$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe")) {
        if (Test-Path -LiteralPath $cand) { $nodeExe = $cand; break }
    }
}

$webPort = 3089
$tfPort = 30880
$env:TONEFERRY_NO_BROWSER = '1'
$icoPath = Join-Path $dir 'toneferry-icon.ico'

# 3089 现在是 HTTPS（自签证书）：本机发起的 API / 二维码请求忽略证书校验
[System.Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

# 单实例：第二次双击只把已有窗口提到前面
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'ToneferryPhoneGUI', [ref]$createdNew)
if (-not $createdNew) {
    try {
        $ws = New-Object -ComObject WScript.Shell
        $ws.AppActivate('手机听筒') | Out-Null
    } catch {}
    exit
}

$script:owned = @()
$script:adopted = @()
$script:closing = $false
$script:qrIp = $null
$script:qrPending = $false
$script:suppressCombo = $false
$script:tick = 0

function Test-Listening([int]$port) {
    try {
        $props = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
        foreach ($ep in $props.GetActiveTcpListeners()) {
            if ($ep.Port -eq $port) { return $true }
        }
    } catch {}
    return $false
}

function Get-ListenPid([int]$port) {
    $c = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { return [int]$c.OwningProcess } else { return 0 }
}

function Get-PrimaryIp {
    try {
        $fallback = $null
        foreach ($ni in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
            if ($ni.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) { continue }
            $props = $ni.GetIPProperties()
            foreach ($ua in $props.UnicastAddresses) {
                if ($ua.Address.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) { continue }
                $s = $ua.Address.ToString()
                if ($s.StartsWith('169.254.') -or $s.StartsWith('127.')) { continue }
                if ($ni.Name -like '本地连接*') { if (-not $fallback) { $fallback = $s }; continue }
                return $s
            }
        }
        return $fallback
    } catch {}
    return $null
}

function Invoke-LocalHttp([string]$url, [string]$method = 'GET', [string]$body = $null) {
    try {
        $req = [System.Net.HttpWebRequest]::Create($url)
        $req.Method = $method
        $req.Proxy = $null          # 关键：绕开系统代理（Clash 等），否则本地请求会卡住
        $req.Timeout = 500
        $req.ReadWriteTimeout = 500
        $req.KeepAlive = $false
        if ($body) {
            $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
            $req.ContentType = 'application/json'
            $req.ContentLength = $bytes.Length
            $st = $req.GetRequestStream()
            $st.Write($bytes, 0, $bytes.Length)
            $st.Close()
        }
        $resp = $req.GetResponse()
        $sr = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
        $text = $sr.ReadToEnd()
        $sr.Close()
        $resp.Close()
        return $text
    } catch {
        return $null
    }
}

function Get-TargetMs {
    $t = Invoke-LocalHttp ('https://127.0.0.1:' + $webPort + '/api/config')
    if ($t) {
        try { return [int](($t | ConvertFrom-Json).targetMs) } catch {}
    }
    return $null
}

function Set-TargetMs([int]$ms) {
    $body = ConvertTo-Json @{ targetMs = $ms } -Compress
    Invoke-LocalHttp ('https://127.0.0.1:' + $webPort + '/api/config') 'POST' $body | Out-Null
}

function Ensure-Cert {
    # 3089 用 HTTPS（手机浏览器只在安全上下文里给麦克风权限）
    $certDir = Join-Path $dir 'll\cert'
    $pfx = Join-Path $certDir 'phonelistener.pfx'
    if (Test-Path -LiteralPath $pfx) { return }
    try {
        New-Item -ItemType Directory -Path $certDir -Force | Out-Null
        $names = @('localhost', 'phonelistener.local')
        $ip = Get-PrimaryIp
        if ($ip) { $names += $ip }
        $cert = New-SelfSignedCertificate -Type Custom -Subject 'CN=PhoneListener' -DnsName $names -KeyAlgorithm RSA -KeyLength 2048 -CertStoreLocation 'Cert:\CurrentUser\My' -NotAfter (Get-Date).AddYears(10) -FriendlyName 'PhoneListener HTTPS' -KeyExportPolicy Exportable -ErrorAction Stop
        $pw = ConvertTo-SecureString -String 'phonelistener' -Force -AsPlainText
        Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $pw -ErrorAction Stop | Out-Null
        Remove-Item -Path ("Cert:\CurrentUser\My\" + $cert.Thumbprint) -Force -ErrorAction SilentlyContinue
    } catch {}
}

function Start-Services {
    if ($script:closing) { return }
    if (-not (Test-Listening $tfPort)) {
        # Toneferry 内部端口设为 30880，由 3089 的代理转发；对外只暴露 3089
        $oldPort = $env:PORT
        $env:PORT = [string]$tfPort
        $p = Start-Process -FilePath (Join-Path $dir 'Toneferry.exe') -WorkingDirectory $dir -WindowStyle Hidden -PassThru
        if ($null -ne $oldPort) { $env:PORT = $oldPort } else { Remove-Item Env:PORT -ErrorAction SilentlyContinue }
        if ($p) { $script:owned += $p }
    }
    if (-not (Test-Listening $webPort)) {
        Ensure-Cert
        $oldPort2 = $env:PORT
        $env:PORT = [string]$webPort
        $p2 = Start-Process -FilePath $nodeExe -ArgumentList ('"' + (Join-Path $dir 'll\server.js') + '"') -WorkingDirectory (Join-Path $dir 'll') -WindowStyle Hidden -PassThru
        if ($null -ne $oldPort2) { $env:PORT = $oldPort2 } else { Remove-Item Env:PORT -ErrorAction SilentlyContinue }
        if ($p2) { $script:owned += $p2 }
    }
}

function Stop-All {
    foreach ($pr in $script:owned) {
        try { if (-not $pr.HasExited) { $pr.Kill() } } catch {}
    }
    foreach ($ownerPid in $script:adopted) {
        try {
            $pr2 = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
            if ($pr2) { $pr2.Kill() }
        } catch {}
    }
}

# ---------- 界面 ----------
$form = New-Object System.Windows.Forms.Form
$form.Text = '手机听筒'
$form.ClientSize = New-Object System.Drawing.Size(360, 545)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.BackColor = [System.Drawing.Color]::FromArgb(15, 15, 35)
$form.ForeColor = [System.Drawing.Color]::FromArgb(232, 234, 246)
$form.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 11)
if (Test-Path -LiteralPath $icoPath) {
    try { $form.Icon = New-Object System.Drawing.Icon($icoPath) } catch {}
}

$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = '手机当电脑扬声器'
$lblTitle.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 16, [System.Drawing.FontStyle]::Bold)
$lblTitle.ForeColor = [System.Drawing.Color]::White
$lblTitle.AutoSize = $true
$lblTitle.Location = New-Object System.Drawing.Point(24, 18)
$form.Controls.Add($lblTitle)

$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.Text = '● 正在启动…'
$lblStatus.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 11, [System.Drawing.FontStyle]::Bold)
$lblStatus.ForeColor = [System.Drawing.Color]::FromArgb(250, 204, 21)
$lblStatus.AutoSize = $true
$lblStatus.Location = New-Object System.Drawing.Point(26, 62)
$form.Controls.Add($lblStatus)

$lblUrl = New-Object System.Windows.Forms.Label
$lblUrl.Text = ''
$lblUrl.Font = New-Object System.Drawing.Font('Consolas', 10)
$lblUrl.ForeColor = [System.Drawing.Color]::FromArgb(110, 231, 183)
$lblUrl.AutoSize = $true
$lblUrl.Location = New-Object System.Drawing.Point(26, 92)
$form.Controls.Add($lblUrl)

$lblTarget = New-Object System.Windows.Forms.Label
$lblTarget.Text = '目标缓冲'
$lblTarget.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$lblTarget.ForeColor = [System.Drawing.Color]::FromArgb(142, 147, 181)
$lblTarget.AutoSize = $true
$lblTarget.Location = New-Object System.Drawing.Point(26, 124)
$form.Controls.Add($lblTarget)

$combo = New-Object System.Windows.Forms.ComboBox
$combo.DropDownStyle = 'DropDownList'
$combo.FlatStyle = 'Flat'
$combo.BackColor = [System.Drawing.Color]::FromArgb(36, 39, 74)
$combo.ForeColor = [System.Drawing.Color]::White
$combo.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$combo.Items.AddRange(@('20 ms (默认)', '35 ms', '50 ms', '80 ms', '120 ms', '200 ms'))
$combo.Location = New-Object System.Drawing.Point(96, 119)
$combo.Size = New-Object System.Drawing.Size(190, 28)
$combo.SelectedIndex = 0
$combo.Add_SelectedIndexChanged({
    if ($script:suppressCombo) { return }
    $txt = [string]$combo.SelectedItem
    $ms = [int](($txt -split ' ')[0])
    Set-TargetMs $ms
})
$form.Controls.Add($combo)

$pic = New-Object System.Windows.Forms.PictureBox
$pic.Size = New-Object System.Drawing.Size(200, 200)
$pic.Location = New-Object System.Drawing.Point(80, 158)
$pic.BackColor = [System.Drawing.Color]::White
$pic.SizeMode = 'Zoom'
$form.Controls.Add($pic)

$lblHint = New-Object System.Windows.Forms.Label
$lblHint.Text = "手机连同一个 Wi-Fi，扫码或输入上面的网址，`r`n打开后点「开始收听」。`r`n默认 20 ms，卡顿就调大；手机下拉框和这里同步。`r`n关闭本窗口 = 停止服务，不会有残留。"
$lblHint.ForeColor = [System.Drawing.Color]::FromArgb(142, 147, 181)
$lblHint.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$lblHint.Location = New-Object System.Drawing.Point(26, 368)
$lblHint.Size = New-Object System.Drawing.Size(312, 100)
$form.Controls.Add($lblHint)

$btnClose = New-Object System.Windows.Forms.Button
$btnClose.Text = '关闭并停止'
$btnClose.Size = New-Object System.Drawing.Size(310, 44)
$btnClose.Location = New-Object System.Drawing.Point(25, 472)
$btnClose.FlatStyle = 'Flat'
$btnClose.FlatAppearance.BorderSize = 0
$btnClose.BackColor = [System.Drawing.Color]::FromArgb(36, 39, 74)
$btnClose.ForeColor = [System.Drawing.Color]::White
$btnClose.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 11, [System.Drawing.FontStyle]::Bold)
$btnClose.Add_Click({ $form.Close() })
$form.Controls.Add($btnClose)

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000

function Update-Ui {
    if ($script:closing) { return }
    $script:tick++

    $up8 = Test-Listening $tfPort
    $up9 = Test-Listening $webPort
    if (-not ($up8 -and $up9)) {
        Start-Services
        $up8 = Test-Listening $tfPort
        $up9 = Test-Listening $webPort
    }

    if ($up8 -and $up9) {
        $lblStatus.Text = '● 运行中'
        $lblStatus.ForeColor = [System.Drawing.Color]::FromArgb(110, 231, 183)
    } elseif ($up8 -or $up9) {
        $lblStatus.Text = '● 部分服务未起来…'
        $lblStatus.ForeColor = [System.Drawing.Color]::FromArgb(250, 204, 21)
    } else {
        $lblStatus.Text = '● 启动失败'
        $lblStatus.ForeColor = [System.Drawing.Color]::FromArgb(248, 113, 113)
    }

    # 同步手机端可能改过的目标缓冲
    if ($up9) {
        $msNow = Get-TargetMs
        if ($msNow) {
            $idx = -1
            for ($i = 0; $i -lt $combo.Items.Count; $i++) {
                if ([int](([string]$combo.Items[$i] -split ' ')[0]) -eq $msNow) { $idx = $i; break }
            }
            if ($idx -ge 0 -and $idx -ne $combo.SelectedIndex) {
                $script:suppressCombo = $true
                $combo.SelectedIndex = $idx
                $script:suppressCombo = $false
            }
        }
    }

    # 局域网地址每 5 秒才查一次（现在走 .NET 接口，很快）
    $png = Join-Path $dir 'qr.png'
    if (($script:tick % 5) -eq 0 -or -not $lblUrl.Text) {
        $ip = Get-PrimaryIp
        if ($ip) {
            $lblUrl.Text = 'https://' + $ip + ':' + $webPort + '/'
            if ($script:qrIp -ne $ip) {
                $script:qrIp = $ip
                $url = 'https://' + $ip + ':' + $webPort + '/'
                $script:qrPending = $true
            }
        } elseif (-not $lblUrl.Text) {
            $lblUrl.Text = '（未找到局域网地址）'
        }
    }
    # 二维码由 Node 服务实时生成（/api/qr.png），取回后显示；不依赖 Python
    if ($script:qrPending -and $script:qrIp -and (Test-Listening $webPort)) {
        try {
            $qurl = 'https://127.0.0.1:' + $webPort + '/api/qr.png?url=' + [uri]::EscapeDataString('https://' + $script:qrIp + ':' + $webPort + '/')
            $req = [System.Net.HttpWebRequest]::Create($qurl)
            $req.Proxy = $null
            $req.Timeout = 800
            $req.ReadWriteTimeout = 800
            $resp = $req.GetResponse()
            $ms = New-Object System.IO.MemoryStream
            $resp.GetResponseStream().CopyTo($ms)
            $resp.Close()
            $ms.Position = 0
            $pic.Image = [System.Drawing.Image]::FromStream($ms)
            $script:qrPending = $false
        } catch {}
    }
}

$timer.Add_Tick({ Update-Ui })

$form.Add_Shown({
    if (-not (Test-Path -LiteralPath (Join-Path $dir 'Toneferry.exe'))) {
        [System.Windows.Forms.MessageBox]::Show("未找到 Toneferry.exe。`r`n`r`n请先从上游下载：https://github.com/magicflower2/Toneferry/releases`r`n下载后把 Toneferry.exe 放到：`r`n$dir", '手机听筒', 'OK', 'Warning') | Out-Null
    }
    foreach ($port in $tfPort, $webPort) {
        if (Test-Listening $port) {
            $owner = Get-ListenPid $port
            if ($owner -gt 0) { $script:adopted += $owner }
        }
    }
    Start-Services
    Update-Ui
    $timer.Start()
})

$form.Add_FormClosing({
    $script:closing = $true
    $timer.Stop()
    Stop-All
})

[void]$form.ShowDialog()

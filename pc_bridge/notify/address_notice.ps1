param([Parameter(Mandatory = $true)][string]$PayloadFile)
$ErrorActionPreference = "Stop"
# 只读白名单提示载荷；不读取 token、私钥、桥配置或对话内容。
$payload = Get-Content -LiteralPath $PayloadFile -Raw -Encoding UTF8 | ConvertFrom-Json
# 回执：UI 脚本确实启动到这一步才写“已显示”回执，Node 收到后才保存已提示状态；失败则不写，下次可重试。
try {
  $receipt = $env:XIAOYI_NOTICE_RECEIPT
  if (-not $receipt) { $receipt = Join-Path (Split-Path -Parent $PayloadFile) "notice-receipt.json" }
  [System.IO.File]::WriteAllText($receipt, (Get-Date).ToString("o"), (New-Object System.Text.UTF8Encoding($false)))
} catch { }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$title = [string]$payload.title
$oldText = if ($payload.firstRun) { "无（首次连接）" } else { ($payload.oldAddresses -join ", ") }
$newText = $payload.newAddresses -join ", "
$body = "旧地址：$oldText`r`n新地址：$newText`r`n`r`n手机端处理办法：`r`n1. 优先重新打开语音助手，等待自动发现。`r`n2. 若自动发现失败，进入“桥设置”，填写新地址，保存后再连接。"
$form = New-Object System.Windows.Forms.Form
try {
  $form.Text = $title
  $form.StartPosition = "CenterScreen"
  $form.Size = New-Object System.Drawing.Size(520, 320)
  $form.TopMost = $true
  $label = New-Object System.Windows.Forms.Label
  $label.Text = $body
  $label.AutoSize = $true
  $label.MaximumSize = New-Object System.Drawing.Size(470, 0)
  $label.Location = New-Object System.Drawing.Point(20, 20)
  $form.Controls.Add($label)
  $button = New-Object System.Windows.Forms.Button
  $button.Text = "我已看到"
  $button.DialogResult = [System.Windows.Forms.DialogResult]::OK
  $button.Size = New-Object System.Drawing.Size(120, 32)
  $button.Location = New-Object System.Drawing.Point(190, 235)
  $form.Controls.Add($button)
  $form.AcceptButton = $button
  [void]$form.ShowDialog()
} finally {
  $form.Dispose()
}

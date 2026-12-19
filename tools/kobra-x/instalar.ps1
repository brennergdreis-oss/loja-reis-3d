# Instala o envio automático da Kobra X: roda todo dia às 22h e, se o PC estiver
# desligado nesse horário, roda assim que ele for ligado. Não precisa de administrador.
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path $dir 'kobra_sync.py'
$pyw = (Get-Command pyw.exe -ErrorAction SilentlyContinue).Source
if (-not $pyw) { $pyw = (Get-Command pythonw.exe -ErrorAction Stop).Source }
$action = New-ScheduledTaskAction -Execute $pyw -Argument "`"$script`"" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -Daily -At 22:00
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName 'Reis3D Kobra X' -Description 'Envia ao Gestor as impressões da Kobra X (AnycubicSlicerNext) para confirmar.' `
  -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Host "Tarefa 'Reis3D Kobra X' criada: todo dia às 22h (ou ao ligar o PC, se estiver desligado)."

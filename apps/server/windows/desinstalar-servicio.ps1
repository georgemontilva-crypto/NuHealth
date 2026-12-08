# Detiene el servidor de NuHealth y quita su arranque automatico y su regla del cortafuegos.
# Los datos de la clinica (C:\ProgramData\NuHealth) NO se borran.
param([Parameter(Mandatory = $true)][string]$Dir)

$ErrorActionPreference = "SilentlyContinue"
$TaskName = "NuHealth Servidor"
$Node = Join-Path $Dir "node.exe"

Stop-ScheduledTask -TaskName $TaskName
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Get-Process node | Where-Object { $_.Path -eq $Node } | Stop-Process -Force
Get-NetFirewallRule -DisplayName "NuHealth (servidor)" | Remove-NetFirewallRule
Remove-Item (Join-Path $Dir ".env") -Force
exit 0

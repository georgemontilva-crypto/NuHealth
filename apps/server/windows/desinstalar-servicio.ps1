# Detiene el servidor de NuHealth y su base de datos, y quita su arranque automatico y su regla del cortafuegos.
# Los datos de la clinica (C:\ProgramData\NuHealth) NO se borran.
param([Parameter(Mandatory = $true)][string]$Dir)

$ErrorActionPreference = "SilentlyContinue"
$TaskName = "NuHealth Servidor"
$PgService = "NuHealthPostgres"
$Node = Join-Path $Dir "node.exe"
$PgCtl = Join-Path $Dir "pgsql\bin\pg_ctl.exe"

Stop-ScheduledTask -TaskName $TaskName
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Get-Process node | Where-Object { $_.Path -eq $Node } | Stop-Process -Force
if (Get-Service -Name $PgService) {
  Stop-Service -Name $PgService -Force
  if (Test-Path $PgCtl) { & $PgCtl unregister -N $PgService | Out-Null } else { & sc.exe delete $PgService | Out-Null }
}
Get-NetFirewallRule -DisplayName "NuHealth (servidor)" | Remove-NetFirewallRule
Remove-Item (Join-Path $Dir ".env") -Force
exit 0

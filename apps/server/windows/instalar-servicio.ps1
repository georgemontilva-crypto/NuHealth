# Deja el servidor de NuHealth funcionando en esta computadora:
#   - guarda los datos en C:\ProgramData\NuHealth, accesibles solo para el sistema y los administradores;
#   - lo registra para que arranque solo al encender el equipo (sin que nadie inicie sesión) y se
#     levante de nuevo si se cae;
#   - abre en el cortafuegos los puertos que usan los demás equipos de la clínica.
# Lo ejecuta el instalador con permisos de administrador. Se puede volver a ejecutar sin problema.
param(
  [Parameter(Mandatory = $true)][string]$Dir,
  [string]$DataDir = (Join-Path $env:ProgramData "NuHealth"),
  [int]$Port = 4400,
  [int]$HttpsPort = 4443
)

$ErrorActionPreference = "Stop"
$TaskName = "NuHealth Servidor"
$RuleName = "NuHealth (servidor)"
$Node = Join-Path $Dir "node.exe"
$Entry = Join-Path $Dir "index.mjs"

if (-not (Test-Path $Node) -or -not (Test-Path $Entry)) {
  Write-Output "No se encontro el servidor en $Dir"
  exit 2
}

# 1. Carpeta de datos, cerrada a los usuarios comunes del equipo (S-1-5-18 = sistema, S-1-5-32-544 = administradores).
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
& icacls $DataDir /inheritance:r /grant "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" | Out-Null

# 2. Configuracion del servidor. Las rutas van con barras normales para que se lean sin sorpresas.
$env_lines = @(
  "PORT=$Port",
  "NUHEALTH_HTTPS_PORT=$HttpsPort",
  "NUHEALTH_DATA_DIR=$($DataDir -replace '\\', '/')",
  "NUHEALTH_LOG_FILE=$((Join-Path $DataDir 'servidor.log') -replace '\\', '/')"
)
[System.IO.File]::WriteAllLines((Join-Path $Dir ".env"), $env_lines, (New-Object System.Text.UTF8Encoding $false))

# 3. Arranque automatico con el equipo, como cuenta del sistema.
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Node } | Stop-Process -Force -ErrorAction SilentlyContinue
}
$action = New-ScheduledTaskAction -Execute $Node -Argument "`"$Entry`"" -WorkingDirectory $Dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "S-1-5-18" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description "Servidor local de NuHealth: base de datos y acceso desde los equipos de la clinica." -Force | Out-Null

# 4. Cortafuegos: solo en redes privadas o de dominio. En una red marcada como publica, Windows seguira bloqueando.
try {
  Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port, $HttpsPort `
    -Profile Private, Domain -Program $Node | Out-Null
  $public = Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq "Public" }
  if ($public) { Write-Output "Aviso: la red de este equipo esta marcada como publica. Marcala como privada para que entren los demas equipos." }
} catch {
  Write-Output "Aviso: no se pudo configurar el cortafuegos: $($_.Exception.Message)"
}

# 5. Arranca ahora y espera a que responda.
Start-ScheduledTask -TaskName $TaskName
$deadline = (Get-Date).AddSeconds(120)
while ((Get-Date) -lt $deadline) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 3
    if ($r.StatusCode -eq 200) {
      Write-Output "Servidor de NuHealth funcionando en http://localhost:$Port"
      exit 0
    }
  } catch { Start-Sleep -Seconds 2 }
}
Write-Output "El servidor se registro, pero todavia no responde. Revisa $DataDir\servidor.log"
exit 1

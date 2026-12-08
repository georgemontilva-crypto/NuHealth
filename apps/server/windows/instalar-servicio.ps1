# Deja el servidor de NuHealth funcionando en esta computadora:
#   - guarda los datos en C:\ProgramData\NuHealth, accesibles solo para el sistema y los administradores;
#   - instala PostgreSQL como servicio de Windows (si viene incluido) y crea la base de datos;
#   - registra el servidor para que arranque solo al encender el equipo (sin que nadie inicie sesion)
#     y se levante de nuevo si se cae;
#   - abre en el cortafuegos los puertos que usan los demas equipos de la clinica.
# Lo ejecuta el instalador con permisos de administrador. Se puede volver a ejecutar sin problema.
param(
  [Parameter(Mandatory = $true)][string]$Dir,
  [string]$DataDir = (Join-Path $env:ProgramData "NuHealth"),
  [int]$Port = 4400,
  [int]$HttpsPort = 4443,
  [int]$PgPort = 54329
)

$ErrorActionPreference = "Stop"
$TaskName = "NuHealth Servidor"
$RuleName = "NuHealth (servidor)"
$PgService = "NuHealthPostgres"
$Node = Join-Path $Dir "node.exe"
$Entry = Join-Path $Dir "index.mjs"
$PgBin = Join-Path $Dir "pgsql\bin"
$PgData = Join-Path $DataDir "postgres"
$PgKeyFile = Join-Path $DataDir "postgres.clave"

if (-not (Test-Path $Node) -or -not (Test-Path $Entry)) {
  Write-Output "No se encontro el servidor en $Dir"
  exit 2
}

# Ejecuta un programa y guarda todo lo que dice en el registro de instalacion. Devuelve su codigo de salida.
function Invoke-Logged([string]$Exe, [string[]]$Arguments) {
  $out = Join-Path $env:TEMP "nuhealth-out.txt"
  $err = Join-Path $env:TEMP "nuhealth-err.txt"
  $quoted = $Arguments | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }
  $p = Start-Process -FilePath $Exe -ArgumentList $quoted -Wait -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  Add-Content -Path $Log -Value ("> " + (Split-Path $Exe -Leaf) + " (codigo " + $p.ExitCode + ")")
  Get-Content $out, $err -ErrorAction SilentlyContinue | Add-Content -Path $Log
  Remove-Item $out, $err -Force -ErrorAction SilentlyContinue
  return $p.ExitCode
}

# Ejecuta un programa con la cuenta del sistema (la misma con la que correra el servicio) y espera a que termine.
# Hace falta para crear la base: sus archivos quedan en una carpeta que solo el sistema y los administradores
# pueden abrir, y PostgreSQL renuncia a los permisos de administrador al arrancar.
function Invoke-AsSystem([string]$Exe, [string[]]$Arguments) {
  $name = "NuHealth instalacion " + [guid]::NewGuid().ToString("N").Substring(0, 8)
  $out = Join-Path $DataDir "paso.log"
  $quoted = ($Arguments | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join " "
  $action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument ('/c ""' + $Exe + '" ' + $quoted + ' > "' + $out + '" 2>&1"')
  $principal = New-ScheduledTaskPrincipal -UserId "S-1-5-18" -LogonType ServiceAccount -RunLevel Highest
  Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Force | Out-Null
  try {
    Start-ScheduledTask -TaskName $name
    $deadline = (Get-Date).AddMinutes(5)
    do {
      Start-Sleep -Milliseconds 700
      $task = Get-ScheduledTask -TaskName $name
      $info = Get-ScheduledTaskInfo -TaskName $name
    } while (($task.State -eq "Running" -or $info.LastTaskResult -eq 267009 -or $info.LastTaskResult -eq 267011) -and (Get-Date) -lt $deadline)
    $code = $info.LastTaskResult
  } finally {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  }
  Add-Content -Path $Log -Value ("> " + (Split-Path $Exe -Leaf) + " como sistema (codigo " + $code + ")")
  Get-Content $out -ErrorAction SilentlyContinue | Add-Content -Path $Log
  Remove-Item $out -Force -ErrorAction SilentlyContinue
  return $code
}

# 1. Carpeta de datos, cerrada a los usuarios comunes del equipo (S-1-5-18 = sistema, S-1-5-32-544 = administradores).
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
& icacls $DataDir /inheritance:r /grant "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" | Out-Null
$Log = Join-Path $DataDir "instalacion.log"
Add-Content -Path $Log -Value ("`n=== Instalacion " + (Get-Date -Format s) + " ===")
trap {
  Add-Content -Path $Log -Value ("ERROR: " + $_.Exception.Message)
  Write-Output ("Error: " + $_.Exception.Message)
  exit 3
}

# Se detiene el servidor si ya estaba instalado (una actualizacion).
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Node } | Stop-Process -Force -ErrorAction SilentlyContinue
}

# 2. PostgreSQL como servicio de Windows. Escucha solo en esta computadora.
$DatabaseUrl = $null
if (Test-Path (Join-Path $PgBin "postgres.exe")) {
  if (Test-Path $PgKeyFile) {
    $PgPassword = (Get-Content $PgKeyFile -Raw).Trim()
  } else {
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $PgPassword = -join ($bytes | ForEach-Object { $_.ToString("x2") })
    [System.IO.File]::WriteAllText($PgKeyFile, $PgPassword, (New-Object System.Text.UTF8Encoding $false))
  }

  if (-not (Test-Path (Join-Path $PgData "PG_VERSION"))) {
    Write-Output "Creando la base de datos PostgreSQL..."
    $pwFile = Join-Path $DataDir "pw.tmp"
    [System.IO.File]::WriteAllText($pwFile, $PgPassword, (New-Object System.Text.UTF8Encoding $false))
    try {
      $code = Invoke-AsSystem (Join-Path $PgBin "initdb.exe") @("-D", $PgData, "-U", "nuhealth", "-A", "scram-sha-256", "--pwfile=$pwFile", "-E", "UTF8", "--locale-provider=icu", "--icu-locale=es", "--locale=C")
      if ($code -ne 0) { throw "initdb termino con codigo $code" }
    } finally {
      Remove-Item $pwFile -Force -ErrorAction SilentlyContinue
    }
    Add-Content -Path (Join-Path $PgData "postgresql.conf") -Value @(
      "",
      "# NuHealth",
      "listen_addresses = '127.0.0.1'",
      "port = $PgPort",
      "logging_collector = on",
      "log_rotation_size = 10MB",
      "log_truncate_on_rotation = on",
      "log_filename = 'postgres-%a.log'"
    )
  }

  # El servicio se registra de nuevo en cada instalacion: asi apunta siempre a los programas recien copiados.
  if (Get-Service -Name $PgService -ErrorAction SilentlyContinue) {
    Stop-Service -Name $PgService -Force -ErrorAction SilentlyContinue
    Invoke-Logged (Join-Path $PgBin "pg_ctl.exe") @("unregister", "-N", $PgService) | Out-Null
  }
  $code = Invoke-Logged (Join-Path $PgBin "pg_ctl.exe") @("register", "-N", $PgService, "-D", $PgData, "-S", "auto", "-w")
  if ($code -ne 0) { throw "No se pudo registrar el servicio de PostgreSQL (codigo $code)" }
  & sc.exe description $PgService "Base de datos de NuHealth." | Out-Null
  & sc.exe failure $PgService reset= 86400 actions= restart/5000/restart/5000/restart/60000 | Out-Null
  Start-Service -Name $PgService

  $env:PGPASSWORD = $PgPassword
  $ready = $false
  foreach ($i in 1..60) {
    & (Join-Path $PgBin "pg_isready.exe") -h 127.0.0.1 -p $PgPort -q
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
  }
  if (-not $ready) { throw "PostgreSQL no respondio. Revisa $PgData\log" }
  $exists = & (Join-Path $PgBin "psql.exe") -h 127.0.0.1 -p $PgPort -U nuhealth -d postgres -tAc "select 1 from pg_database where datname = 'nuhealth'"
  if ("$exists".Trim() -ne "1") {
    $code = Invoke-Logged (Join-Path $PgBin "createdb.exe") @("-h", "127.0.0.1", "-p", "$PgPort", "-U", "nuhealth", "-E", "UTF8", "nuhealth")
    if ($code -ne 0) { throw "No se pudo crear la base de datos (codigo $code)" }
  }
  $env:PGPASSWORD = $null
  $DatabaseUrl = "postgres://nuhealth:$PgPassword@127.0.0.1:$PgPort/nuhealth"
  Write-Output "PostgreSQL funcionando como servicio ($PgService)."
}

# 3. Configuracion del servidor. Va en la carpeta de datos (cerrada), porque incluye la clave de la base.
$env_lines = @(
  "PORT=$Port",
  "NUHEALTH_HTTPS_PORT=$HttpsPort",
  "NUHEALTH_DATA_DIR=$($DataDir -replace '\\', '/')",
  "NUHEALTH_LOG_FILE=$((Join-Path $DataDir 'servidor.log') -replace '\\', '/')"
)
if ($DatabaseUrl) { $env_lines += "DATABASE_URL=$DatabaseUrl" }
[System.IO.File]::WriteAllLines((Join-Path $DataDir ".env"), $env_lines, (New-Object System.Text.UTF8Encoding $false))
Remove-Item (Join-Path $Dir ".env") -Force -ErrorAction SilentlyContinue

# 4. Arranque automatico con el equipo, como cuenta del sistema. Trabaja desde la carpeta de datos, donde esta su configuracion.
$action = New-ScheduledTaskAction -Execute $Node -Argument "`"$Entry`"" -WorkingDirectory $DataDir
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "S-1-5-18" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description "Servidor local de NuHealth: acceso desde los equipos de la clinica." -Force | Out-Null

# 5. Cortafuegos: solo en redes privadas o de dominio. En una red marcada como publica, Windows seguira bloqueando.
try {
  Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port, $HttpsPort `
    -Profile Private, Domain -Program $Node | Out-Null
  $public = Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq "Public" }
  if ($public) { Write-Output "Aviso: la red de este equipo esta marcada como publica. Marcala como privada para que entren los demas equipos." }
} catch {
  Write-Output "Aviso: no se pudo configurar el cortafuegos: $($_.Exception.Message)"
}

# 6. Arranca ahora y espera a que responda.
Start-ScheduledTask -TaskName $TaskName
$deadline = (Get-Date).AddSeconds(180)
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

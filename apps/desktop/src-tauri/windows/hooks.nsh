; Pasos propios de NuHealth dentro del instalador de Windows.
; El instalador copia la app y la carpeta "servidor"; estos pasos dejan el servidor funcionando.

!define NUHEALTH_PS '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass'

; Antes de copiar archivos: si ya habia una version instalada, se detiene el servidor para poder reemplazarlo.
!macro NSIS_HOOK_PREINSTALL
  nsExec::ExecToLog 'schtasks.exe /Change /TN "NuHealth Servidor" /DISABLE'
  Pop $0
  nsExec::ExecToLog 'schtasks.exe /End /TN "NuHealth Servidor"'
  Pop $0
  nsExec::ExecToLog 'net.exe stop NuHealthPostgres'
  Pop $0
  nsExec::ExecToLog `${NUHEALTH_PS} -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $$_.Path -like '*\servidor\node.exe' } | Stop-Process -Force -ErrorAction SilentlyContinue"`
  Pop $0
  Sleep 1500
!macroend

; Despues de copiar: datos, arranque automatico, cortafuegos, y se espera a que el servidor responda.
!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Preparando el servidor de NuHealth..."
  nsExec::ExecToLog `${NUHEALTH_PS} -File "$INSTDIR\servidor\instalar-servicio.ps1" -Dir "$INSTDIR\servidor"`
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION|MB_OK "NuHealth se instalo, pero el servidor no arranco (codigo $0).$\n$\nReinicia el equipo. Si sigue sin abrir, revisa C:\ProgramData\NuHealth\servidor.log" /SD IDOK
  ${EndIf}
!macroend

; Al desinstalar: se detiene el servidor y se quita su arranque. Los datos de la clinica no se tocan.
!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToLog `${NUHEALTH_PS} -File "$INSTDIR\servidor\desinstalar-servicio.ps1" -Dir "$INSTDIR\servidor"`
  Pop $0
  Sleep 1000
!macroend

# App del paciente

Una app para el teléfono del paciente, **separada** del sistema de la clínica. El paciente ve sus
resultados de laboratorio, pide, confirma y cancela citas (presenciales o virtuales), se identifica
en recepción con un código y tiene a mano el teléfono de emergencias.

## Cómo se conectan

```
 Teléfono del paciente ──► Servicio de la app (internet) ◄── NuHealth (dentro de la clínica)
        apps/paciente            apps/portal                     apps/server
```

- **NuHealth nunca se expone a internet.** Es la clínica la que llama al servicio, una vez por
  minuto: sube lo que cada paciente puede ver y baja lo que los pacientes pidieron.
- **Sin internet la clínica sigue trabajando.** La app muestra lo último que recibió y las
  solicitudes quedan en cola hasta la siguiente sincronización.
- **La clínica siempre decide.** Una cita pedida por la app se agenda solo si el horario sigue
  libre en la agenda de la clínica; si recepción lo ocupó antes, el paciente recibe el aviso.
- **A la nube sale lo mínimo.** Solo los pacientes con la app activa, y de ellos: nombre, documento,
  número de historia, citas y resultados ya validados. Nada de consultas, diagnósticos, alergias,
  antecedentes ni cobros.
- Todo lo que hace la app queda en la auditoría de la clínica con el usuario `app-del-paciente`.

## Puesta en marcha

### 1. Publicar el servicio (una vez)

El servicio es `apps/portal` y sirve también la app web (`apps/paciente`). Necesita:

| Variable | Para qué |
| --- | --- |
| `DATABASE_URL` | PostgreSQL del servicio. **Obligatoria en producción**: sin ella usa una base embebida que se pierde al redesplegar. |
| `PORTAL_SYNC_KEY` | Clave de enlace, de al menos 24 caracteres al azar. Es la misma que se escribe en NuHealth. |
| `PORT` | Puerto (lo pone la plataforma). |

En Railway (o similar): un servicio nuevo desde este repositorio más una base PostgreSQL.

- Compilar: `npm ci && npm run build -w @nuhealth/portal`
- Iniciar: `npm run start -w @nuhealth/portal`
- Comprobación de salud: `/health`

Para generar la clave de enlace: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`

El servicio debe quedar en **https** con dominio propio (por ejemplo `pacientes.miclinica.com`):
sin https el teléfono no deja instalar la app ni generar el código de identidad.

### 2. Enlazar la clínica

En NuHealth: **Ajustes → App del paciente**. Escribe la dirección del servicio y la clave de enlace,
el teléfono de emergencias, los días y horas en que se ofrecen citas, y actívala. «Sincronizar
ahora» confirma que el enlace funciona.

### 3. Dar acceso a un paciente

En la ficha del paciente: **App del paciente → Dar acceso a la app**. Sale un código de 8 caracteres
que se le entrega **en persona, después de ver su documento**. Vale 7 días y una sola vez.

El paciente abre la dirección del servicio en su teléfono, elige «Tengo un código de activación»,
escribe su documento, el código y una contraseña. Después puede añadir la app a la pantalla de
inicio (en iPhone: Compartir → Añadir a inicio; en Android: Instalar aplicación).

Si olvida la contraseña, se le genera otro código y crea la cuenta de nuevo.
**Retirar acceso** borra su cuenta y sus datos del servicio en la siguiente sincronización.

### 4. Comprobar identidad en recepción

El paciente abre «Mi código» y dicta 6 números que cambian cada 30 segundos. En su ficha,
**Comprobar identidad** los verifica. Funciona aunque ni el teléfono ni la clínica tengan internet.

## Probarlo en tu equipo

```powershell
# Terminal 1: el servicio de la app (base embebida, solo para pruebas)
$env:PORTAL_SYNC_KEY = "una-clave-de-prueba-de-24-caracteres"
npm run build -w @nuhealth/portal
npm run start -w @nuhealth/portal        # http://localhost:4500

# Terminal 2: NuHealth
npm run dev
```

En Ajustes → App del paciente usa `http://localhost:4500` y la misma clave.

## Qué incluye esta primera etapa y qué falta

Incluye: cuenta del paciente, resultados validados, citas (pedir, confirmar, cancelar; presencial o
virtual), código de identidad, botón de llamada de emergencia.

Pendiente, en este orden:

1. Firmar consentimientos desde la app.
2. Ver y aprobar cobros o presupuestos.
3. Videollamada para las citas virtuales (hoy la cita queda marcada como virtual y la clínica
   contacta al paciente).
4. Solicitud de ambulancia con ubicación. El botón actual **llama por teléfono**, que es lo que debe
   seguir funcionando siempre: una solicitud por internet no puede ser la única vía en una emergencia.
5. Pólizas de la clínica (opcional): contratarlas y agendar por póliza.
6. Versión para las tiendas (App Store y Google Play) y avisos al teléfono.

## Antes de usarla con pacientes reales

- Los datos de salud pasan a estar también en un servidor en internet. Hay que revisar con un
  abogado el consentimiento del paciente para usar la app, dónde se aloja el servicio y el contrato
  con el proveedor (ver [revision-legal.md](revision-legal.md)).
- El servicio queda expuesto a internet: conviene una revisión de seguridad externa antes de
  abrirlo a todos los pacientes.
- El código de activación se entrega solo en persona y con el documento a la vista. Quien lo tenga
  junto con el número de documento puede crear la cuenta.
- La cuenta del paciente se protege solo con contraseña; todavía no tiene segundo factor.

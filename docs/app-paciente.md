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
| `PORTAL_ICE_SERVERS` | Opcional. Servidores para las videollamadas, en JSON. Ver «Videollamadas». |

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

**Al registrarlo.** Con la app activada, cada paciente nuevo sale del registro con su código de
activación en pantalla: se le entrega ahí mismo, con su documento a la vista. (Se apaga en Ajustes →
App del paciente → «Dar acceso al registrar al paciente».) A un paciente que ya existía se le da
desde su ficha: **App del paciente → Dar acceso a la app**.

El paciente abre la dirección del servicio en su teléfono, toca «Tengo un código de activación»,
escribe su documento, el código (vale 7 días y una sola vez) y una contraseña. Después puede añadir
la app a la pantalla de inicio.

**Por correo (opcional).** Si el servicio tiene el correo configurado y el paciente dejó el suyo en
la clínica, puede crear la cuenta él mismo, sin el código: en la app toca «Olvidé mi contraseña o no
tengo código», escribe su documento y le llega un código de 6 números que vale 15 minutos. Lo mismo
sirve para cambiar una contraseña olvidada. Solo funciona para pacientes a quienes la clínica ya dio
acceso.

Para activarlo, en el servicio (Railway → Variables):

| Variable | Valor |
| --- | --- |
| `RESEND_API_KEY` | La clave de una cuenta de [Resend](https://resend.com) (tiene plan gratuito). |
| `PORTAL_EMAIL_FROM` | Remitente, con un dominio verificado en Resend: `Mi Clínica <no-responder@miclinica.com>` |

Con el correo, la cuenta queda tan protegida como el correo del paciente: quien entre a ese buzón y
sepa su documento puede entrar a la app. Por eso el correo debe ser el que el paciente dio en
persona, y conviene confirmarlo al registrarlo.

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

### 5. Pedir una firma o una aprobación

En la ficha del paciente, dentro de **App del paciente → Firmas y aprobaciones → Pedir**:

- **Consentimiento informado.** Se emite primero en «Constancias y reposos». El paciente lo lee
  completo en su teléfono, marca que lo leyó, escribe su nombre y firma con el dedo. La firma queda
  en el PDF del documento, con la fecha y la huella del texto firmado.
- **Cobro.** Se crea primero en Caja. El paciente ve cada concepto y el total, y aprueba o no. En la
  app no se paga: el pago sigue haciéndose en la clínica.

Una respuesta registrada no se puede borrar ni cambiar. Si la clínica anula el documento o el cobro
antes de la respuesta, la solicitud desaparece de la app y una firma tardía no vale. Mientras el
paciente no responda, la solicitud se puede retirar.

### 6. Videollamadas

Una cita marcada como **virtual** tiene su sala. Abre 15 minutos antes y cierra una hora después.

- El paciente entra desde la cita, en su app.
- El profesional entra desde la cita en la Agenda, con «Entrar a la videollamada». Se abre en el
  navegador del equipo. Ese enlace lleva una clave propia de la cita: no se comparte.
- El video y el audio van directo de un equipo al otro, cifrados por el navegador. No pasan por la
  clínica ni se graban. La consulta se registra, como siempre, en NuHealth.

**Servidor de relevo (TURN).** Para encontrarse, los dos equipos usan por defecto un servidor
público de Google que solo les dice su dirección. En muchas redes móviles y de empresas eso no
basta y la llamada no conecta: hace falta un servidor de relevo. Se contrata (Twilio, Metered,
Cloudflare) o se instala uno propio (coturn) y se configura así:

```
PORTAL_ICE_SERVERS=[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.miclinica.com:3478","username":"usuario","credential":"clave"}]
```

Sin relevo, cuente con que una parte de las llamadas no conectará; la app lo avisa y sugiere cambiar
de red o seguir por teléfono. El servicio debe correr en **una sola instancia**: las salas viven en
memoria.

### 7. Ambulancia

Se activa en **Ajustes → App del paciente → Atender solicitudes de ambulancia**. Actívala solo si
siempre hay alguien frente al sistema que pueda responder.

- El paciente toca «Pedir ambulancia». La app envía su ubicación (o la dirección que escriba, si el
  teléfono no la entrega), qué le pasa y un teléfono.
- En la clínica salta un aviso en todas las pantallas, con sonido, el teléfono del paciente y un
  enlace al mapa. Llega en unos 5 segundos si la clínica tiene internet.
- Quien atiende escribe qué se hizo. El paciente ve en su app «La clínica recibió tu solicitud» y
  luego «La clínica ya te está atendiendo». Queda registrado quién atendió y cuándo.

**Límites que hay que conocer.** Si la clínica está sin internet o nadie mira la pantalla, la
solicitud no la ve nadie. Por eso la app muestra siempre el botón de llamar, avisa cuando la clínica
todavía no la recibió y pide llamar si pasa un minuto. La app no sustituye al número de emergencias.

### 8. Planes de salud (opcional)

La clínica puede ofrecer sus propios planes: el paciente paga una mensualidad y, mientras está al
día, tiene servicios incluidos o con descuento.

1. **Ajustes → Planes de salud → Nuevo plan.** Nombre, mensualidad y beneficios. Cada beneficio es
   «incluido» o «con descuento», puede tener un tope de veces al año y un **plazo de espera**: los
   meses pagados que hacen falta para usarlo. «Cargar los más comunes» trae un punto de partida
   (consultas y emergencias desde el primer día; laboratorio y especialistas al mes; estudios a los
   3 meses; hospitalización, cirugía y chequeo anual a los 6; maternidad a los 10) que se ajusta a
   lo que la clínica de verdad ofrece.
2. **Ajustes → App del paciente → Ofrecer los planes de salud**, para que salgan en la app.
3. El paciente lo solicita en la app, o recepción lo afilia desde su ficha.
4. **Ficha → Plan de salud → Cargar mensualidades a Caja.** Se crea un cobro normal; cuando queda
   pagado, esos meses cuentan. Lo pagado define hasta qué día está cubierto y qué beneficios ya
   tiene habilitados. El paciente lo ve en «Mi plan» y, al pedir una cita, puede marcar «Por mi plan».

Lo que todavía hace el personal a mano: aplicar el descuento al crear el cobro y llevar la cuenta
de los topes anuales. El sistema muestra qué está habilitado, pero no descuenta solo. En la app no
se paga.

## App para Android (Google Play)

La misma app se empaqueta como aplicación de Android con Capacitor (`apps/paciente/android`). Lleva
la interfaz dentro y habla con el servicio de la clínica por internet; pide permiso de cámara y
micrófono (videollamada) y de ubicación (ambulancia) solo cuando hacen falta.

**Compilarla.** En GitHub → Actions → «App del paciente (Android)» → *Run workflow*, con la dirección
https del servicio. Deja un instalable de prueba (`mi-clinica-prueba-apk`) para instalar a mano en
un teléfono.

**Publicarla en Google Play.** Hace falta firmarla con una clave propia, que se crea una sola vez en
tu equipo y **no se sube al repositorio**:

```powershell
keytool -genkeypair -v -keystore mi-clinica.jks -alias mi-clinica -keyalg RSA -keysize 2048 -validity 10000
[Convert]::ToBase64String([IO.File]::ReadAllBytes("mi-clinica.jks")) | Set-Clipboard
```

En GitHub → Settings → Secrets and variables → Actions se guardan cuatro secretos:
`ANDROID_KEYSTORE_BASE64` (lo copiado), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`
(`mi-clinica`) y `ANDROID_KEY_PASSWORD`. Con ellos, la misma compilación deja además
`mi-clinica-google-play-aab`, que es el archivo que se sube a Google Play Console. Guarda el `.jks`
y sus contraseñas en un lugar seguro: sin ellos no se puede actualizar la app publicada.

Antes de publicar: el identificador `com.nuhealth.paciente` y el nombre «Mi clínica» se cambian en
`apps/paciente/capacitor.config.ts` y `android/app/build.gradle` (después de publicada, el
identificador ya no se puede cambiar). Google pide además una política de privacidad publicada, la
declaración de datos de salud y capturas de pantalla.

**iPhone.** Usa el mismo código; falta generar el proyecto de Xcode y firmarlo con los certificados
de la cuenta de Apple Developer. Apple revisa con más rigor las apps de salud.

## Qué incluye y qué falta

Incluye: cuenta del paciente, resultados validados, citas (pedir, confirmar, cancelar; presencial o
virtual), videollamada, código de identidad, llamada de emergencia y solicitud de ambulancia con
ubicación, firma de consentimientos, aprobación de cobros y planes de salud con plazos de espera. Lo que el paciente pide llega a la
clínica en segundos, no al minuto siguiente.

Pendiente, en este orden:

1. Planes de salud: descuento automático en Caja, control de topes anuales y pago en línea.
2. Publicación en Google Play (la app ya compila), versión para iPhone y avisos al teléfono.

## Antes de usarla con pacientes reales

- Los datos de salud pasan a estar también en un servidor en internet. Hay que revisar con un
  abogado el consentimiento del paciente para usar la app, dónde se aloja el servicio y el contrato
  con el proveedor (ver [revision-legal.md](revision-legal.md)).
- El servicio queda expuesto a internet: conviene una revisión de seguridad externa antes de
  abrirlo a todos los pacientes.
- El código de activación se entrega solo en persona y con el documento a la vista. Quien lo tenga
  junto con el número de documento puede crear la cuenta.
- La cuenta del paciente se protege solo con contraseña; todavía no tiene segundo factor.
- La firma en la app es una firma electrónica simple: demuestra que se firmó desde la cuenta del
  paciente, cuándo y sobre qué texto exacto. Si eso basta para un consentimiento informado depende
  de la ley del país; hasta confirmarlo, conviene seguir firmando en papel los procedimientos de
  mayor riesgo.

# NuHealth

Sistema de gestión de clínicas que funciona sin internet. Los datos viven en la computadora o la red local de cada clínica.

Este repositorio contiene la **etapa 0 (base)** completa en su lógica y el primer módulo de la etapa 1 (pacientes).

## Qué incluye hoy

| Parte | Estado |
| --- | --- |
| Servidor local (Node.js + tRPC + Drizzle + PostgreSQL) | Funciona |
| Configuración inicial de la clínica y del administrador | Funciona |
| Inicio de sesión con freno a intentos por equipo (no bloquea la cuenta a los demás) y cierre por inactividad | Funciona |
| Segundo factor con códigos de 30 segundos (Google Authenticator, Microsoft Authenticator, Authy), códigos de recuperación y confirmación con código en acciones delicadas | Funciona |
| Usuarios con 8 roles y permisos por acción | Funciona |
| Auditoría encadenada con hash; la base rechaza modificarla o borrarla | Funciona |
| Pacientes: registro, búsqueda, ficha y edición | Funciona |
| Agenda: citas por profesional, sin cruces de horario, sala de espera y estados | Funciona |
| Historia clínica: consultas con signos vitales, diagnósticos, récipe e indicaciones para imprimir; al firmar quedan fijas y se amplían con notas adicionales | Funciona |
| Caja multimoneda: moneda principal y monedas aceptadas por clínica, tasas de cambio, cobros pagados mezclando monedas y métodos, vueltos, recibo imprimible y cierre del día por moneda | Funciona |
| Métodos de pago según el país y la moneda; recibo y récipe en PDF para compartir desde el teléfono | Funciona |
| Turnos de caja con arqueo: fondo inicial, ingresos y retiros, conteo al cerrar y diferencia por moneda | Funciona |
| Laboratorio: catálogo de exámenes, órdenes desde la ficha o la consulta, carga y validación de resultados, informe en PDF | Funciona |
| Farmacia e inventario: existencias por lote y vencimiento, entradas, ajustes, avisos de reposición y vencimiento, despacho (primero lo que vence antes) con cobro pendiente en Caja | Funciona |
| Catálogo CIE-10 en español: al escribir un diagnóstico en la consulta se sugiere por nombre o por código | Funciona |
| Hospitalización: camas por área, censo, ingreso, evoluciones, indicaciones y notas de enfermería con signos vitales, cambio de cama, egreso con resumen y cargos pendientes en Caja | Funciona |
| Alertas de alergia al recetar y al despachar (medicamento, grupo y reacción cruzada), con confirmación obligatoria y registro en la auditoría | Funciona |
| Documentos de la ficha: adjuntos en PDF o foto (consentimientos firmados, estudios, identificación) y emisión de constancias, reposos, referencias, informes y consentimientos en PDF | Funciona |
| Medicamentos en hospitalización: indicación con dosis, vía y frecuencia, registro de cada dosis dada o no dada con quién y cuándo, aviso de la dosis que toca | Funciona |
| Reportes por periodo: atención, morbilidad por diagnóstico y sexo, ingresos por servicio, consultas por profesional y hospitalización, con exportación a Excel | Funciona |
| Respaldos verificados: cada respaldo se vuelve a leer y descifrar, y cada semana se restaura en una base de prueba; respaldo automático antes de cada actualización | Funciona |
| App del paciente (aparte, conectada por un enlace de sincronización): resultados validados, pedir, confirmar y cancelar citas presenciales o virtuales, videollamada, código de identidad para recepción, llamada de emergencia y solicitud de ambulancia con ubicación, firma de consentimientos, aprobación de cobros y planes de salud con plazos de espera | En etapas; ver [docs/app-paciente.md](docs/app-paciente.md) |
| Factura fiscal | Pendiente |
| Interfaz en blanco y negro, modo oscuro, desplegables y calendario propios, usable desde el teléfono | Funciona |
| Respaldos cifrados: automático diario, manual, descarga y restauración en un equipo nuevo | Funciona |
| Licencias firmadas: prueba, gracia, solo lectura al vencer, reloj atrasado | Funciona |
| App de escritorio (Tauri) | Funciona; se compila y se prueba en GitHub Actions |
| Conexión cifrada en la red local (HTTPS con certificado propio de la clínica) | Funciona |
| Datos en el equipo: aviso si el disco del servidor no está cifrado (BitLocker o FileVault) y claves protegidas por Windows (DPAPI) | Funciona |
| Instalador de Windows con el servidor incluido: arranca solo con el equipo, datos en ProgramData, cortafuegos, actualización sin perder datos | Funciona |

## Requisitos

- [Node.js 22 o superior](https://nodejs.org)
- Git

No hace falta instalar PostgreSQL para desarrollar: sin configuración, el servidor usa un PostgreSQL embebido que guarda los datos en `apps/server/data`.

## Cómo ejecutarlo (Windows, PowerShell)

Abre PowerShell y ejecuta cada línea, una por una:

```powershell
git clone https://github.com/georgemontilva-crypto/NuHealth.git
cd NuHealth
npm install
npm run dev
```

Luego abre <http://localhost:5173> en el navegador. La primera vez pide el nombre de la clínica y crea la cuenta del administrador. Si esa configuración se hace desde otro equipo y no desde la computadora del servidor, pide además el código de instalación que el servidor muestra al arrancar.

Para detenerlo, presiona `Ctrl + C` en PowerShell.

### Probarlo como lo usaría una clínica

```powershell
npm run build
npm start
```

`npm run build` compila la interfaz y el servidor en un solo paso.

Abre <http://localhost:4400>. Desde otra computadora o un teléfono en la misma red, usa la dirección "En la red" que muestra PowerShell al arrancar (empieza por `https://`); la primera vez hay que instalar el certificado de la clínica en ese equipo, como explica la sección **Conexión segura**.

### Pruebas y verificación

```powershell
npm test
npm run typecheck
```

## Estructura

```
apps/
  server/     Servidor local: API, base de datos, auditoría
  desktop/    Interfaz (React) y envoltorio de escritorio (src-tauri)
  portal/     Servicio en internet de la app del paciente (aparte de la clínica)
  paciente/   App del paciente: web instalable en el teléfono
packages/
  shared/     Roles, permisos y validaciones que comparten servidor e interfaz
```

## Base de datos

- Las migraciones están en `apps/server/drizzle` y se aplican solas al arrancar el servidor.
- El instalador de Windows ya trae PostgreSQL y lo configura solo. Para desarrollar contra un PostgreSQL instalado, copia `apps/server/.env.example` como `apps/server/.env` y define `DATABASE_URL`.
- Después de cambiar `apps/server/src/db/schema.ts`, genera la migración con `npm run db:generate -w @nuhealth/server`.

## Conexión segura

Todo lo que viaja por la red de la clínica va cifrado. Como una clínica sin internet no puede pedir un certificado público, cada instalación crea al arrancar su propia autoridad certificadora y con ella firma el certificado del servidor.

- En la computadora del servidor se sigue entrando por `http://localhost:4400`.
- Desde cualquier otro equipo se entra por `https://<dirección>:4443`. Lo que llegue sin cifrar desde la red no se atiende: se redirige a la dirección segura.
- En cada computadora o teléfono se instala **una sola vez** el certificado de la clínica. Las instrucciones y la descarga están en `http://<dirección>:4400/certificado`, y también en **Ajustes → Conexión segura → Preparar otro equipo**. La huella que muestra esa página debe coincidir con la de Ajustes.
- El certificado del servidor se renueva solo antes de vencer y cuando cambia la dirección del equipo. La autoridad dura diez años y no cambia sola, para no tener que reinstalarla.
- Las claves están en `<carpeta de datos>/tls`. Si se borra esa carpeta se crea una autoridad nueva y hay que volver a instalar el certificado en todos los equipos.
- Variables: `NUHEALTH_HTTPS_PORT` cambia el puerto seguro; `NUHEALTH_TLS=off` apaga el cifrado (solo cuando otro programa ya pone HTTPS delante, como en Railway, donde además se detecta solo).

## Datos guardados en el equipo

NuHealth no cifra la base de datos por su cuenta: usa el cifrado de disco del sistema operativo, que protege todo el equipo si se lo roban.

- **Ajustes → Datos en este equipo** muestra si el disco donde están los datos está cifrado (BitLocker en Windows, FileVault en Mac) y avisa con los pasos para activarlo cuando no lo está. En Linux no se comprueba.
- En Windows, la clave de los respaldos y las claves de la conexión cifrada se guardan protegidas por el sistema (DPAPI, ámbito del equipo): la carpeta de datos copiada a otra computadora no las puede abrir. Las instalaciones anteriores se protegen solas al arrancar.
- Por eso, para mudar el servidor a otra computadora no se copia la carpeta de datos: se restaura un respaldo con la clave de recuperación.
- La protección de Windows no reemplaza a BitLocker: con el disco sin cifrar, quien se lleve la computadora entera puede recuperar las claves.

## Actualizar a una versión nueva

1. Descarga el instalador nuevo y ejecútalo en la computadora del servidor, encima de la versión instalada.
2. El instalador detiene el servidor, reemplaza el programa y lo vuelve a levantar. Los datos no se tocan.
3. Al arrancar, el servidor guarda un respaldo de la base tal como estaba y después aplica los cambios de la versión nueva. El nombre del respaldo queda en `servidor.log`.
4. Los demás equipos solo necesitan recargar la página.

Si los respaldos no están activados, la actualización se hace igual pero sin ese respaldo previo: actívalos antes.

## Catálogo CIE-10

El buscador de diagnósticos usa `apps/server/catalog/cie10.tsv` (unos 14.000 códigos en español). Se puede reemplazar por otra edición respetando el formato; el origen y las condiciones están en `apps/server/catalog/LEEME.md`. Si el archivo falta, la consulta funciona igual y el diagnóstico se escribe a mano.

## Respaldos

Se activan en **Ajustes → Respaldos**. Al activarlos el sistema muestra una **clave de recuperación** de 24 caracteres: es lo único que abre los respaldos, así que la clínica debe guardarla fuera de la computadora.

- Cada respaldo es un archivo `.nhbak` cifrado con AES-256-GCM.
- Hay un respaldo automático por día a partir de la hora configurada, y se puede hacer uno manual en cualquier momento.
- La carpeta de destino se cambia en Ajustes; lo recomendable es un disco externo.
- Para recuperar los datos en otra computadora: instala NuHealth, y en la primera pantalla elige **Tengo un respaldo**, sube el archivo y escribe la clave.
- Un respaldo de una versión anterior se restaura en una versión más nueva: el sistema aplica solo las migraciones que falten.
- Cada respaldo se vuelve a leer del disco y se descifra completo antes de darlo por bueno.
- Una vez por semana (o con el botón **Probar restauración**) el último respaldo se restaura entero en una base temporal y se cuenta que no falte nada. No toca los datos de la clínica. Si falla, administración ve un aviso en todas las pantallas.
- Al instalar una versión nueva, antes de cambiar nada en la base se guarda un respaldo de cómo estaba.
- Los documentos adjuntos viajan dentro del respaldo. Con miles de adjuntos pesados el respaldo crece y necesita más memoria: conviene adjuntar fotos y PDF livianos (el máximo por archivo es 8 MB).

## Licencias

Sin clave pública el servidor corre en **modo desarrollo** y no restringe nada. Para activar la verificación de licencias hay que generar el par de claves una sola vez.

### 1. Generar las claves (una sola vez, en tu PC)

```powershell
npx tsx apps/server/scripts/license.ts keygen
```

Esto crea dos archivos:

- La **clave privada** en tu carpeta de usuario (`.nuhealth\license-private.pem`). Con ella se emiten licencias: haz una copia segura y no la subas a GitHub.
- La **clave pública** en `apps/server/license-public.pem`. Esa sí se sube al repositorio:

```powershell
git add apps/server/license-public.pem
git commit -m "Clave pública de licencias"
git push
```

### 2. Emitir una licencia para una clínica

La clínica te envía el **código de su equipo**, que aparece en Ajustes → Licencia (formato `NH-XXXX-XXXX-XXXX`). Con ese código:

```powershell
npx tsx apps/server/scripts/license.ts issue --clinic "Centro Médico Ejemplo" --server NH-XXXX-XXXX-XXXX --plan clinica --days 365 --seats 10
```

El comando imprime un texto que empieza por `NH1.`. Se lo envías a la clínica (por WhatsApp o correo) y el administrador lo pega en Ajustes → Licencia → Instalar licencia. No hace falta internet.

Planes disponibles en `--plan`: `consultorio`, `centro`, `clinica`.

### Cómo se comporta

| Situación | Qué pasa |
| --- | --- |
| Instalación nueva sin licencia | 15 días de prueba con todo habilitado |
| Licencia vigente | Todo habilitado |
| Licencia vencida hace menos de 15 días | Sigue funcionando, con aviso |
| Licencia vencida hace más de 15 días, o prueba terminada | Solo lectura: se consulta, se imprime y se respalda, pero no se registran datos |
| Licencia de otra computadora | No se acepta |
| Fecha del equipo atrasada varios días | Solo lectura hasta corregirla |

El sistema nunca bloquea el acceso a los datos ya registrados ni los respaldos.

## Desplegar en Railway (para demostraciones)

Railway sirve para mostrar el sistema o probarlo desde cualquier lugar. No es la forma de uso de una clínica, que es local, así que no cargues ahí datos reales de pacientes.

Al importar el repositorio, Railway crea dos servicios: `@nuhealth/server` y `@nuhealth/desktop`. Solo hace falta el primero, porque el servidor ya incluye la interfaz.

1. **Borra `@nuhealth/desktop`:** abre ese servicio → Settings → baja hasta el final → Delete Service.
2. **Agrega la base de datos:** botón Create → Database → PostgreSQL.
3. **Conecta el servidor a la base:** abre `@nuhealth/server` → Variables → New Variable. Nombre `DATABASE_URL`, valor `${{Postgres.DATABASE_URL}}`.
4. **Disco persistente (recomendado):** clic derecho sobre `@nuhealth/server` → Attach Volume → Mount path `/data`. Luego agrega otra variable: nombre `NUHEALTH_DATA_DIR`, valor `/data`. Ahí se guardan la clave y los archivos de respaldo.
5. **Aplica los cambios:** botón Deploy.
6. **Dirección pública:** `@nuhealth/server` → Settings → Networking → Generate Domain.
7. **Configura la clínica:** abre la dirección y crea el administrador. Te pedirá el **código de instalación**, que aparece en los registros del servicio (Deployments → View Logs): sin ese código nadie más puede crear al administrador.

Sin `DATABASE_URL` el servidor usa la base embebida dentro del contenedor y los datos se pierden en cada despliegue.

**Importante: rutas vigiladas.** Al importar el repositorio, Railway solo vuelve a desplegar `@nuhealth/server` cuando cambia algo dentro de `apps/server`. Para que también despliegue los cambios de la interfaz: `@nuhealth/server` → Settings → Watch Paths, y deja estas dos rutas:

```
/apps/**
/packages/**
```

## Instalador de Windows

El instalador deja todo funcionando en la computadora que hará de servidor de la clínica, sin abrir PowerShell ni instalar nada más:

- Copia la app, el servidor, el programa que lo ejecuta y **PostgreSQL completo**, que queda instalado como servicio de Windows (`NuHealthPostgres`). Es la base de datos que se usa en una clínica: aguanta apagones y varios equipos a la vez. Escucha solo en la propia computadora.
- Si la instalación anterior usaba la base embebida, al arrancar pasa todos los datos a PostgreSQL, comprueba que no falte nada y conserva la base anterior con otro nombre.
- Registra el servidor para que **arranque solo al encender el equipo** (sin que nadie inicie sesión) y se levante de nuevo si se cae. Es la tarea programada "NuHealth Servidor", que corre con la cuenta del sistema.
- Guarda los datos en `C:\ProgramData\NuHealth`, accesibles solo para el sistema y los administradores del equipo. Ahí está también la configuración del servidor, que incluye la clave de la base. Los mensajes del servidor quedan en `servidor.log` dentro de esa carpeta.
- Abre en el cortafuegos los puertos 4400 y 4443 para redes privadas. Si la red de la clínica está marcada como pública en Windows, hay que marcarla como privada para que entren los demás equipos.
- Instalar una versión nueva encima actualiza el programa y conserva los datos. Desinstalar detiene el servidor y **no borra los datos**.

Para obtenerlo: pestaña **Actions** → **Instalador de Windows** → la ejecución más reciente → **Artifacts**. Cada compilación instala el resultado en la máquina de GitHub y comprueba que el servidor arranca, que una actualización conserva los datos y que la desinstalación no los borra.

Pide permisos de administrador al instalar. Como el instalador no está firmado con un certificado de editor, Windows muestra el aviso "Windows protegió su PC": se pulsa **Más información → Ejecutar de todas formas**.

En los demás equipos de la clínica no hace falta instalar nada: se entra con el navegador por la dirección segura (ver **Conexión segura**).

Para compilar la app en tu PC necesitas además [Rust](https://rustup.rs) y las herramientas de compilación de Visual Studio:

```powershell
npm run tauri -- dev
```

## Acceso y segundo factor

- **Intentos fallidos.** Cinco fallos seguidos desde un equipo contra un usuario frenan a ese equipo 15 minutos; los demás equipos siguen entrando. Veinte fallos de un equipo contra cualquier usuario lo dejan fuera para todos. La cuenta completa solo se bloquea ante un ataque desde muchos equipos (40 fallos), y aun así se entra desde la computadora del servidor.
- **Segundo factor.** Cada persona lo activa en **Ajustes → Segundo factor**: escanea un código QR con una app de códigos (Google Authenticator, Microsoft Authenticator, Authy o cualquiera compatible con TOTP) y desde entonces, para entrar, hacen falta la contraseña y el código de 6 dígitos que cambia cada 30 segundos. Funciona sin internet; solo necesita que la hora del teléfono y la del servidor estén correctas. Las cuentas de administración ven un aviso hasta que lo activan.
- **Códigos de recuperación.** Al activarlo se entregan 8 códigos de un solo uso por si se pierde el teléfono. Si tampoco se tienen, otro administrador quita el segundo factor de esa persona en **Usuarios**.
- **Acciones delicadas.** Ver la clave de recuperación de los respaldos, cambiar la contraseña de otra persona y quitarle el segundo factor piden un código vigente a quien tiene segundo factor.
- **Qué ve cada rol de la ficha.** Los antecedentes solo los ve y los escribe quien tiene acceso a la historia clínica. Las alergias las ven además recepción, farmacia y laboratorio. Caja y auditoría no reciben ninguna de las dos.
- Detrás de un proxy (Railway), define `NUHEALTH_TRUST_PROXY=1` para que el freno por equipo use la dirección real de cada visitante.

## App del paciente

Va aparte del sistema de la clínica y vive en internet. NuHealth no se expone: es la clínica la que
llama al servicio cada minuto, sube lo que cada paciente puede ver y baja lo que pidió. Cómo
publicarla, enlazarla y darle acceso a un paciente está en [docs/app-paciente.md](docs/app-paciente.md).

## Antes de usarlo con pacientes

- [`docs/revision-legal.md`](docs/revision-legal.md): el temario para revisar con un abogado o asesor sanitario del país.
- [`docs/piloto.md`](docs/piloto.md): el guion de la prueba piloto en una clínica.

## Seguridad: lo que ya está y lo que falta

Ya está: contraseñas con Argon2id, segundo factor con códigos de 30 segundos, sesiones con token que solo se guarda como hash, freno a intentos fallidos por equipo, permisos por rol en cada operación del servidor, auditoría inmutable, conexión cifrada en la red local, respaldos cifrados y licencias firmadas con Ed25519.

Falta antes de usarlo con pacientes reales: activar BitLocker en el equipo del servidor, activar la verificación de licencias, firmar el instalador y revisión legal.

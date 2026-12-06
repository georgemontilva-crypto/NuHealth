# NuHealth

Sistema de gestión de clínicas que funciona sin internet. Los datos viven en la computadora o la red local de cada clínica.

Este repositorio contiene la **etapa 0 (base)** y el primer módulo de la etapa 1 (pacientes).

## Qué incluye hoy

| Parte | Estado |
| --- | --- |
| Servidor local (Node.js + tRPC + Drizzle + PostgreSQL) | Funciona |
| Configuración inicial de la clínica y del administrador | Funciona |
| Inicio de sesión, bloqueo tras 5 intentos fallidos, cierre por inactividad | Funciona |
| Usuarios con 8 roles y permisos por acción | Funciona |
| Auditoría encadenada con hash; la base rechaza modificarla o borrarla | Funciona |
| Pacientes: registro, búsqueda, ficha y edición | Funciona |
| Interfaz en blanco y negro, modo oscuro, adaptable a teléfono | Funciona |
| App de escritorio (Tauri) | Estructura lista; se compila en GitHub Actions |
| Respaldos cifrados, licencias, instalador con servidor incluido, TLS en la red local | Pendiente |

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

Luego abre <http://localhost:5173> en el navegador. La primera vez pide el nombre de la clínica y crea la cuenta del administrador.

Para detenerlo, presiona `Ctrl + C` en PowerShell.

### Probarlo como lo usaría una clínica

```powershell
npm run build
npm start
```

Abre <http://localhost:4400>. Desde otra computadora o un teléfono en la misma red, usa la dirección "En la red" que muestra PowerShell al arrancar.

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
packages/
  shared/     Roles, permisos y validaciones que comparten servidor e interfaz
```

## Base de datos

- Las migraciones están en `apps/server/drizzle` y se aplican solas al arrancar el servidor.
- Para usar un PostgreSQL instalado, copia `apps/server/.env.example` como `apps/server/.env` y define `DATABASE_URL`.
- Después de cambiar `apps/server/src/db/schema.ts`, genera la migración con `npm run db:generate -w @nuhealth/server`.

## App de escritorio

El instalador de Windows se compila en GitHub: pestaña **Actions** → **Instalador de Windows** → **Run workflow**. Al terminar, el `.exe` queda en la sección **Artifacts** de esa ejecución.

Por ahora la app de escritorio es la ventana de la interfaz y se conecta a un servidor local que ya esté corriendo (`npm start`). El instalador que incluye el servidor y la base de datos es parte de lo pendiente.

Para compilarla en tu PC necesitas además [Rust](https://rustup.rs) y las herramientas de compilación de Visual Studio:

```powershell
npm run tauri -- dev
```

## Seguridad: lo que ya está y lo que falta

Ya está: contraseñas con Argon2id, sesiones con token que solo se guarda como hash, bloqueo por intentos fallidos, permisos por rol en cada operación del servidor y auditoría inmutable.

Falta antes de usarlo con pacientes reales: cifrado de la conexión en la red local (TLS), cifrado del volumen de datos, respaldos automáticos cifrados y revisión legal.

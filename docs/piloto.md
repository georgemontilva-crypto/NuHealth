# Prueba piloto en una clínica

El objetivo es descubrir, antes de vender, lo que las pruebas automáticas no ven: si el personal
entiende el sistema, si los flujos calzan con su día real y si la instalación aguanta.

## Antes de empezar

- [ ] Una clínica de confianza, pequeña, con alguien que avise de los problemas sin pena.
- [ ] Computadora del servidor con Windows 10 u 11, **BitLocker activado** y un disco externo para respaldos.
- [ ] NuHealth instalado con el instalador. En Ajustes: "Datos en este equipo" dice **Cifrado** y "Conexión segura" dice **Cifrada**.
- [ ] Certificado de la clínica instalado en cada computadora y teléfono que se va a usar.
- [ ] Respaldos activados, clave de recuperación impresa y guardada fuera del equipo.
- [ ] Un usuario por persona, con su rol. Nadie comparte usuario.
- [ ] Monedas, tasa, servicios con precio, catálogo de exámenes, productos de farmacia y camas cargados.
- [ ] Acuerdo firmado con la clínica: es una prueba, qué datos se usan y quién responde por qué.

## Semana 1: datos de prueba

Con pacientes inventados, cada persona hace su trabajo de un día normal:

| Rol | Qué debe lograr sin ayuda |
| --- | --- |
| Recepción | Registrar un paciente, darle cita, marcar su llegada, crear un cobro. |
| Médico | Abrir la consulta desde la agenda, llenarla, buscar el diagnóstico, recetar, firmar e imprimir el récipe. Pedir un examen. Hospitalizar, evolucionar y dar el egreso. |
| Enfermería | Ver el censo y escribir una nota con signos vitales. |
| Laboratorio | Cargar y validar resultados, entregar el informe. |
| Farmacia | Dar entrada a un lote, despachar un récipe y dejar el cobro en Caja. |
| Caja | Abrir turno, cobrar mezclando monedas, dar vuelto, cerrar con arqueo. |
| Administración | Crear un usuario, revisar la auditoría, hacer un respaldo. |

Anota por cada tarea: ¿la logró?, ¿cuánto tardó?, ¿dónde se detuvo o preguntó?

## Semana 2: pruebas de aguante

- [ ] Apagar el servidor de golpe en pleno uso y volver a encenderlo: arranca solo y no se pierde nada.
- [ ] Desconectar el router: en el servidor se sigue trabajando; los demás equipos vuelven al reconectar.
- [ ] Restaurar el respaldo de ayer en otra computadora y comprobar que abre con todo.
- [ ] Desconectar el disco de respaldos un día: el sistema avisa.
- [ ] Varias personas trabajando a la vez sobre el mismo paciente.
- [ ] Usarlo un día entero desde el teléfono.
- [ ] Instalar una versión nueva encima: los datos siguen ahí.

## Semanas 3 y 4: pacientes reales, en paralelo

Durante dos semanas se registra en NuHealth **y** en el sistema anterior (o en papel). Al final de
cada día se compara: citas, consultas, cobros y cierre de caja deben coincidir. Si un día no coincide,
se busca la causa antes de seguir.

## Qué medir

- Minutos para registrar un paciente, para completar una consulta y para cobrar.
- Errores o pantallas confusas por día, y quién los encontró.
- Diferencias en el cierre de caja.
- Veces que alguien tuvo que pedir ayuda.
- Lo que el personal pidió y el sistema no hace.

## Cuándo se da por bueno

- Dos semanas seguidas sin pérdida de datos ni diferencias de caja sin explicar.
- Cada rol hace sus tareas sin ayuda.
- Un respaldo restaurado con éxito por alguien de la clínica, no por el proveedor.
- La lista de pendientes no tiene nada que afecte la seguridad del paciente o el dinero.

## Cuándo se detiene

Se vuelve al sistema anterior de inmediato si se pierde un dato, si aparece información de un
paciente en la ficha de otro, si la caja no cuadra por causa del sistema, o si el servidor no
levanta después de un reinicio.

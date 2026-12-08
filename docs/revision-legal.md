# Revisión legal y sanitaria: qué confirmar antes de usar NuHealth con pacientes

Esta lista no es asesoría legal. Es el temario para llevarle a un abogado o asesor sanitario del
país donde se va a usar el sistema. Cada punto dice qué hace hoy NuHealth, para que la respuesta
sea concreta ("alcanza" o "falta esto").

## 1. Historia clínica electrónica

| Pregunta para el asesor | Qué hace NuHealth hoy |
| --- | --- |
| ¿Se permite llevar la historia clínica solo en formato electrónico, o hay que conservar papel? | Toda la historia es electrónica. Récipe, indicaciones, informes de laboratorio y recibos salen en PDF o impresos. |
| ¿Qué datos mínimos debe tener la historia y cada consulta? | Identificación, antecedentes, alergias, motivo, enfermedad actual, examen, signos vitales, diagnósticos (con CIE-10), plan, récipe e indicaciones. |
| ¿Cuánto tiempo hay que conservarla y qué pasa al cerrar la clínica? | Nada se borra: no existe la función de eliminar pacientes ni consultas. No hay todavía un procedimiento de entrega o destrucción al cierre. |
| ¿Quién puede corregir una historia y cómo debe quedar la corrección? | Una consulta firmada no se modifica; se agrega una nota adicional con autor y fecha. La base de datos rechaza cualquier cambio. |
| ¿El paciente tiene derecho a una copia? ¿En qué plazo y formato? | Se puede imprimir cada consulta. No hay una exportación de la historia completa en un solo documento. |

## 2. Firma del profesional

| Pregunta | Qué hace NuHealth hoy |
| --- | --- |
| ¿La "firma" con usuario y contraseña tiene validez, o se exige firma electrónica certificada? | Firmar una consulta es una acción del usuario con sesión iniciada. No hay certificado de firma electrónica. |
| ¿El récipe impreso necesita firma manuscrita y sello? | El récipe sale con el nombre y la matrícula del profesional, y espacio para firmar a mano. |
| ¿Hay reglas especiales para recetar psicotrópicos o medicamentos controlados? | No hay ningún control especial: se recetan y despachan como cualquier otro. |

## 3. Protección de datos de salud

| Pregunta | Qué hace NuHealth hoy |
| --- | --- |
| ¿Hace falta el consentimiento escrito del paciente para tratar sus datos? ¿Con qué texto? | No se registra el consentimiento. No se pueden adjuntar documentos firmados. |
| ¿Qué medidas de seguridad se exigen? | Contraseñas con Argon2id, bloqueo por intentos, cierre por inactividad, permisos por rol, conexión cifrada en la red, respaldos cifrados, claves protegidas por Windows y aviso si el disco no está cifrado. |
| ¿Hay que llevar registro de quién ve cada historia? | Sí se lleva: cada apertura de ficha, consulta, resultado u hospitalización queda en una auditoría que no se puede alterar. |
| ¿Hay obligación de avisar a alguien si se pierde o se filtra información? | No hay un procedimiento escrito. Conviene redactarlo. |
| ¿Hay que registrar el sistema o la base de datos ante alguna autoridad? | No se ha hecho ningún registro. |
| ¿Puede el proveedor (quien da soporte) ver datos de pacientes? ¿Bajo qué contrato? | El proveedor no tiene acceso: los datos viven en la clínica. Si da soporte remoto, los vería; hace falta un acuerdo de confidencialidad. |

## 4. Menores, representantes y casos especiales

- ¿Qué datos del representante hay que guardar y quién puede ver la historia de un menor? (Hoy: nombre y documento del representante.)
- ¿Hay datos con protección reforzada (salud mental, VIH, salud sexual, violencia)? (Hoy: todos los roles con acceso a la historia ven todo.)
- En caso de fallecimiento, ¿quién puede pedir la historia?

## 5. Facturación

- ¿Cómo debe emitirse la factura (máquina fiscal, imprenta autorizada, facturación digital)? (Hoy: NuHealth emite un recibo interno, no una factura fiscal.)
- ¿Los servicios médicos y los medicamentos llevan impuesto? ¿Cuál?
- ¿Qué reglas hay para cobrar en moneda extranjera y para mostrar la tasa de cambio? (Hoy: se guarda la tasa usada en cada pago.)
- ¿Qué libros o reportes de ventas se deben conservar?

## 6. Laboratorio y farmacia

- ¿Quién puede validar un resultado y qué debe llevar el informe? (Hoy: valida un usuario con permiso; el informe lleva su nombre.)
- ¿La farmacia interna necesita permiso sanitario y un regente? ¿Hay que llevar libro de psicotrópicos?
- ¿Qué se exige sobre lotes y vencimientos? (Hoy: se registran por lote y no se despacha lo vencido.)

## 7. El software como producto

- ¿El sistema necesita registro sanitario o alguna certificación como software de salud?
- Licencia de uso de la CIE-10 (OMS/OPS) para distribución comercial.
- Contrato con cada clínica: responsabilidades, soporte, respaldos (son responsabilidad de la clínica), límites de responsabilidad.
- Términos de la licencia del programa y política de privacidad.

## 8. App del paciente

Con la app, parte de los datos de salud (nombre, documento, citas y resultados de laboratorio de
quienes la usan) pasa a estar también en un servidor en internet.

- ¿Qué consentimiento debe dar el paciente para recibir sus resultados por la app, y cómo se guarda?
- ¿Se pueden alojar esos datos fuera del país? ¿Qué debe decir el contrato con el proveedor del servidor?
- ¿Un resultado puede mostrarse al paciente antes de que el médico lo revise con él? (Hoy: se publica al validarlo el laboratorio.)
- ¿Vale como consentimiento informado una firma hecha con el dedo en la app (firma electrónica simple: cuenta del paciente, fecha, huella del texto)? ¿Para qué procedimientos se exige papel o firma certificada?
- Menores y representados: ¿quién puede tener la cuenta?
- Telemedicina: ¿qué se exige para atender una cita virtual (registro, consentimiento, receta)?
- Planes de salud de la clínica (mensualidad a cambio de servicios incluidos o con descuento): en muchos países es medicina prepagada o actividad aseguradora, con registro, reservas y contrato regulados. Confirmar bajo qué figura puede ofrecerlos la clínica, qué debe decir el contrato (plazos de espera, exclusiones, preexistencias, mora) y si puede llamarse “póliza”. En el sistema se llaman “planes de salud” y están apagados hasta que la clínica los active.

## Qué hacer con las respuestas

Cada "falta esto" se convierte en una tarea de desarrollo o en un procedimiento escrito de la clínica.
Las más probables: consentimiento informado con archivo adjunto, exportación de la historia completa,
control de medicamentos especiales y factura fiscal.

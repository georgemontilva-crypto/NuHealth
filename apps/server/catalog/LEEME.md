# Catálogo CIE-10

`cie10.tsv` tiene una línea por código: código sin punto, tabulador y descripción en español.
El servidor lo lee al arrancar y lo usa para el buscador de diagnósticos de la consulta.

- Origen: listado público <https://github.com/verasativa/CIE-10> (armado a partir de icdcode.info
  y de la actualización de la CIE-10 publicada por el DEIS de Chile), más los códigos U07.1 y U07.2 (COVID-19).
- La CIE-10 es una clasificación de la Organización Mundial de la Salud. Antes de distribuir
  NuHealth comercialmente conviene confirmar las condiciones de uso de la OMS/OPS para el país.
- Para usar otra edición (por ejemplo la oficial de un ministerio), reemplaza este archivo
  respetando el formato, o define la variable `NUHEALTH_CIE10_FILE` con la ruta del archivo.

/** Página que explica cómo instalar el certificado de la clínica en cada equipo. No depende de la interfaz. */
export function certificatePage(fingerprint: string): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NuHealth · Conexión segura</title>
<style>
  :root { color-scheme: light dark; --canvas:#f2f2f4; --surface:#fff; --ink:#0b0b0c; --ink2:#515156; --line:#e4e4e8; --field:#f2f2f4; }
  @media (prefers-color-scheme: dark) { :root { --canvas:#000; --surface:#161617; --ink:#f5f5f7; --ink2:#b9b9bf; --line:#2c2c30; --field:#242427; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--canvas); color:var(--ink); font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Arial,sans-serif; -webkit-font-smoothing:antialiased; }
  main { max-width:720px; margin:0 auto; padding:32px 16px 56px; }
  h1 { font-size:34px; line-height:1.1; letter-spacing:-0.035em; margin:0 0 10px; }
  h2 { font-size:17px; letter-spacing:-0.02em; margin:0 0 10px; }
  p { margin:0 0 12px; color:var(--ink2); }
  section { background:var(--surface); border-radius:28px; padding:22px; margin-top:16px; }
  ol { margin:0; padding-left:20px; }
  li { margin-bottom:6px; }
  a.boton { display:inline-flex; align-items:center; justify-content:center; height:52px; padding:0 28px; border-radius:999px; background:var(--ink); color:var(--surface); font-weight:500; text-decoration:none; }
  code { display:block; background:var(--field); border-radius:16px; padding:12px 14px; font:13px/1.5 ui-monospace,Menlo,Consolas,monospace; word-break:break-all; color:var(--ink); }
  strong { color:var(--ink); font-weight:600; }
</style>
</head>
<body>
<main>
  <h1>Conexión segura</h1>
  <p>NuHealth cifra todo lo que viaja por la red de la clínica. Para que este equipo reconozca al servidor hay que instalar <strong>una sola vez</strong> el certificado de la clínica. Después, entra siempre por la dirección que empieza por <strong>https://</strong>.</p>
  <section>
    <h2>1. Descarga el certificado</h2>
    <p><a class="boton" href="/certificado/nuhealth-clinica.crt">Descargar certificado</a></p>
    <p>Huella del certificado (debe coincidir con la que muestra Ajustes en el servidor):</p>
    <code>${fingerprint}</code>
  </section>
  <section>
    <h2>2. Instálalo en este equipo</h2>
    <p><strong>Windows</strong></p>
    <ol>
      <li>Abre el archivo descargado y pulsa <strong>Instalar certificado</strong>.</li>
      <li>Elige <strong>Equipo local</strong> (o Usuario actual) y pulsa Siguiente.</li>
      <li>Marca <strong>Colocar todos los certificados en el siguiente almacén</strong>, pulsa Examinar y elige <strong>Entidades de certificación raíz de confianza</strong>.</li>
      <li>Termina el asistente y reinicia el navegador.</li>
    </ol>
    <p style="margin-top:14px"><strong>iPhone y iPad</strong></p>
    <ol>
      <li>Descárgalo con Safari y acepta el aviso del perfil.</li>
      <li>Ajustes → General → VPN y gestión de dispositivos → instala el perfil de NuHealth.</li>
      <li>Ajustes → General → Información → Ajustes de confianza de certificados → activa NuHealth.</li>
    </ol>
    <p style="margin-top:14px"><strong>Android</strong></p>
    <ol>
      <li>Ajustes → Seguridad → Cifrado y credenciales → Instalar un certificado → <strong>Certificado de CA</strong>.</li>
      <li>Elige el archivo descargado y confirma.</li>
    </ol>
    <p style="margin-top:14px"><strong>Mac</strong></p>
    <ol>
      <li>Abre el archivo: se agrega a Acceso a Llaveros.</li>
      <li>Ábrelo allí, despliega <strong>Confiar</strong> y elige <strong>Confiar siempre</strong>.</li>
    </ol>
  </section>
  <section>
    <h2>3. Entra por la dirección segura</h2>
    <p>Usa la dirección <strong>https://</strong> que muestra el servidor al arrancar o la pantalla de Ajustes. Si el navegador todavía muestra una advertencia, el certificado no quedó instalado en este equipo.</p>
  </section>
</main>
</body>
</html>`;
}

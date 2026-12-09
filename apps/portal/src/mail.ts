/**
 * Correos del servicio: el código con el que un paciente crea su cuenta o recupera su contraseña.
 * Se envían con Resend (https://resend.com) por HTTPS; sin RESEND_API_KEY y PORTAL_EMAIL_FROM la
 * opción de correo simplemente no se ofrece en la app.
 */
export interface Mail {
  to: string;
  subject: string;
  text: string;
}
export type Mailer = (mail: Mail) => Promise<void>;

export function resendMailer(apiKey: string, from: string): Mailer {
  return async ({ to, subject, text }) => {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`El servicio de correo respondió ${response.status}: ${(await response.text()).slice(0, 200)}`);
  };
}

export function mailerFromEnv(env: NodeJS.ProcessEnv): Mailer | null {
  const key = (env.RESEND_API_KEY ?? "").trim();
  const from = (env.PORTAL_EMAIL_FROM ?? "").trim();
  return key && from ? resendMailer(key, from) : null;
}

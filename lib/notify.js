// Sends an alert through ntfy (simple HTTP push to the phone) and/or SMTP.
// Both are optional; with neither configured the alert is only logged.
import nodemailer from 'nodemailer';

export function buildNotifier(env, { fetchImpl = fetch, log = console } = {}) {
  const targets = [];

  if (env.NTFY_URL) {
    // ntfy's JSON form takes UTF-8 titles (the header form does not), so we
    // post to the server root with the topic taken from the configured URL.
    const u = new URL(env.NTFY_URL);
    const topic = u.pathname.replace(/^\/+/, '');
    targets.push({
      name: 'ntfy',
      send: async ({ title, body, url }) => {
        const headers = { 'content-type': 'application/json' };
        if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;
        const res = await fetchImpl(u.origin, { method: 'POST', headers, body: JSON.stringify({ topic, title, message: body, click: url, tags: ['shopping_bags'], priority: 4 }) });
        if (!res.ok) throw new Error(`ntfy answered HTTP ${res.status}`);
      },
    });
  }

  if (env.SMTP_HOST && env.ALERT_EMAIL_TO) {
    const transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || 587),
      secure: Number(env.SMTP_PORT) === 465,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    });
    targets.push({
      name: 'email',
      send: async ({ title, body, url }) => {
        await transport.sendMail({
          from: env.ALERT_EMAIL_FROM || env.SMTP_USER,
          to: env.ALERT_EMAIL_TO,
          subject: title,
          text: `${body}\n\n${url}`,
        });
      },
    });
  }

  return {
    targets: targets.map((t) => t.name),
    /** Returns the names of targets that succeeded; throws only if every target failed. */
    async send(msg) {
      if (!targets.length) {
        log.warn(`[alert] no notifier configured. ${msg.title}: ${msg.body} ${msg.url}`);
        return [];
      }
      const ok = [];
      const errors = [];
      for (const t of targets) {
        try {
          await t.send(msg);
          ok.push(t.name);
        } catch (e) {
          errors.push(`${t.name}: ${e.message}`);
        }
      }
      if (!ok.length) throw new Error(errors.join('; '));
      if (errors.length) log.warn(`[alert] partial failure: ${errors.join('; ')}`);
      return ok;
    },
  };
}

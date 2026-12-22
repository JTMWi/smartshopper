// Web Push for the Home Screen web app (works on iPhone since iOS 16.4).
// VAPID keys come from the environment or are made once and kept in the
// database. Rules that keep iOS from revoking the subscription: every push
// must end in a visible notification (the service worker always shows one),
// and a permission request must come from a tap (done in the page).
import * as webpush from 'web-push';

export function buildPush(db, env, { sender } = {}) {
  let publicKey = env.VAPID_PUBLIC_KEY || db.getSetting('vapid_public');
  let privateKey = env.VAPID_PRIVATE_KEY || db.getSetting('vapid_private');
  if (!publicKey || !privateKey) {
    ({ publicKey, privateKey } = webpush.generateVAPIDKeys());
    db.setSetting('vapid_public', publicKey);
    db.setSetting('vapid_private', privateKey);
  }
  const vapidDetails = { subject: env.VAPID_SUBJECT || 'https://github.com/JTMWi/smartshopper', publicKey, privateKey };
  const send = sender ?? ((sub, payload, options) => webpush.sendNotification(sub, payload, options));

  return {
    enabled: env.WEB_PUSH !== 'false',
    publicKey,
    /** Sends to every subscription of the user. Returns how many were delivered; 0 when there are none. */
    async sendTo(userId, { title, body, url }) {
      const subs = db.listPush(userId);
      let ok = 0;
      const errors = [];
      for (const sub of subs) {
        try {
          await send(sub, JSON.stringify({ title, body, url }), { vapidDetails, urgency: 'high', TTL: 24 * 3600 });
          ok++;
        } catch (e) {
          if (e.statusCode === 404 || e.statusCode === 410) db.removePush(sub.endpoint); // the phone dropped it
          else errors.push(e.message);
        }
      }
      if (subs.length && !ok && errors.length) throw new Error(errors.join('; '));
      return ok;
    },
  };
}

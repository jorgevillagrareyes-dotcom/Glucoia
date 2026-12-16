import webpush from 'web-push';
import { getJSON, setJSON } from './store.js';

/** Claves VAPID: de las variables de entorno o, si no existen, se generan una vez y se guardan. */
export async function vapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  }
  let keys = await getJSON('vapid');
  if (!keys) {
    keys = webpush.generateVAPIDKeys();
    await setJSON('vapid', keys);
  }
  return keys;
}

/** Manda una notificación a todas las suscripciones; borra las que ya no existen. */
export async function sendToAll(payload, { urgency = 'normal', ttl = 600 } = {}) {
  const subs = await getJSON('subs', []);
  if (!subs.length) return { sent: 0 };
  const keys = await vapidKeys();
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:glucoia@example.com', keys.publicKey, keys.privateKey);
  let sent = 0;
  const alive = [];
  for (const sub of subs) {
    try {
      await webpush.sendNotification(sub, JSON.stringify(payload), { TTL: ttl, urgency });
      sent++;
      alive.push(sub);
    } catch (e) {
      if (e.statusCode !== 404 && e.statusCode !== 410) alive.push(sub);
    }
  }
  if (alive.length !== subs.length) await setJSON('subs', alive);
  return { sent };
}

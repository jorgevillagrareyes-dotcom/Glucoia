import { checkPin } from '../lib/auth.js';
import { storeAvailable, getJSON, setJSON } from '../lib/store.js';
import { vapidKeys, sendToAll } from '../lib/push.js';

export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  if (!storeAvailable()) return res.status(501).json({ error: 'Falta conectar Upstash Redis en Vercel.' });
  try {
    if (req.method === 'GET') {
      const keys = await vapidKeys();
      const subs = await getJSON('subs', []);
      const [lastCron, night] = await Promise.all([getJSON('cron-last', null), getJSON('night-last', null)]);
      return res.status(200).json({
        publicKey: keys.publicKey, subscriptions: subs.length, cron: Boolean(process.env.CRON_SECRET), lastCron,
        night: night ? { date: night.date, label: night.label, level: night.level, computedAt: night.computedAt } : null,
      });
    }
    const { action, subscription, endpoint } = req.body || {};
    if (action === 'subscribe') {
      if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) return res.status(400).json({ error: 'Suscripción inválida.' });
      const subs = (await getJSON('subs', [])).filter((s) => s.endpoint !== subscription.endpoint);
      subs.push({ endpoint: subscription.endpoint, keys: subscription.keys });
      await setJSON('subs', subs.slice(-5));
      return res.status(200).json({ ok: true });
    }
    if (action === 'unsubscribe') {
      const subs = (await getJSON('subs', [])).filter((s) => s.endpoint !== endpoint);
      await setJSON('subs', subs);
      return res.status(200).json({ ok: true });
    }
    if (action === 'test') {
      const r = await sendToAll({ title: 'GlucoIA', body: 'Las notificaciones funcionan ✓', tag: 'test' });
      return res.status(200).json(r);
    }
    res.status(400).json({ error: 'Acción desconocida.' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

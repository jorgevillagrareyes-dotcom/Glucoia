import { checkPin } from '../lib/auth.js';
import { fetchGlucose, mockGlucose } from '../lib/librelinkup.js';

export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');
  try {
    if (process.env.MOCK === '1') return res.status(200).json(mockGlucose());
    const email = process.env.LIBRE_EMAIL;
    const password = process.env.LIBRE_PASSWORD;
    if (!email || !password) {
      return res.status(500).json({ error: 'Faltan LIBRE_EMAIL y LIBRE_PASSWORD en Vercel.' });
    }
    const data = await fetchGlucose({ email, password, region: process.env.LIBRE_REGION || '' });
    res.status(200).json(data);
  } catch (e) {
    res.status(502).json({ error: e.message || 'Error al leer LibreLinkUp.' });
  }
}

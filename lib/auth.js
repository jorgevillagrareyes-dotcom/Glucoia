import { timingSafeEqual } from 'node:crypto';

/**
 * Protege las funciones con el PIN de la app (variable APP_PIN).
 * Sin esto, cualquiera con la URL podría leer tu glucosa o gastar tu API key.
 */
export function checkPin(req, res) {
  const expected = process.env.APP_PIN || '';
  if (!expected) {
    res.status(500).json({ error: 'Falta configurar APP_PIN en Vercel.' });
    return false;
  }
  const given = String(req.headers['x-app-pin'] || '');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    res.status(401).json({ error: 'PIN incorrecto.' });
    return false;
  }
  return true;
}

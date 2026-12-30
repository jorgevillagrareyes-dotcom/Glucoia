import { checkPin } from '../lib/auth.js';
import { estimateMeal, mockEstimate } from '../lib/nutrition.js';

export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Usa POST.' });
  if (!checkPin(req, res)) return;
  res.setHeader('cache-control', 'no-store');

  const { image, mediaType, description, answers, previous, portions } = req.body || {};
  if (!image && !description) {
    return res.status(400).json({ error: 'Envía una foto o una descripción.' });
  }
  if (image && !/^[A-Za-z0-9+/=]+$/.test(image)) {
    return res.status(400).json({ error: 'Imagen inválida (se espera base64 sin prefijo).' });
  }
  if (mediaType && !['image/jpeg', 'image/png', 'image/webp'].includes(mediaType)) {
    return res.status(400).json({ error: 'Formato de imagen no soportado.' });
  }

  try {
    if (process.env.MOCK === '1') return res.status(200).json(mockEstimate());
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return res.status(500).json({ error: 'Falta ANTHROPIC_API_KEY en Vercel.' });
    const result = await estimateMeal({
      apiKey,
      model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
      image,
      mediaType,
      description: typeof description === 'string' ? description.slice(0, 1000) : '',
      context: { answers, previous, portions },
    });
    res.status(200).json(result);
  } catch (e) {
    res.status(502).json({ error: e.message || 'Error al analizar la comida.' });
  }
}

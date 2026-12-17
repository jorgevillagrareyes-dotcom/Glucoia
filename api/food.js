import { checkPin } from '../lib/auth.js';
import { parseOFF, estimateProductGI } from '../lib/nutrition.js';
import { storeAvailable, getJSON, setJSON } from '../lib/store.js';

/**
 * Busca un producto por código de barras en Open Food Facts (base de datos abierta)
 * y le agrega el índice glucémico estimado por Claude.
 *   GET /api/food?code=7801234567890
 */
export default async function handler(req, res) {
  if (!checkPin(req, res)) return;
  const code = String(new URL(req.url, 'http://x').searchParams.get('code') || '').replace(/\D/g, '');
  if (code.length < 8 || code.length > 14) return res.status(400).json({ error: 'Código inválido.' });
  try {
    if (storeAvailable()) {
      const cached = await getJSON(`food:${code}`).catch(() => null);
      if (cached) return res.status(200).json(cached);
    }
    let product;
    if (process.env.MOCK === '1') {
      product = parseOFF(code, { product_name: 'Galletas de prueba', brands: 'Marca', serving_quantity: 30, serving_size: '30 g (5 galletas)', nutriments: { carbohydrates_100g: 68, fiber_100g: 3, sugars_100g: 22, proteins_100g: 7, fat_100g: 18, 'energy-kcal_100g': 462 } });
    } else {
      const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,product_name_es,brands,nutriments,serving_size,serving_quantity`, {
        headers: { 'user-agent': 'GlucoIA/0.1 (app personal)' },
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || body.status === 0 || !body.product) {
        return res.status(404).json({ error: 'Este producto no está en Open Food Facts. Saca una foto a su etiqueta nutricional.' });
      }
      product = parseOFF(code, body.product);
    }
    if (!product.complete) {
      return res.status(422).json({ error: 'Open Food Facts no tiene la tabla nutricional completa de este producto. Saca una foto a su etiqueta.', product });
    }
    product.ig = null; product.absorcion = null;
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (process.env.MOCK === '1') { product.ig = 62; product.absorcion = 'media'; }
    else if (apiKey && product.per100.carbs >= 1) {
      const gi = await estimateProductGI({ apiKey, model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', name: product.name, per100: product.per100 }).catch(() => null);
      if (gi) { product.ig = gi.ig; product.absorcion = gi.absorcion; }
    } else if (product.per100.carbs < 1) product.ig = 0;
    if (storeAvailable()) await setJSON(`food:${code}`, product, 30 * 86400).catch(() => {});
    res.status(200).json(product);
  } catch (e) {
    res.status(502).json({ error: e.message || 'No se pudo buscar el producto.' });
  }
}

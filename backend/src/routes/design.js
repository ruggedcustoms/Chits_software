// Designing page: an AI picture for a festival poster, made by Cloudflare Workers AI (FLUX.2 klein 9B; FLUX.1 schnell if that fails).
// Only the picture comes from the AI; the office app writes the greeting, logo and contacts on top of it,
// because image models garble words (Kannada most of all). Each company may make DAY_LIMIT pictures a day.

import { bad, forbidden, json, newId, nowIso, readBody, todayIst } from '../lib/http.js';

const DAY_LIMIT = 40;
const MODEL = '@cf/black-forest-labs/flux-2-klein-9b', FALLBACK = '@cf/black-forest-labs/flux-1-schnell';
const SIZES = { sq: [1024, 1024], pt: [1024, 1280], st: [768, 1344] };
const NO_TEXT = 'No text, no letters, no words, no numbers, no watermark, no logo. Leave calm open space in the middle for a greeting.';

async function picture({ env, ctx, request }) {
  if (!(ctx.perms.all || ctx.perms.members)) throw forbidden();
  if (!env.AI) throw bad('AI pictures are not switched on for this server yet.');
  const b = await readBody(request);
  const festival = String(b.festival || '').replace(/[^\w\s,.'&()-]/g, ' ').trim().slice(0, 80);
  const idea = String(b.idea || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 400);
  const scene = String(b.scene || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 700);
  if (!festival && !idea) throw bad('Choose a festival or describe the picture.');
  const shape = b.size === 'st' ? 'tall vertical' : b.size === 'pt' ? 'portrait' : 'square';
  const prompt = `Premium festive greeting poster illustration${festival ? ' for ' + festival : ''}, ${shape} format. ${idea || scene || 'Traditional decorations and symbols of ' + festival + '.'} `
    + 'The decorations frame the left side, the right side and the top corners; the centre is a bright, soft, glowing, nearly empty area of light; the bottom quarter is simple and calm. '
    + 'Photorealistic digital art, rich colours, warm bokeh lights, highly detailed, professional advertising quality. ' + NO_TEXT;

  const db = env.DB, day = todayIst();
  const used = await db.prepare("SELECT count(*) AS n FROM ai_log WHERE company_id = ? AND day = ? AND status = 'made'").bind(ctx.companyId, day).first();
  if ((used?.n || 0) >= DAY_LIMIT) throw bad(`Today's ${DAY_LIMIT} AI pictures are used up. Please try again tomorrow.`);
  const row = (status, error) => db.prepare('INSERT INTO ai_log (id, company_id, day, kind, prompt, status, error, made_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(newId(), ctx.companyId, day, 'poster', prompt.slice(0, 600), status, error || null, ctx.user?.username || ctx.user?.name || null, nowIso()).run();
  try {
    const [w, h] = SIZES[b.size] || SIZES.sq;
    let r = null;
    try {
      const form = new FormData();
      form.append('prompt', prompt); form.append('width', String(w)); form.append('height', String(h));
      const fr = new Response(form);
      r = await env.AI.run(MODEL, { multipart: { body: fr.body, contentType: fr.headers.get('content-type') } });
    } catch (e) { r = null; }
    if (!r || !r.image) r = await env.AI.run(FALLBACK, { prompt, steps: 8, seed: Math.floor(Math.random() * 1e9) });
    if (!r || !r.image) throw new Error('The AI sent back no picture.');
    await row('made');
    return json({ image: r.image, left: DAY_LIMIT - (used?.n || 0) - 1 });
  } catch (e) {
    await row('failed', String(e.message || e).slice(0, 300));
    throw bad('The AI could not make the picture: ' + String(e.message || e).slice(0, 200));
  }
}

export const designRoutes = [
  ['POST', '/api/design/ai', picture],
];

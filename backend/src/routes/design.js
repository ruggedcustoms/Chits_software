// Designing page: an AI picture for a festival poster, made by Cloudflare Workers AI (FLUX.1 schnell).
// Only the picture comes from the AI; the office app writes the greeting, logo and contacts on top of it,
// because image models garble words (Kannada most of all). Each company may make DAY_LIMIT pictures a day.

import { bad, forbidden, json, newId, nowIso, readBody, todayIst } from '../lib/http.js';

const DAY_LIMIT = 40;
const MODEL = '@cf/black-forest-labs/flux-1-schnell';
const NO_TEXT = 'No text, no letters, no words, no numbers, no watermark, no logo. Leave calm open space in the middle for a greeting.';

async function picture({ env, ctx, request }) {
  if (!(ctx.perms.all || ctx.perms.members)) throw forbidden();
  if (!env.AI) throw bad('AI pictures are not switched on for this server yet.');
  const b = await readBody(request);
  const festival = String(b.festival || '').replace(/[^\w\s,.'&()-]/g, ' ').trim().slice(0, 80);
  const idea = String(b.idea || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 400);
  if (!festival && !idea) throw bad('Choose a festival or describe the picture.');
  const shape = b.size === 'st' ? 'tall vertical' : b.size === 'pt' ? 'portrait' : 'square';
  const prompt = (idea
    ? `${idea}. Festive greeting card background${festival ? ' for ' + festival : ''}, Indian style, beautiful, high quality, ${shape} composition.`
    : `Beautiful festive greeting card background for ${festival}, traditional Indian decorations and symbols of ${festival}, rich colours, soft glowing light, elegant, high quality, ${shape} composition.`) + ' ' + NO_TEXT;

  const db = env.DB, day = todayIst();
  const used = await db.prepare("SELECT count(*) AS n FROM ai_log WHERE company_id = ? AND day = ? AND status = 'made'").bind(ctx.companyId, day).first();
  if ((used?.n || 0) >= DAY_LIMIT) throw bad(`Today's ${DAY_LIMIT} AI pictures are used up. Please try again tomorrow.`);
  const row = (status, error) => db.prepare('INSERT INTO ai_log (id, company_id, day, kind, prompt, status, error, made_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(newId(), ctx.companyId, day, 'poster', prompt.slice(0, 600), status, error || null, ctx.user?.username || ctx.user?.name || null, nowIso()).run();
  try {
    const r = await env.AI.run(MODEL, { prompt, steps: 8, seed: Math.floor(Math.random() * 1e9) });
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

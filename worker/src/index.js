// Palm ID free tries.
//
// Holds the Anthropic key so visitors don't need one. It is not an open relay:
// the browser sends only photos or a follow-up question, and this file decides
// the prompt, the model and the reply length. Two daily caps bound the cost.

import { SYSTEM_PROMPT, OUTPUT_CONFIG } from '../../prompt.js';

const API_URL = 'https://api.anthropic.com/v1/messages';
const MAX_BODY_BYTES = 4_000_000;
const MAX_IMAGE_CHARS = 1_400_000;          // about 1 MB per photo
const IMAGE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

class BadRequest extends Error {}

export function identifyPayload(body, model) {
  const images = body?.images;
  if (!Array.isArray(images) || images.length < 1 || images.length > 3) {
    throw new BadRequest('Send 1 to 3 photos.');
  }
  const content = images.map(url => {
    const match = typeof url === 'string' && url.length <= MAX_IMAGE_CHARS && url.match(IMAGE);
    if (!match) throw new BadRequest('That photo could not be read.');
    return { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } };
  });
  content.push({
    type: 'text',
    text: images.length === 1
      ? 'Please identify the palm tree in this photo.'
      : 'These photos show the same palm from different angles. Use them together to identify it.',
  });
  // Room to reason before answering; the answer itself is about 400 tokens.
  return { model, max_tokens: 3000, system: SYSTEM_PROMPT, output_config: OUTPUT_CONFIG, messages: [{ role: 'user', content }] };
}

export function askPayload(body, model) {
  const clip = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
  const messages = (Array.isArray(body?.messages) ? body.messages : [])
    .slice(-7)
    .map(m => ({ role: m?.role === 'assistant' ? 'assistant' : 'user', content: clip(m?.content, 2000) }))
    .filter(m => m.content);
  while (messages[0]?.role === 'assistant') messages.shift();
  if (messages.at(-1)?.role !== 'user') throw new BadRequest('Ask a question about the palm.');
  const palm = body?.palm || {};
  return {
    model,
    max_tokens: 1500,
    system:
      'You are a South Florida palm expert. Answer questions about palms and their care, concisely. ' +
      'If a question is about anything else, say you can only help with palms. The palm just identified: ' +
      `${clip(palm.commonName, 80)} (${clip(palm.scientificName, 80)}). ${clip(palm.description, 500)}`,
    messages,
  };
}

// One visitor = one IPv4 address, or one IPv6 /64 (a household gets a whole /64).
export function visitorId(ip) {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined
    ? left
    : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':');
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin');
    const allowed = origin === env.ALLOWED_ORIGIN;
    const headers = {
      'access-control-allow-origin': env.ALLOWED_ORIGIN,
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'POST',
      vary: 'origin',
    };
    const reply = (status, data) => Response.json(data, { status, headers });

    if (!allowed) return reply(403, { error: 'Not allowed from this site.' });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const build = { '/identify': identifyPayload, '/ask': askPayload }[new URL(request.url).pathname];
    if (request.method !== 'POST' || !build) return reply(404, { error: 'Not found.' });

    let payload;
    try {
      if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
        throw new BadRequest('Those photos are too large.');
      }
      const text = await request.text();
      if (text.length > MAX_BODY_BYTES) throw new BadRequest('Those photos are too large.');
      payload = build(JSON.parse(text), env.MODEL);
    } catch (e) {
      return reply(400, { error: e instanceof BadRequest ? e.message : 'That request could not be read.' });
    }

    const visitor = visitorId(request.headers.get('cf-connecting-ip') || 'unknown');
    const counter = env.COUNTER.get(env.COUNTER.idFromName('all'));
    const verdict = await counter.take(visitor, Number(env.PER_VISITOR_DAILY), Number(env.TOTAL_DAILY));
    if (verdict !== 'ok') {
      return reply(429, {
        error: verdict === 'visitor'
          ? "You've used today's free tries. Come back tomorrow, or paste your own Anthropic API key to keep going."
          : "Palm ID's free tries are used up for today. Come back tomorrow, or paste your own Anthropic API key.",
      });
    }

    const send = body => fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });
    let upstream;
    try {
      upstream = await send(payload);
      if (upstream.status === 400 && payload.output_config) {
        // The model may not accept the answer format; the prompt also asks for JSON
        console.error('Retrying without output_config', (await upstream.text()).slice(0, 300));
        const { output_config, ...plain } = payload;
        upstream = await send(plain);
      }
    } catch {
      upstream = null;
    }
    if (!upstream?.ok) {
      // Log the reason for the owner; never show visitors account details.
      console.error('Anthropic error', upstream?.status, upstream && (await upstream.text()).slice(0, 300));
      await counter.giveBack(visitor);
      return reply(502, { error: 'Palm ID is having trouble right now. Please try again later.' });
    }
    const { content } = await upstream.json();
    return reply(200, { content });
  },
};

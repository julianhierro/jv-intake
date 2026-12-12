// jv-intake — server-side proxy for the Jacked Vegans client questionnaire (intake.jackedvegans.com).
// POST /submit  { answers: { <tag>: value }, _hp, page }
//   1. upserts the contact in HighLevel (location UPPOPTGzWHNSjvwnwlA4), writing every answer to the
//      SAME standard field / custom field id the old GHL survey (RnCvAP2G5GpCx36QSneQ) wrote to
//   2. tags the contact "client questionnaire submitted"
//   3. saves the full Q&A as a note on the contact
//   4. emails the Q&A to every address in NOTIFY_EMAILS (through the location's own email)
// Secret: GHL_API_KEY (Jacked Vegans Private Integration token). Never sent to the browser.
import SURVEY from '../../questions.json';

const API = 'https://services.leadconnectorhq.com';
const ORIGINS = ['https://intake.jackedvegans.com', 'https://pictures.jackedvegans.com', 'https://coaching.jackedvegans.com', 'https://julianhierro.github.io'];
const TAG = 'client questionnaire submitted';
const QUESTIONS = SURVEY.steps.flatMap(s => s.questions.filter(q => q.type !== 'h1').map(q => ({ ...q, step: s.title.trim() })));

const cors = origin => ({
  'Access-Control-Allow-Origin': ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || '') ? origin : ORIGINS[0],
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Vary': 'Origin'
});
const json = (data, status, origin) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...cors(origin) } });
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function ghl(env, method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bearer ' + env.GHL_API_KEY, Version: '2021-07-28', 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data };
}

const shown = v => Array.isArray(v) ? v.join(', ') : String(v ?? '');

function clean(answers) {
  const a = {}, missing = [];
  for (const q of QUESTIONS) {
    let v = answers[q.tag];
    if (q.options) {
      const allowed = new Set(q.options);
      const list = (Array.isArray(v) ? v : v ? [v] : []).map(String).filter(x => allowed.has(x));
      v = q.type === 'checkbox' || q.type === 'multiple_options' ? list : (list[0] || '');
    } else v = String(v ?? '').trim().slice(0, 5000);
    if (q.required && !(Array.isArray(v) ? v.length : v)) missing.push(q.label.trim());
    a[q.tag] = v;
  }
  return { a, missing };
}

function contactBody(env, a) {
  const parts = a.full_name.split(/\s+/).filter(Boolean);
  const body = {
    locationId: env.LOCATION_ID,
    email: a.email.toLowerCase(),
    name: a.full_name,
    firstName: parts[0] || '',
    lastName: parts.slice(1).join(' '),
    phone: a.phone,
    address1: a.address,
    city: a.city,
    state: a.state,
    postalCode: a.postal_code,
    source: 'Client Questionnaire (intake.jackedvegans.com)',
    customFields: QUESTIONS.filter(q => q.fieldId).map(q => ({ id: q.fieldId, field_value: a[q.tag] }))
      .filter(f => Array.isArray(f.field_value) ? f.field_value.length : f.field_value !== '')
  };
  if (/^\d{4}-\d{2}-\d{2}$/.test(a.date_of_birth)) body.dateOfBirth = a.date_of_birth;
  if (/^[A-Z]{2}$/.test(a.country)) body.country = a.country;
  return body;
}

function transcript(a) {
  let step = '', out = [];
  for (const q of QUESTIONS) {
    if (q.step !== step) { step = q.step; out.push(`\n== ${step} ==`); }
    out.push(`${q.label.trim()}\n${shown(a[q.tag]) || '—'}`);
  }
  return out.join('\n\n').trim();
}

function emailHtml(a, contactId, env) {
  let step = '', rows = '';
  for (const q of QUESTIONS) {
    if (q.step !== step) { step = q.step; rows += `<tr><td style="padding:18px 0 6px;font:800 13px Arial;color:#05aa00;text-transform:uppercase;letter-spacing:.05em">${esc(step)}</td></tr>`; }
    rows += `<tr><td style="padding:8px 0;border-bottom:1px solid #eee"><div style="font:bold 14px Arial;color:#141714">${esc(q.label.trim())}</div><div style="font:14px/1.5 Arial;color:#333;white-space:pre-wrap;margin-top:3px">${esc(shown(a[q.tag]) || '—')}</div></td></tr>`;
  }
  const link = `https://app.gohighlevel.com/v2/location/${env.LOCATION_ID}/contacts/detail/${contactId}`;
  return `<div style="max-width:640px;margin:0 auto;font-family:Arial"><h2 style="font:800 20px Arial;margin:0 0 4px">New client questionnaire: ${esc(a.full_name)}</h2>
<p style="margin:0 0 6px;color:#555">${esc(a.email)} · ${esc(a.phone)}</p><p style="margin:0 0 10px"><a href="${link}" style="color:#05aa00;font-weight:bold">Open contact in HighLevel</a></p>
<table style="width:100%;border-collapse:collapse">${rows}</table></div>`;
}

async function notify(env, a, contactId) {
  const to = String(env.NOTIFY_EMAILS || '').split(',').map(s => s.trim()).filter(Boolean);
  const subject = `New client questionnaire: ${a.full_name}`;
  const html = emailHtml(a, contactId, env);
  const results = await Promise.all(to.map(async email => {
    // The email goes to a HighLevel contact, so find or create the team member's contact by email (no other fields touched).
    const up = await ghl(env, 'POST', '/contacts/upsert', { locationId: env.LOCATION_ID, email });
    const id = up.data?.contact?.id;
    if (!id) return { email, error: 'upsert ' + up.status };
    const m = await ghl(env, 'POST', '/conversations/messages', { type: 'Email', contactId: id, subject, html, ...(env.EMAIL_FROM ? { emailFrom: env.EMAIL_FROM } : {}) });
    return { email, status: m.status, ok: m.ok, ...(m.ok ? {} : { detail: JSON.stringify(m.data).slice(0, 200) }) };
  }));
  return results;
}

// ---------- POST /pictures (pictures.jackedvegans.com) ----------
// multipart: name, email, cid (optional HighLevel contact id from an email link), front, side, back, consent (optional Yes|No)
// Uploads each photo straight into the contact's FILE_UPLOAD custom field (the old homework-pictures form's fields),
// so the pictures show on the contact's profile; saves the social-sharing answer, tags the contact and adds a note.
const PHOTO_FIELDS = { front: 'sLIR1dtOm5DWq49k4tVY', side: 'jqwrc8IBgi3B1BZ12WP3', back: '1U3TtsEgxUhgKg4DRGT6' };
const CONSENT_FIELD = 'sOGtsDU6ALFwKrn1qc5M';
const PICTURES_TAGS = ['progress pictures submitted', 'homework submitted'];
const MAX_FILE = 25 * 1024 * 1024;

async function pictures(request, env, ctx, origin) {
  let fd;
  try { fd = await request.formData(); } catch { return json({ ok: false, error: 'Bad request.' }, 400, origin); }
  if (fd.get('_hp')) return json({ ok: true }, 200, origin);
  if (!env.GHL_API_KEY) return json({ ok: false, error: 'The form is not connected yet.' }, 503, origin);

  const consent = ['Yes', 'No'].includes(String(fd.get('consent'))) ? String(fd.get('consent')) : ''; // question removed from the page 2026-12-10; kept optional
  const photos = {};
  for (const slot of Object.keys(PHOTO_FIELDS)) {
    const f = fd.get(slot);
    if (!f || typeof f === 'string' || !f.size) return json({ ok: false, error: `Please add your ${slot.toUpperCase()} picture.` }, 400, origin);
    if (f.size > MAX_FILE) return json({ ok: false, error: `Your ${slot.toUpperCase()} picture is too large (max 25 MB).` }, 400, origin);
    photos[slot] = f;
  }

  // Who is it? A contact id from an email link wins; otherwise find or create the contact by email.
  let id = '', name = String(fd.get('name') || '').trim().slice(0, 200);
  const email = String(fd.get('email') || '').trim().toLowerCase();
  const cid = String(fd.get('cid') || '');
  if (/^[A-Za-z0-9]{10,40}$/.test(cid)) {
    const c = await ghl(env, 'GET', `/contacts/${cid}`);
    if (c.ok && c.data?.contact?.locationId === env.LOCATION_ID) { id = cid; name = name || c.data.contact.contactName || c.data.contact.firstName || ''; }
  }
  if (!id) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ ok: false, error: 'Please enter a valid email address.' }, 400, origin);
    const parts = name.split(/\s+/).filter(Boolean);
    const body = { locationId: env.LOCATION_ID, email, source: 'Progress pictures (pictures.jackedvegans.com)' };
    if (parts.length) Object.assign(body, { firstName: parts[0], lastName: parts.slice(1).join(' ') });
    const up = await ghl(env, 'POST', '/contacts/upsert', body);
    id = up.data?.contact?.id || '';
    if (!id) {
      console.log('pictures upsert failed', up.status, JSON.stringify(up.data).slice(0, 400));
      return json({ ok: false, error: 'We could not save your pictures right now.' }, 502, origin);
    }
  }

  // Upload the three files into the contact's file-upload fields (key format "<customFieldId>_<anyId>").
  const out = new FormData();
  for (const [slot, f] of Object.entries(photos)) {
    const ext = (f.name.match(/\.(\w{2,5})$/) || [, 'jpg'])[1].toLowerCase();
    out.append(`${PHOTO_FIELDS[slot]}_${crypto.randomUUID()}`, new File([f], `${slot}-${Date.now()}.${ext}`, { type: f.type || 'image/jpeg' }));
  }
  const r = await fetch(`${API}/forms/upload-custom-files?contactId=${id}&locationId=${env.LOCATION_ID}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.GHL_API_KEY, Version: '2021-07-28', Accept: 'application/json' },
    body: out
  });
  const upl = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.log('pictures upload failed', r.status, JSON.stringify(upl).slice(0, 400));
    return json({ ok: false, error: 'We could not save your pictures right now.' }, 502, origin);
  }

  ctx.waitUntil((async () => {
    const cf = consent ? await ghl(env, 'PUT', `/contacts/${id}`, { customFields: [{ id: CONSENT_FIELD, field_value: [consent] }] }) : { status: '-' };
    const tag = await ghl(env, 'POST', `/contacts/${id}/tags`, { tags: PICTURES_TAGS });
    const links = Object.values(upl.uploadedFiles || {}).join('\n');
    const note = await ghl(env, 'POST', `/contacts/${id}/notes`, { body: `Progress pictures (pictures.jackedvegans.com)\n${consent ? `May we share your images on social media channels? ${consent}\n` : ''}\n${links}`.trim() });
    console.log('pictures', id, 'upload', r.status, 'consent', cf.status, 'tag', tag.status, 'note', note.status);
  })());
  return json({ ok: true, contactId: id }, 200, origin);
}

// ---------- POST /coaching-apply (coaching.jackedvegans.com) ----------
// JSON: first_name, last_name, email, phone, instagram, reason, + checkbox arrays. Same questions and the same
// HighLevel custom fields as the old popup form on info.jackedvegan.com/jacked-vegans-fitness-coaching-page.
const COACH_TEXT = { phone: 'bc6M99IoR6fvbPXFSM0t', instagram: 'XDkljAoFhwcC4d4rfmcY', reason: '7TcqQGQcjaDtKtTiaOkr' };
const COACH_BOXES = {
  goals: ['rnQPXxqDf1So4KklhLSU', ['Weight | Fat-loss', 'Tone-up', 'Improve Health', 'Build my booty', 'All the above']],
  habits: ['qmjho6fZYpyqgp3yBziB', ['Procrastination', 'Emotional eating ', 'Binge eating', 'Laziness ', 'No structure', 'Other']],
  why_now: ['qq7hlTbnailBhlyN627y', ["I'm tired of the image I see in the mirror.", "I'm concerned about my health.", 'My energy levels are non-existent', "I feel lost and don't know how to accomplish my fitness goals", 'All of the above']],
  how_soon: ['evzF8tab6LAmw3PVUSV8', ["NOW I CAN'T WAIT!! (or within 1 week)", "Within 1-2 months (please, comeback when you're ready to start now)"]],
  invest: ['xbqFXk1OAbbSkgFJe2Iu', ["Yes, I'm ready to invest financially, emotionally, and with my time and energy change my life.", "No, I'm not ready (STOP filling this form, and come back when you're ready)"]],
  attend: ['8MmkiBPANOQozrx9230J', ["Yes, I understand, and I'll be there on time and ready", "Not sure if I'll make it (please don't book)"]],
};
const COACH_TAG = 'coaching application';

async function coachingApply(request, env, ctx, origin) {
  let b;
  try { b = await request.json(); } catch { return json({ ok: false, error: 'Bad request.' }, 400, origin); }
  if (b._hp) return json({ ok: true }, 200, origin);
  if (!env.GHL_API_KEY) return json({ ok: false, error: 'The form is not connected yet.' }, 503, origin);
  const t = k => String(b[k] || '').trim().slice(0, 500);
  const first = t('first_name'), last = t('last_name'), email = t('email').toLowerCase(), phone = t('phone');
  if (!first || !last || !phone) return json({ ok: false, error: 'Please fill in every required field.' }, 400, origin);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ ok: false, error: 'Please enter a valid email address.' }, 400, origin);
  const boxes = {};
  for (const [k, [, allowed]] of Object.entries(COACH_BOXES)) boxes[k] = (Array.isArray(b[k]) ? b[k] : []).filter(v => allowed.includes(v));
  if (!boxes.goals.length) return json({ ok: false, error: 'Please pick at least one goal.' }, 400, origin);

  const customFields = [];
  for (const [k, id] of Object.entries(COACH_TEXT)) if (t(k)) customFields.push({ id, field_value: t(k) });
  for (const [k, [id]] of Object.entries(COACH_BOXES)) if (boxes[k].length) customFields.push({ id, field_value: boxes[k] });
  const body = { locationId: env.LOCATION_ID, firstName: first, lastName: last, email, phone, source: 'Coaching application (coaching.jackedvegans.com)', customFields };
  let up = await ghl(env, 'POST', '/contacts/upsert', body);
  if (!up.data?.contact?.id) { delete body.phone; up = await ghl(env, 'POST', '/contacts/upsert', body); } // a badly formatted phone makes HighLevel refuse the whole upsert
  const id = up.data?.contact?.id || '';
  if (!id) {
    console.log('coaching upsert failed', up.status, JSON.stringify(up.data).slice(0, 400));
    return json({ ok: false, error: 'We could not save your application right now.' }, 502, origin);
  }
  ctx.waitUntil((async () => {
    const tag = await ghl(env, 'POST', `/contacts/${id}/tags`, { tags: [COACH_TAG] });
    const lines = [`Coaching application (coaching.jackedvegans.com)`, `Phone: ${phone}`, `Instagram: ${t('instagram')}`, `Main reason: ${t('reason')}`]
      .concat(Object.entries(boxes).map(([k, v]) => `${k.replace('_', ' ')}: ${v.map(s => s.trim()).join('; ')}`));
    const note = await ghl(env, 'POST', `/contacts/${id}/notes`, { body: lines.join('\n') });
    console.log('coaching', id, 'tag', tag.status, 'note', note.status);
  })());
  return json({ ok: true, contactId: id }, 200, origin);
}

// ---------- Save & finish later ----------
// POST /save  { answers, cur, id? } -> stores the draft in KV (90 days) under an unguessable id and,
// the first time (or when the email changes), emails the client their resume link through HighLevel.
// GET /draft?id=<id> -> { ok, a, cur }
const RESUME_BASE = 'https://intake.jackedvegans.com/';
const DRAFT_TTL = 90 * 24 * 3600;
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

async function saveDraft(request, env, origin) {
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'Bad request.' }, 400, origin); }
  const a = body.answers && typeof body.answers === 'object' ? body.answers : {};
  const email = String(a.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ ok: false, error: 'Add your email on step 1 first, so we can send you the link.' }, 400, origin);
  if (JSON.stringify(a).length > 100000) return json({ ok: false, error: 'Too large.' }, 413, origin);
  let id = /^[a-f0-9]{32}$/.test(body.id || '') ? body.id : '';
  const prev = id ? await env.DRAFTS.get('d:' + id, 'json') : null;
  if (!prev) id = newId();
  const link = RESUME_BASE + '?r=' + id;
  let emailed = prev?.mailedTo === email;
  if (!emailed && env.GHL_API_KEY) {
    const up = await ghl(env, 'POST', '/contacts/upsert', { locationId: env.LOCATION_ID, email });
    const cid = up.data?.contact?.id;
    if (cid) {
      const html = `<p>Hi${a.full_name ? ' ' + esc(String(a.full_name).split(' ')[0]) : ''},</p><p>Your questionnaire answers are saved. Use this link to finish it any time, on any device:</p><p><a href="${link}">${link}</a></p><p>Jacked Vegans</p>`;
      const m = await ghl(env, 'POST', '/conversations/messages', { type: 'Email', contactId: cid, subject: 'Finish your Jacked Vegans questionnaire', html, ...(env.EMAIL_FROM ? { emailFrom: env.EMAIL_FROM } : {}) });
      emailed = m.ok;
      console.log('draft-mail', id, m.status);
    }
  }
  await env.DRAFTS.put('d:' + id, JSON.stringify({ a, cur: +body.cur || 0, savedAt: new Date().toISOString(), mailedTo: emailed ? email : '' }), { expirationTtl: DRAFT_TTL });
  return json({ ok: true, id, link, emailed }, 200, origin);
}

async function getDraft(url, env, origin) {
  const id = url.searchParams.get('id') || '';
  if (!/^[a-f0-9]{32}$/.test(id)) return json({ ok: false }, 404, origin);
  const d = await env.DRAFTS.get('d:' + id, 'json');
  if (!d) return json({ ok: false }, 404, origin);
  return json({ ok: true, a: d.a, cur: d.cur }, 200, origin);
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (url.pathname === '/' && request.method === 'GET') return json({ ok: true, service: 'jv-intake', key: !!env.GHL_API_KEY }, 200, origin);
    if (url.pathname === '/save' && request.method === 'POST') return saveDraft(request, env, origin);
    if (url.pathname === '/draft' && request.method === 'GET') return getDraft(url, env, origin);
    if (url.pathname === '/pictures' && request.method === 'POST') return pictures(request, env, ctx, origin);
    if (url.pathname === '/coaching-apply' && request.method === 'POST') return coachingApply(request, env, ctx, origin);
    if (url.pathname !== '/submit' || request.method !== 'POST') return json({ ok: false, error: 'Not found.' }, 404, origin);

    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: 'Bad request.' }, 400, origin); }
    if (body._hp) return json({ ok: true }, 200, origin); // honeypot: pretend success for bots
    if (!env.GHL_API_KEY) return json({ ok: false, error: 'The form is not connected yet.' }, 503, origin);

    const { a, missing } = clean(body.answers || {});
    if (missing.length) return json({ ok: false, error: 'Please answer: ' + missing.slice(0, 3).join('; ') }, 400, origin);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email)) return json({ ok: false, error: 'Please enter a valid email address.' }, 400, origin);

    const up = await ghl(env, 'POST', '/contacts/upsert', contactBody(env, a));
    const id = up.data?.contact?.id;
    if (!id) {
      console.log('upsert failed', up.status, JSON.stringify(up.data).slice(0, 500));
      return json({ ok: false, error: 'We could not save your answers right now.' }, 502, origin);
    }
    ctx.waitUntil((async () => {
      const tag = await ghl(env, 'POST', `/contacts/${id}/tags`, { tags: [TAG] });
      const note = await ghl(env, 'POST', `/contacts/${id}/notes`, { body: 'Client Questionnaire (intake.jackedvegans.com)\n\n' + transcript(a) });
      const mail = await notify(env, a, id);
      console.log('after-submit', id, 'tag', tag.status, 'note', note.status, JSON.stringify(mail));
    })());
    return json({ ok: true, contactId: id }, 200, origin);
  }
};

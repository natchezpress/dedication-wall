// Dedication Maker and Wall · the Worker.
// Static files (the maker) come from the ASSETS binding; everything under /api, /d, /wall, /memory, /i, /p,
// /privacy, /terms and /admin is answered here.
import {
  now, centralDay, centralHour, centralDateTime, shortId, tokenHex, sha256, makeSession, readSession, sessionCookie,
  json, html, bad, escapeHtml as h, validEmail, visitorHash, sendMail, screen, suggestLines,
  failure, alertIfNeeded, sense, FAILURE_LABEL, anthropic, uaFamily, newVapidKeys, encryptPush, sendPush, validZone,
} from './lib.js';
import { explainFailure, device, TRYING, groupFailures, QUIET_DAILY } from './explain.js';
import { wallPage, dogPage, simplePage, notFoundPage, picV } from './pages.js';

const TERMS_VERSION_FALLBACK = 'terms-of-use-2026-05-16';
const MAX_PHOTO = 12 * 1024 * 1024;   // original
const MAX_CUT = 3 * 1024 * 1024;      // each JPEG cut

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      // ----- public pages -----
      if (p === '/wall' && request.method === 'GET') return wall(env, request, false);
      if (p === '/memory' && request.method === 'GET') return wall(env, request, true);
      if (p.startsWith('/d/') && request.method === 'GET') return dog(env, request, p.slice(3));
      if (p.startsWith('/p/') && request.method === 'GET') return photo(env, request, p.slice(3));
      if (p.startsWith('/i/') && request.method === 'GET') return invite(env, request, p.slice(3));
      if (p.startsWith('/u/') && request.method === 'GET') return unsubscribe(env, request, p.slice(3), url);
      if (p === '/privacy') return Response.redirect('https://brockalston.com/privacy-policy', 302);
      if (p === '/terms') return Response.redirect('https://brockalston.com/terms-of-use', 302);
      if (p === '/robots.txt') return robots(env);
      if (p === '/sitemap.xml') return sitemap(env);

      // ----- api -----
      if (p === '/api/health') return health(env);
      if (p === '/api/recent' && request.method === 'GET') return recent(env);
      if (p === '/api/config') return config(env, request);
      if (p === '/api/request' && request.method === 'POST') return requestBackground(env, request);
      if (p === '/api/heart' && request.method === 'POST') return heart(env, request);
      if (p === '/api/hearts' && (request.method === 'GET' || request.method === 'POST')) return heartSwitch(env, request);
      if (p === '/api/resend' && request.method === 'POST') return resendHook(env, request);
      if (p === '/api/push/key' && request.method === 'GET') return pushKey(env);
      if (p === '/api/push/subscribe' && request.method === 'POST') return pushSubscribe(env, request, ctx);
      if (p === '/api/push/unsubscribe' && request.method === 'POST') return pushUnsubscribe(env, request);
      if (p === '/api/suggest' && request.method === 'POST') return suggest(env, request);
      if (p === '/api/cutout' && request.method === 'POST') return cutout(env, request, ctx);
      if (p === '/api/auth/link' && request.method === 'POST') return authLink(env, request, url);
      if (p === '/api/auth/verify' && request.method === 'GET') return authVerify(env, request, url);
      if (p === '/api/auth/code' && request.method === 'POST') return authCode(env, request, url);
      if (p === '/api/auth/logout') {
        const back = url.searchParams.get('next') || '/';
        return new Response(null, { status: 302, headers: { location: /^\/(?!\/)/.test(back) ? back : '/', 'set-cookie': 'dw_session=; Path=/; Max-Age=0' } });
      }
      if (p === '/api/post' && request.method === 'POST') return post(env, request, ctx);
      if (p === '/api/mine' && request.method === 'GET') return mine(env, request);
      if (p === '/api/remove' && request.method === 'GET') return removeConfirm(env, request);
      if (p === '/api/remove' && request.method === 'POST') return remove(env, request);
      if (p === '/api/invite' && request.method === 'POST') return sendInvites(env, request);
      if (p === '/api/log' && request.method === 'POST') return pageError(env, request, ctx);
      if (p.startsWith('/api/admin')) return admin(env, request, url);
      // Local and preview only: run the evening-note tick at a chosen time and see what it sent.
      if (p === '/api/dev/morning' && devMode(env)) return json({ ok: true, out: await morning(env, Number(url.searchParams.get('ts')) || Date.now()) });
      if (p === '/api/dev/yesterday' && devMode(env)) return json({ ok: true, email: await yesterdayEmail(env, Math.floor((Number(url.searchParams.get('ts')) || Date.now()) / 1000)) });
      if (p === '/api/dev/week' && devMode(env)) return json({ ok: true, ...(await weekSummary(env, Math.floor((Number(url.searchParams.get('ts')) || Date.now()) / 1000))) });
      if (p === '/api/dev/hearts' && devMode(env)) return json({ ok: true, sent: await eveningNotes(env, Number(url.searchParams.get('ts')) || Date.now()) });
      if (p.startsWith('/api/')) return bad('no such route', 404);

      // ----- admin page -----
      if (p === '/admin' || p.startsWith('/admin/')) return adminPage(env, request, url);

      // ----- everything else is the maker -----
      return env.ASSETS.fetch(request);
    } catch (e) {
      console.error('worker error', p, e);
      ctx.waitUntil((async () => sense(env, p === '/api/post' ? 'post' : 'server', `${p}: ${String(e).slice(0, 200)}`, { ua: request.headers.get('user-agent'), email: await whoIs(env, request) }))());
      return p.startsWith('/api/') ? bad('server error', 500) : html(notFoundPage(), 500);
    }
  },

  // Hourly. The 13:00 UTC tick runs the daily jobs (7 a.m. Central in winter, 8 in summer), as the old
  // once-a-day trigger did. Every tick also checks the morning job (9 and 10 a.m.: the Dog of the Week's
  // email and notifications on Mondays, or every day when the admin switch says daily) and the Sunday note (6, 7 and 8 p.m.); each only acts in its own hours.
  async scheduled(event, env, ctx) {
    const at = event.scheduledTime || Date.now();
    if (new Date(at).getUTCHours() === 13) ctx.waitUntil(daily(env));
    ctx.waitUntil(eveningNotes(env, at).catch((err) => console.error('evening notes', err)));
    ctx.waitUntil(morning(env, at).catch((err) => console.error('morning', err)));
  },
};

// ---------------------------------------------------------------- settings
async function settings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const s = Object.fromEntries(results.map((r) => [r.key, r.value]));
  return {
    termsVersion: s.terms_version || TERMS_VERSION_FALLBACK,
    dogOfTheDay: s.dog_of_the_day || '',
    notifyLive: (s.notify_live ?? 'true') !== 'false',
    dotdCadence: ['daily', 'monthly'].includes(s.dotd_cadence) ? s.dotd_cadence : 'weekly',
  };
}

const postingOn = (env) => String(env.POSTING_ENABLED) === 'true';
const devMode = (env) => String(env.DEV_MODE) === 'true';
const site = (env) => env.SITE_URL || 'https://dedication.jetsonsjourney.com';
const secret = (env) => env.SESSION_SECRET || 'dev';

// Every email to a person opens with the same small mark as the top of the site: the black dog with the
// red collar on its cream tile, and the site's name. The tile carries its own cream, so it shows in dark
// mode too. Brock's own alerts and digests stay plain.
function branded(env, inner) {
  const s = site(env);
  return '<div style="font-family:Georgia,serif;font-size:17px;line-height:1.5;color:#2b2622;max-width:560px">'
    + '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:0 0 20px"><tr>'
    + `<td style="vertical-align:middle;padding:0 14px 0 0"><a href="${s}/wall?utm_source=email-mark&utm_medium=email&utm_campaign=ops-57" style="text-decoration:none"><img src="${s}/email/dog-tile.png" width="56" height="56" alt="" style="display:block;width:56px;height:56px;border:0;border-radius:12px"></a></td>`
    + '<td style="vertical-align:middle;font-family:Georgia,serif;color:#2b2622"><span style="font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#6f665d">From the novel Jetson’s Journey</span><br><span style="font-size:19px;line-height:1.25">Every Dog Deserves a Dedication</span></td>'
    + `</tr></table>${inner}</div>`;
}
// Production never runs on the 'dev' fallback: without SESSION_SECRET, sign-in, posting and invites refuse.
const ready = (env) => devMode(env) || !!env.SESSION_SECRET;
const NOT_READY = () => bad('the wall is not configured yet', 503);
const MAX_INVITES = 5;                 // per dedication, for its lifetime
const inviteKey = (env, id) => sha256(`${secret(env)}|invite|${id}`);
const inviteeHash = (env, email) => sha256(`${secret(env)}|invitee|${email}`);
const unsubSig = async (env, hash) => (await sha256(`${secret(env)}|unsub|${hash}`)).slice(0, 24);

// The latest dogs on the wall, for the strip under Jetson's card. Public, cached a minute.
async function recent(env) {
  const { results } = await env.DB.prepare('SELECT id, dog_name, hearts, card_key FROM entries WHERE status = \'live\' AND is_test = 0 ORDER BY live_at DESC LIMIT 6').all();
  return json({ ok: true, entries: results.map(({ card_key, ...e }) => ({ ...e, v: picV(card_key) })) }, 200, { 'cache-control': 'public, max-age=60' });
}

// ---------------------------------------------------------------- search engines
// Before these, both paths fell through to the maker's index.html. The preview (DEV_MODE) is a copy of the
// site with test dogs, so it asks not to be crawled at all. /admin is left crawlable on purpose: it answers
// with a noindex header and tag, which a crawler can only see if it is allowed to fetch the page.
function robots(env) {
  const body = devMode(env)
    ? 'User-agent: *\nDisallow: /\n'
    : `User-agent: *\nDisallow: /api/\nDisallow: /i/\nDisallow: /u/\n\nSitemap: ${site(env)}/sitemap.xml\n`;
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}

// The maker, both walls, and every live dog's page (test dogs never). Cached an hour.
async function sitemap(env) {
  const { results } = await env.DB.prepare('SELECT id, mode, live_at FROM entries WHERE status = \'live\' AND is_test = 0 ORDER BY live_at DESC LIMIT 5000').all();
  const day = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
  const newest = (mode) => results.find((e) => e.mode === mode)?.live_at;
  const url = (loc, ts) => `  <url><loc>${h(loc)}</loc>${ts ? `<lastmod>${day(ts)}</lastmod>` : ''}</url>`;
  const base = site(env);
  const lines = [
    url(`${base}/`),
    url(`${base}/wall`, newest('for')),
    url(`${base}/memory`, newest('in_memory')),
    ...results.map((e) => url(`${base}/d/${e.id}`, e.live_at)),
  ];
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${lines.join('\n')}\n</urlset>\n`;
  return new Response(body, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}

async function health(env) {
  const t = await env.DB.prepare('SELECT COUNT(*) AS n FROM entries').first();
  return json({ ok: true, posting: postingOn(env), entries: t.n, time: now() });
}

// `admin: true` appears only for Brock (the admin cookie or a session for the admin email), so the maker can
// show him an Admin link that nobody else ever sees (11/13). /api/config is never cached (json() sends no-store).
async function config(env, request) {
  const s = await settings(env);
  const sess = await readSession(secret(env), request.headers.get('cookie'));
  const out = { posting: postingOn(env), terms_version: s.termsVersion, signed_in: sess ? sess.email : null, dotd: s.dotdCadence };
  if (await adminAuth(env, request, new URL(request.url))) out.admin = true;
  return json(out);
}

// ---------------------------------------------------------------- sign-in by magic link
async function authLink(env, request, url) {
  if (!postingOn(env) && !devMode(env)) return bad('posting is not open yet', 403);
  if (!ready(env)) return NOT_READY();
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  if (!validEmail(email)) return bad('a valid email is needed');
  // Caps: one link per email per minute, six per email per day, twenty per visitor per day (Resend allows 100/day).
  const t = now();
  const day = centralDay();
  const prior = await env.DB.prepare('SELECT link_sent_at, links_day, links_n FROM owners WHERE email = ?').bind(email).first();
  if (prior?.link_sent_at && t - prior.link_sent_at < 60) return bad('a link went out less than a minute ago; give it a moment', 429);
  const todays = prior?.links_day === day ? (prior.links_n || 0) : 0;
  if (todays >= 6) { await sense(env, 'cap', `sign-in links: six for one address today`); return bad('that’s plenty of links for today; check your email, including Promotions', 429); }
  const vh = await visitorHash(request, secret(env));
  const mine = await env.DB.prepare('SELECT n FROM link_uses WHERE visitor = ? AND day = ?').bind(vh, day).first();
  if ((mine?.n || 0) >= 20) { await sense(env, 'cap', 'sign-in links: twenty from one visitor today', { visitor: vh }); return bad('too many sign-in links from here today', 429); }
  await env.DB.prepare('INSERT INTO link_uses (visitor, day, n) VALUES (?,?,1) ON CONFLICT(visitor, day) DO UPDATE SET n = n + 1').bind(vh, day).run();
  const token = tokenHex(24);
  const code = signinCode();
  const exp = t + 15 * 60;
  await env.DB.prepare(`INSERT INTO owners (email, magic_token, magic_code, code_tries, token_expires, created_at, last_seen_at, link_sent_at, links_day, links_n) VALUES (?,?,?,0,?,?,?,?,?,1)
    ON CONFLICT(email) DO UPDATE SET magic_token = excluded.magic_token, magic_code = excluded.magic_code, code_tries = 0, token_expires = excluded.token_expires,
      link_sent_at = excluded.link_sent_at, links_n = CASE WHEN owners.links_day = excluded.links_day THEN owners.links_n + 1 ELSE 1 END, links_day = excluded.links_day`)
    .bind(email, await sha256(token), await codeHash(env, email, code), exp, t, t, t, day).run();
  const next = typeof body.next === 'string' && body.next.startsWith('/') ? body.next : '/';
  const link = `${site(env)}/api/auth/verify?token=${token}&email=${encodeURIComponent(email)}&next=${encodeURIComponent(next)}`;
  // The code rides in the subject too, so it shows in the phone's notification without opening the email.
  const r = await sendMail(env, {
    to: email, kind: 'signin',
    subject: `Your sign-in code for the Dedication Wall: ${code} (sign-in link inside)`,
    text: `Your sign-in code (good for 15 minutes):\n${code}\n\nType it on the page where you made your dedication.\n\nOr tap this link on the same phone, in the same browser:\n${link}\n\nIf you didn’t ask for this, ignore it.`,
    html: branded(env, `<p>Your sign-in code (good for 15 minutes):</p><p style="font-size:28px;letter-spacing:0.18em;font-weight:600;margin:6px 0 10px">${code}</p><p>Type it on the page where you made your dedication.</p><p style="color:#6f665d;font-size:13px">Or tap this link on the same phone, in the same browser: <a href="${link}">sign in</a>.</p><p style="color:#6f665d;font-size:13px">If you didn’t ask for this, ignore it.</p>`),
  });
  return json({ ok: true, sent: r.status === 'sent', ...(devMode(env) && r.status !== 'sent' ? { dev_link: link, dev_code: code } : {}) });
}

// Six digits, every value equally likely (bytes past the last whole million are drawn again).
function signinCode() {
  for (;;) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0];
    if (n < 4294000000) return String(n % 1000000).padStart(6, '0');
  }
}
const codeHash = (env, email, code) => sha256(`${secret(env)}|code|${email}|${code}`);

// The code is the link's twin: same 15 minutes, spent together, five wrong tries and it is gone.
async function authCode(env, request, url) {
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  const code = String(body.code || '').replace(/\D/g, '');
  if (!validEmail(email) || code.length !== 6) return bad('type the six digits from the email');
  const row = await env.DB.prepare('SELECT magic_code, code_tries, token_expires FROM owners WHERE email = ?').bind(email).first();
  if (!row || !row.magic_code || !row.token_expires || row.token_expires < now()) return bad('that code has expired; send a new one', 400);
  if ((row.code_tries || 0) >= 5) return bad('too many tries; send a new one', 429);
  if (row.magic_code !== (await codeHash(env, email, code))) {
    await env.DB.prepare('UPDATE owners SET code_tries = code_tries + 1 WHERE email = ?').bind(email).run();
    return bad((row.code_tries || 0) + 1 >= 5 ? 'too many tries; send a new one' : 'that code doesn’t match; check the newest email', 400);
  }
  await env.DB.prepare('UPDATE owners SET magic_token = NULL, magic_code = NULL, code_tries = 0, token_expires = NULL, last_seen_at = ? WHERE email = ?').bind(now(), email).run();
  const cookie = sessionCookie(await makeSession(secret(env), email), url.protocol === 'https:');
  return json({ ok: true, email }, 200, { 'set-cookie': cookie });
}

async function authVerify(env, request, url) {
  const token = url.searchParams.get('token') || '';
  const email = (url.searchParams.get('email') || '').toLowerCase();
  const next = url.searchParams.get('next') || '/';
  const row = await env.DB.prepare('SELECT magic_token, token_expires FROM owners WHERE email = ?').bind(email).first();
  if (!row || !row.magic_token || row.token_expires < now() || row.magic_token !== (await sha256(token))) {
    return html(simplePage({ title: 'That link has expired', bodyHtml: '<p>Sign-in links last 15 minutes. <a href="/#step-post">Go back and ask for a new one.</a> Your dedication is still there.</p>', noindex: true }), 400);
  }
  await env.DB.prepare('UPDATE owners SET magic_token = NULL, magic_code = NULL, code_tries = 0, token_expires = NULL, last_seen_at = ? WHERE email = ?').bind(now(), email).run();
  const cookie = sessionCookie(await makeSession(secret(env), email), url.protocol === 'https:');
  return new Response(null, { status: 302, headers: { location: next.startsWith('/') ? next : '/', 'set-cookie': cookie } });
}

async function requireSession(env, request) {
  return readSession(secret(env), request.headers.get('cookie'));
}

// ---------------------------------------------------------------- posting
// multipart/form-data: original, story, feed, card (JPEG), dog_name, line, mode, background_id,
// attest (on), newsletter (on|off), test (on|off, DEV only).
async function post(env, request, ctx) {
  if (!postingOn(env) && !devMode(env)) return bad('posting is not open yet', 403);
  if (!ready(env)) return NOT_READY();
  const sess = await requireSession(env, request);
  if (!sess) return bad('sign in first', 401);
  const form = await request.formData().catch(() => null);
  // Say what did arrive, so a broken upload can be told apart from a wrong one in the failure log (11/16).
  if (!form) return bad(`expected multipart form data (got ${(request.headers.get('content-type') || 'none').split(';')[0]}, ${request.headers.get('content-length') || '?'} bytes)`);

  const dog_name = String(form.get('dog_name') || '').trim().slice(0, 40);
  const line = String(form.get('line') || '').trim().slice(0, 120);
  const mode = form.get('mode') === 'in_memory' ? 'in_memory' : 'for';
  const background_id = String(form.get('background_id') || '').trim().slice(0, 64);
  const attest = form.get('attest') === 'on';
  const newsletter = form.get('newsletter') === 'on';
  const is_test = devMode(env) && form.get('test') === 'on' ? 1 : 0;
  if (!dog_name || !line || !background_id) return bad('dog name, line and background are needed');
  if (!attest) return bad('the age and ownership box must be ticked');

  const files = {};
  for (const k of ['original', 'story', 'feed', 'card']) {
    const f = form.get(k);
    if (!(f instanceof File)) return bad(`missing file: ${k}`);
    if (f.size > (k === 'original' ? MAX_PHOTO : MAX_CUT)) return bad(`${k} is too large`);
    if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(f.type) && k === 'original') return bad('original must be an image');
    if (k !== 'original' && f.type !== 'image/jpeg') return bad(`${k} must be a JPEG`);
    files[k] = f;
  }

  const s = await settings(env);
  const id = shortId(8);
  const code = shortId(10);
  const keys = { original: `entries/${id}/original.jpg`, story: `entries/${id}/story.jpg`, feed: `entries/${id}/feed.jpg`, card: `entries/${id}/card.jpg` };
  await Promise.all(Object.entries(keys).map(([k, key]) => env.PHOTOS.put(key, files[k].stream(), { httpMetadata: { contentType: files[k].type || 'image/jpeg' } })));

  const t = now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO entries (id, dog_name, line, mode, background_id, photo_key, story_key, feed_key, card_key, owner_email, status, attested_at, terms_version, invite_code, created_at, is_test)
      VALUES (?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?,?)`)
      .bind(id, dog_name, line, mode, background_id, keys.original, keys.story, keys.feed, keys.card, sess.email, t, s.termsVersion, code, t, is_test),
    env.DB.prepare('INSERT INTO invites (code, entry_id) VALUES (?,?)').bind(code, id),
    ...(newsletter ? [env.DB.prepare('UPDATE owners SET newsletter_opt_in = 1, newsletter_at = ? WHERE email = ?').bind(t, sess.email)] : []),
  ]);

  // Screen now; publish or queue. The owner hears by email either way.
  ctx.waitUntil(screenAndPublish(env, id));
  if (newsletter) ctx.waitUntil(subscribeNewsletter(env, sess.email));
  return json({ ok: true, id, url: `${site(env)}/d/${id}`, invite: `${site(env)}/i/${code}`, status: 'pending' });
}

async function screenAndPublish(env, id) {
  const e = await env.DB.prepare('SELECT * FROM entries WHERE id = ?').bind(id).first();
  if (!e) return;
  const obj = await env.PHOTOS.get(e.card_key);
  const cardBytes = obj ? await obj.arrayBuffer() : new ArrayBuffer(0);
  const v = await screen(env, { dog_name: e.dog_name, line: e.line, cardBytes });
  const broken = (v.reasons || []).find((x) => /^(screening api|screening error|unparseable verdict|encode error|card image missing)/.test(String(x)));
  if (broken) await sense(env, 'screen', `${id}: ${broken}`);
  const t = now();
  if (v.verdict === 'live') {
    await env.DB.prepare('UPDATE entries SET status = \'live\', screen_result = ?, screened_at = ?, live_at = ? WHERE id = ?').bind(JSON.stringify(v), t, t, id).run();
    await notifyLive(env, { ...e, live_at: t });
    await notifyAdminLive(env, e);
  } else if (v.verdict === 'rejected') {
    await env.DB.prepare('UPDATE entries SET screen_result = ?, screened_at = ? WHERE id = ?').bind(JSON.stringify(v), t, id).run();
    await rejectEntry(env, e);
  } else {
    await env.DB.prepare('UPDATE entries SET screen_result = ?, screened_at = ? WHERE id = ?').bind(JSON.stringify(v), t, id).run();
    await notifyAdminQueue(env, e, v); // stays pending for the admin queue; Brock hears at once
  }
}

// Two notes to Brock (CONTACT_EMAIL). "Needs your look" always; "New dog on the wall" behind the
// notify_live switch on /admin (default on while the wall is small).
async function notifyAdminQueue(env, e, v) {
  if (!env.CONTACT_EMAIL) return;
  const reasons = Array.isArray(v?.reasons) && v.reasons.length ? v.reasons.join('; ') : 'no reason given';
  const admin = `${site(env)}/admin`;
  await sendMail(env, { to: env.CONTACT_EMAIL, kind: 'alert', entry_id: e.id,
    subject: `Needs your look: ${e.dog_name}`,
    text: `A dedication is waiting in the queue.\n\n${e.mode === 'in_memory' ? 'In memory of' : 'To'} ${e.dog_name}\n${e.line}\nfrom ${e.owner_email}${e.is_test ? ' (test)' : ''}\n\nScreener: ${reasons}\n\nPublish or reject: ${admin}`,
    html: `<p>A dedication is waiting in the queue.</p><p><strong>${e.mode === 'in_memory' ? 'In memory of' : 'To'} ${h(e.dog_name)}</strong><br><em>${h(e.line)}</em><br>from ${h(e.owner_email)}${e.is_test ? ' (test)' : ''}</p><p>Screener: ${h(reasons)}</p><p><a href="${admin}">Publish or reject</a></p>` });
}
async function notifyAdminLive(env, e) {
  if (!env.CONTACT_EMAIL) return;
  const s = await settings(env);
  if (!s.notifyLive) return;
  const page = `${site(env)}/d/${e.id}`;
  await sendMail(env, { to: env.CONTACT_EMAIL, kind: 'alert', entry_id: e.id,
    subject: `New dog on the wall: ${e.dog_name}`,
    text: `${e.mode === 'in_memory' ? 'In memory of' : 'To'} ${e.dog_name}\n${e.line}\nfrom ${e.owner_email}${e.is_test ? ' (test)' : ''}\n\n${page}\n\nTurn these off on /admin (Switches) when the wall is busy.`,
    html: `<p><strong>${e.mode === 'in_memory' ? 'In memory of' : 'To'} ${h(e.dog_name)}</strong><br><em>${h(e.line)}</em><br>from ${h(e.owner_email)}${e.is_test ? ' (test)' : ''}</p><p><a href="${page}">${page}</a></p><p style="color:#6f665d;font-size:13px">Turn these off on /admin (Switches) when the wall is busy.</p>` });
}

// Declined: the status changes, the photos are deleted at once, the owner hears why in general terms.
async function rejectEntry(env, e) {
  await env.DB.prepare('UPDATE entries SET status = \'rejected\' WHERE id = ?').bind(e.id).run();
  await deletePhotos(env, e);
  await sendMail(env, { to: e.owner_email, kind: 'rejected', entry_id: e.id, subject: 'About your dedication',
    text: `Thanks for making a dedication for ${e.dog_name}. I couldn’t post it to the wall as submitted, and its photo has been deleted. If you think that’s a mistake, reply to this email and I will take a look.`,
    html: branded(env, `<p>Thanks for making a dedication for ${h(e.dog_name)}. I couldn’t post it to the wall as submitted, and its photo has been deleted. If you think that’s a mistake, reply to this email and I will take a look.</p>`) });
}

async function deletePhotos(env, e) {
  try { await env.PHOTOS.delete([e.photo_key, e.story_key, e.feed_key, e.card_key, ...smallKeys(e)].filter(Boolean)); }
  catch (err) { console.error('photo delete', e.id, err); }
}

// Putting the wall on a phone, for emails (which can't tell the phone or browser, so each gets its two
// steps). 11/13: iOS 26 Safari hides Share under ••• next to the address; Chrome on iPhone keeps Share in
// the address bar; Android Chrome puts it under ⋮.
function homeStepsText(env, f = feature()) {
  return `Open ${site(env)} on your phone, then:
iPhone, Safari: 1. Tap ••• next to the address, then Share. 2. Tap Add to Home Screen, then Add.
iPhone, Chrome: 1. Tap the Share icon at the top right of the address bar. 2. Tap Add to Home Screen, then Add.
Android: 1. Tap ⋮ at the top right. 2. Tap Add to Home screen.
Then open the Dedication Wall from its new icon and tap Turn on to ${f.get}.`;
}
function homeStepsHtml(env, src, f = feature()) {
  const open = `${site(env)}/?utm_source=${src}&utm_medium=email&utm_campaign=ops-57`;
  return `<p style="margin:0 0 6px"><a href="${open}">Open the wall on your phone</a>, then:</p>
<p style="margin:0 0 6px"><strong>iPhone, Safari:</strong> 1. Tap ••• next to the address, then Share. 2. Tap Add to Home Screen, then Add.<br>
<strong>iPhone, Chrome:</strong> 1. Tap the Share icon at the top right of the address bar. 2. Tap Add to Home Screen, then Add.<br>
<strong>Android:</strong> 1. Tap ⋮ at the top right. 2. Tap Add to Home screen.</p>
<p style="margin:0">Then open the Dedication Wall from its new icon and tap <strong>Turn on</strong> to ${f.get}.</p>`;
}

async function notifyLive(env, e) {
  const f = feature((await settings(env)).dotdCadence);
  const page = `${site(env)}/d/${e.id}`;
  const inviteUrl = `${site(env)}/i/${e.invite_code}?utm_source=share&utm_medium=referral&utm_campaign=ops-57`;
  const inviteForm = `${page}?k=${await inviteKey(env, e.id)}`;
  const removeUrl = `${site(env)}/api/remove?id=${e.id}&key=${await sha256(`${secret(env)}|remove|${e.id}`)}`;
  await sendMail(env, { to: e.owner_email, kind: 'live', entry_id: e.id,
    subject: `${e.dog_name} is on the wall`,
    text: `${e.dog_name}’s dedication is live:\n${page}\n\nShare this link so friends can see it and leave a heart:\n${inviteUrl}\n\nInvite up to five friends by email (we send one short note and keep no addresses):\n${inviteForm}\n\nKeep the wall on your phone, so you can easily come back, see who’s new, and ${f.meet}. ${homeStepsText(env, f)}\n\nTo take it down at any time:\n${removeUrl}`,
    html: branded(env, `<p><strong>${h(e.dog_name)}</strong>’s dedication is live: <a href="${page}">${page}</a></p><p>Share this link so friends can see it and leave a heart:<br><a href="${inviteUrl}">${inviteUrl}</a></p><p>Invite up to five friends by email (we send one short note and keep no addresses):<br><a href="${inviteForm}">${inviteForm}</a></p><p><strong>Keep the wall on your phone</strong>, so you can easily come back, see who’s new, and ${f.meet}.</p>${homeStepsHtml(env, 'live-email', f)}<p style="color:#6f665d;font-size:13px">To take it down at any time: <a href="${removeUrl}">remove this dedication</a>.</p>`) });
}

// ---------------------------------------------------------------- the Sunday note (once a week)
// 11/21 (Brock, after an owner turned the emails off following seven in four days): “maybe we make less
// frequent” → “go.” One note a week at most, Sunday evening: the week's new hearts on your own dogs and the
// week's new dogs, with pictures. Weekdays send nothing; hearts wait for Sunday. No news, no note.
// (11/16 had been: hearts on any evening, new dogs on Sundays.)
// Everyone with a dog on the wall hears what happened since their last note: new hearts on their own dogs,
// and dogs other people put up. Once, on the first hourly tick after heart emails shipped (7 a.m. to 9 p.m.
// Central), everyone whose dogs already had hearts got a catch-up note about hearts alone. From then on:
// one short note on a Sunday there is something to tell (the 6, 7 and 8 p.m. Central ticks), all of a
// person's news in one note. Anything that lands after Sunday's note waits for the next Sunday. The day
// is marked even when a send fails (one try a day); the counters only move on success, so a failed note's news rolls into the next one. Test entries and taken-down dogs never
// appear, and nobody is told about their own dog. Off with one tap.
const NOTE_EVENING = [18, 21];   // Central hours: from, up to (not including)
const NOTE_CATCHUP = [7, 21];
const NEWS_MAX = 9;              // new dogs pictured in one note (three rows of three); the rest are "and N more"

async function eveningNotes(env, ts = Date.now()) {
  const day = centralDay(ts), hour = centralHour(ts), at = Math.floor(ts / 1000);
  const pending = (await env.DB.prepare('SELECT value FROM settings WHERE key = \'heart_catchup\'').first())?.value === 'pending';
  let kind = null;
  const f = feature((await settings(env)).dotdCadence);
  if (pending && hour >= NOTE_CATCHUP[0] && hour < NOTE_CATCHUP[1]) kind = 'catchup';
  else if (hour >= NOTE_EVENING[0] && hour < NOTE_EVENING[1]) kind = 'daily';
  if (!kind) return [];
  const roundup = weekday(day) === 0; // Sunday: the week's new dogs come along
  if (kind === 'daily' && !roundup) return []; // 11/21: once a week; weekday hearts wait for Sunday
  const { results: owners } = await env.DB.prepare(`SELECT email, mail_key, news_at, told_morning FROM owners
    WHERE heart_mail_off = 0 AND (heart_mail_day IS NULL OR heart_mail_day != ?)
      AND EXISTS (SELECT 1 FROM entries WHERE owner_email = owners.email AND status = 'live' AND is_test = 0)
    ORDER BY email`).bind(day).all();
  const { results: live } = owners.length ? await env.DB.prepare(`SELECT id, dog_name, line, mode, hearts, hearts_mailed, invite_code, owner_email, live_at, card_key
    FROM entries WHERE status = 'live' AND is_test = 0 AND live_at IS NOT NULL ORDER BY live_at LIMIT 5000`).all() : { results: [] };
  const out = [];
  for (const o of owners) {
    const mine = live.filter((e) => e.owner_email === o.email);
    if (!mine.length) continue;
    const dogs = mine.filter((e) => e.hearts > e.hearts_mailed);
    let news = [];
    if (kind === 'daily' && roundup) {
      const since = o.news_at ?? Math.min(...mine.map((e) => e.live_at));
      news = live.filter((e) => e.owner_email !== o.email && e.live_at > since && e.live_at <= at).reverse(); // newest first, like the wall
    }
    if (!dogs.length && !news.length) continue;
    try {
      let key = o.mail_key;
      if (!key) {
        key = (await sha256(`${secret(env)}|hearts|${o.email}`)).slice(0, 32);
        await env.DB.prepare('UPDATE owners SET mail_key = ? WHERE email = ?').bind(key, o.email).run();
      }
      const m = noteBody(env, { kind, dogs, news, key, mine, tell: kind === 'daily' && !o.told_morning, f, week: roundup });
      await env.DB.prepare('UPDATE owners SET heart_mail_day = ? WHERE email = ?').bind(day, o.email).run();
      const r = await sendMail(env, { to: o.email, kind: 'hearts', entry_id: (dogs[0] || mine[0]).id, subject: m.subject, text: m.text, html: m.html,
        headers: { 'List-Unsubscribe': `<${m.off}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
      if (r.status !== 'failed') {
        const done = dogs.map((d) => env.DB.prepare('UPDATE entries SET hearts_mailed = ? WHERE id = ? AND hearts_mailed < ?').bind(d.hearts, d.id, d.hearts));
        // Only a Sunday note carries the week's dogs, so only then is the news counted as told.
        if (kind === 'daily' && roundup) done.push(env.DB.prepare('UPDATE owners SET news_at = ? WHERE email = ?').bind(at, o.email));
        if (kind === 'daily' && !o.told_morning) done.push(env.DB.prepare('UPDATE owners SET told_morning = 1 WHERE email = ?').bind(o.email));
        if (done.length) await env.DB.batch(done);
      }
      out.push({ to: o.email, status: r.status, subject: m.subject, text: m.text, html: m.html });
    } catch (err) { console.error('evening note', String(err).slice(0, 160)); }
  }
  if (kind === 'catchup') {
    await env.DB.prepare('UPDATE settings SET value = \'done\', updated_at = ? WHERE key = \'heart_catchup\'').bind(now()).run();
  }
  return out;
}

// tell: open with the one-time "New: the Dog of the Week on your phone" section (once per owner).
function noteBody(env, { kind, dogs, news, key, mine = dogs, tell = false, f = feature(), week = false }) {
  const src = kind === 'catchup' ? 'heart-catchup' : 'heart-email';
  const utm = (s) => `utm_source=${s}&utm_medium=email&utm_campaign=ops-57`;
  const off = `${site(env)}/api/hearts?k=${key}`;
  const wall = `${site(env)}/wall?${utm('wall-news')}`;
  const addr = env.POSTAL_ADDRESS || 'Natchez Press LLC, Franklin, Tennessee';
  const hearts = (x) => `${x} heart${x === 1 ? '' : 's'}`;
  const and = (xs) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')}, and ${xs[xs.length - 1]}`);
  const btn = (href, label) => `<a href="${href}" style="display:inline-block;background:#1f2a44;color:#fff;text-decoration:none;padding:11px 18px;border-radius:999px">${label}</a>`;
  // Pictures: the dog's square card, small. The words on it are too small to read in the email on
  // purpose; the dedication and the heart button are on the dog's page, one tap away.
  const card = (e) => `${site(env)}/p/${e.id}/card.jpg${picV(e.card_key) ? `?v=${picV(e.card_key)}` : ''}`;
  const pic = (e, href, w = 180) => `<a href="${href}" style="text-decoration:none"><img src="${card(e)}" width="${w}" alt="${h(e.dog_name)}" style="display:block;width:${w}px;max-width:100%;height:auto;border:0;border-radius:12px"></a>`;
  const grid = (items) => {
    const cells = items.map((it) => `<td width="33%" style="width:33%;padding:0 8px 16px 0;vertical-align:top;text-align:left"><a href="${it.href}" style="text-decoration:none;color:#2b2622"><img src="${card(it.e)}" width="150" alt="${h(it.e.dog_name)}" style="display:block;width:100%;max-width:150px;height:auto;border:0;border-radius:10px"><span style="display:block;font-size:15px;line-height:1.3;margin-top:6px"><strong>${h(it.label)}</strong>${it.note ? `<br><span style="color:#6f665d">${h(it.note)}</span>` : ''}</span></a></td>`);
    const rowsHtml = [];
    for (let i = 0; i < cells.length; i += 3) rowsHtml.push(`<tr>${cells.slice(i, i + 3).join('')}${'<td width="33%" style="width:33%"></td>'.repeat(Math.max(0, 3 - cells.slice(i, i + 3).length))}</tr>`);
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:100%;max-width:480px;margin:6px 0 4px">${rowsHtml.join('')}</table>`;
  };
  const one = dogs.length === 1;
  const d0 = dogs[0];
  const rows = dogs.map((d) => {
    const fresh = d.hearts - d.hearts_mailed;
    const count = kind === 'catchup' ? `${hearts(d.hearts)} so far`
      : fresh === d.hearts ? `${hearts(fresh)}` : `${fresh} new, ${d.hearts} in all`;
    return { d, fresh, count, page: `${site(env)}/d/${d.id}?${utm(src)}` };
  });
  // For the footer: their one dog on the wall by name, or "your dogs".
  const whose = mine.length === 1 ? mine[0].dog_name : 'Your dogs';
  const foot = `\n\nRather not get these? Turn these emails off:\n${off}\n${whose} stay${whose === 'Your dogs' ? '' : 's'} on the wall either way.\n\n${addr}`;
  const footHtml = `<p style="color:#6f665d;font-size:13px">Rather not get these? <a href="${off}">Turn these emails off</a>. ${h(whose)} stay${whose === 'Your dogs' ? '' : 's'} on the wall either way.<br>${h(addr)}</p>`;
  const wrap = (inner) => branded(env, `${inner}${footHtml}`);

  let subject = '', text = '', inner = '';
  if (kind === 'catchup') {
    const names = and(dogs.map((d) => d.dog_name));
    const share = `${site(env)}/i/${d0.invite_code}?utm_source=share&utm_medium=referral&utm_campaign=ops-57`;
    const later = `From here on, we’ll send one short note on Sunday evenings, in weeks when ${one ? d0.dog_name : 'your dogs'} get${one ? 's' : ''} new hearts or new dogs join the wall. At most once a week.`;
    subject = `People are leaving hearts for ${names}`;
    if (one) {
      text = `Since ${d0.dog_name} went up on the Dedication Wall, people have been stopping by and leaving hearts: ${rows[0].count}.\n\nSee ${d0.dog_name}’s page:\n${rows[0].page}\n\nShare ${d0.dog_name}’s link and more friends can leave one:\n${share}\n\n${later}`;
      inner = `<p>Since <strong>${h(d0.dog_name)}</strong> went up on the Dedication Wall, people have been stopping by and leaving hearts: <strong>${h(rows[0].count)}</strong>.</p>${pic(d0, rows[0].page)}<p>${btn(rows[0].page, `See ${h(d0.dog_name)}’s page`)}</p><p>Share ${h(d0.dog_name)}’s link and more friends can leave one: <a href="${share}">${h(share.split('?')[0])}</a></p><p>${h(later)}</p>`;
    } else {
      text = `Since your dogs went up on the Dedication Wall, people have been stopping by and leaving hearts:\n\n${rows.map((r) => `${r.d.dog_name}: ${r.count}\n${r.page}`).join('\n\n')}\n\n${later}`;
      inner = `<p>Since your dogs went up on the Dedication Wall, people have been stopping by and leaving hearts:</p>${grid(rows.map((r) => ({ e: r.d, href: r.page, label: r.d.dog_name, note: `♥ ${r.count}` })))}<p>${h(later)}</p>`;
    }
    return { subject, text: text + foot, html: wrap(inner), off };
  }

  // Hearts on their own dogs.
  if (dogs.length) {
    if (one) {
      const r = rows[0];
      const got = r.fresh === 1 ? 'a new heart' : `${r.fresh} new hearts`;
      const total = r.fresh === d0.hearts ? '' : ` That’s ${hearts(d0.hearts)} in all.`;
      const wk = week ? ' this week' : '';
      subject = `${d0.dog_name} got ${got}${wk}`;
      text = `${d0.dog_name} got ${got} on the Dedication Wall${wk}.${total}\n\nSee ${d0.dog_name}’s page:\n${r.page}`;
      inner = `<p><strong>${h(d0.dog_name)}</strong> got ${got} on the Dedication Wall${wk}.${h(total)}</p>${pic(d0, r.page, news.length ? 120 : 180)}<p>${news.length ? `<a href="${r.page}">See ${h(d0.dog_name)}’s page</a>` : btn(r.page, `See ${h(d0.dog_name)}’s page`)}</p>`;
    } else {
      subject = `New hearts${week ? ' this week' : ''} for ${and(dogs.map((d) => d.dog_name))}`;
      text = `New hearts on the Dedication Wall${week ? ' this week' : ''}:\n\n${rows.map((r) => `${r.d.dog_name}: ${r.count}\n${r.page}`).join('\n\n')}`;
      inner = `<p>New hearts on the Dedication Wall${week ? ' this week' : ''}:</p>${grid(rows.map((r) => ({ e: r.d, href: r.page, label: r.d.dog_name, note: `♥ ${r.count}` })))}`;
    }
  }

  // Dogs other people put up since the last note: their pictures and names. The dedication and the
  // heart are on each dog's page; that's the reason to tap.
  if (news.length) {
    const shown = news.slice(0, NEWS_MAX), extra = news.length - shown.length;
    const label = (e) => `${e.mode === 'in_memory' ? 'In memory of ' : ''}${e.dog_name}`;
    const page = (e) => `${site(env)}/d/${e.id}?${utm('wall-news')}`;
    const named = news.length <= 3 ? and(news.map((e) => e.dog_name)) : `${news[0].dog_name}, ${news[1].dog_name}, and ${news.length - 2} more`;
    const isNew = news.length === 1 ? `${news[0].dog_name} is new on the wall` : `${news.length <= 3 ? named : `${news.length} dogs`} are new on the wall`;
    subject = subject ? `${subject}, and ${isNew}` : (week ? `This week on the wall: ${named}` : `New on the wall: ${named}`);
    const head = week ? (dogs.length ? 'Also, new on the wall this week:' : 'New on the wall this week:') : (dogs.length ? 'Also new on the wall:' : 'New on the wall:');
    const tap = news.length === 1 ? `Tap ${news[0].dog_name} to read the dedication and leave a heart.` : 'Tap a dog to read the dedication and leave a heart.';
    text += `${text ? '\n\n' : ''}${head}\n\n${shown.map((e) => `${label(e)}\n${page(e)}`).join('\n\n')}${extra ? `\n\nAnd ${extra} more on the wall:\n${wall}` : ''}\n\n${tap}`;
    inner += `<p style="margin-bottom:8px">${head}</p>${grid(shown.map((e) => ({ e, href: page(e), label: label(e) })))}`
      + `<p style="margin-top:0">${h(tap)}${extra ? ` And ${extra} more on the wall.` : ''}</p>`
      + `<p>${btn(wall, 'See the whole wall')}</p>`;
  }
  if (tell) {
    text = `${f.tellHead} ${f.tellBody} Put the wall on your phone in two steps.\n${homeStepsText(env, f)}\n\n${text}`;
    inner = `<div style="background:#fffaf2;border:1px solid #e3d8c6;border-radius:14px;padding:14px 16px;margin:0 0 20px;font-size:15px;line-height:1.5"><p style="margin:0 0 8px;font-size:17px"><strong>${f.tellHead}</strong> ${f.tellBody} Put the wall on your phone in two steps.</p>${homeStepsHtml(env, 'news-push', f)}</div>${inner}`;
  }
  return { subject, text: text + foot, html: wrap(inner), off };
}

// ---------------------------------------------------------------- stepping back (11/16)
// Brock: “can you tell me when someone disengages.” Every way someone steps back is kept with when, shown on the
// admin page, in the next morning's 7 a.m. email and in the Monday summary.
async function stepBack(env, kind, email, detail) {
  try {
    await env.DB.prepare('INSERT INTO stepbacks (at, kind, email, detail) VALUES (?,?,?,?)').bind(now(), kind, email || null, detail ? String(detail).slice(0, 200) : null).run();
  } catch (err) { console.error('stepback', kind, String(err).slice(0, 120)); }
}
async function dogsOf(env, email) {
  const r = await env.DB.prepare('SELECT GROUP_CONCAT(dog_name, \', \') AS d FROM entries WHERE owner_email = ? AND status = \'live\'').bind(email).first();
  return r?.d || null;
}
// One step back in plain words.
function stepWords(x, f = feature()) {
  const who = x.email || 'Someone';
  const invite = /^invite/.test(x.detail || '');
  const subj = x.detail && !invite ? ` (“${x.detail}”)` : '';
  switch (x.kind) {
    case 'mail_off': return `${who} turned the wall’s emails off${x.detail ? ` (${x.detail})` : ''}.`;
    case 'mail_on': return `${who} turned the wall’s emails back on${x.detail ? ` (${x.detail})` : ''}.`;
    case 'spam': return invite ? 'An invited friend marked their invitation as spam. They won’t be invited again.' : `${who} marked a wall email as spam${subj}. The wall has stopped emailing them.`;
    case 'bounce': return invite ? 'An invitation bounced: the address doesn’t work.' : `An email to ${who} bounced${subj}: the address doesn’t work, so the wall stopped emailing it.`;
    case 'push_off': return `A phone turned off the ${f.name} notification.`;
    case 'dog_removed': return `${who} took ${x.detail || 'their dog'} off the wall.`;
    case 'invite_off': return 'An invited friend said “don’t email me again.”';
    default: return `${who}: ${x.kind}.`;
  }
}

// POST /api/resend: Resend tells the wall when someone marks a wall email as spam or an email bounces for good
// (a webhook, signed with RESEND_WEBHOOK_SECRET, which Brock pasted into Cloudflare). The wall then stops
// emailing that address: an owner's wall emails go off; an invited friend is never invited again. A spam
// report matters most: too many and Gmail starts filtering the sign-in codes too.
async function resendHook(env, request) {
  const sec = env.RESEND_WEBHOOK_SECRET;
  if (!sec) return bad('not set up', 503);
  const id = request.headers.get('svix-id'), ts = request.headers.get('svix-timestamp'), sigs = request.headers.get('svix-signature') || '';
  const body = await request.text();
  if (!id || !ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return bad('stale or unsigned', 400);
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(sec.replace(/^whsec_/, '')), (c) => c.charCodeAt(0)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  const want = btoa(String.fromCharCode(...mac));
  if (!sigs.split(' ').some((x) => x.split(',')[1] === want)) return bad('bad signature', 401);
  let ev; try { ev = JSON.parse(body); } catch { return bad('bad json'); }
  const d = ev.data || {};
  let kind = null;
  if (ev.type === 'email.complained') kind = 'spam';
  else if (ev.type === 'email.bounced') {
    const bt = String(d.bounce?.type || '').toLowerCase();
    if (bt && !/perm|hard/.test(bt)) return json({ ok: true, ignored: 'a bounce for now (full mailbox and the like)' });
    kind = 'bounce';
  } else return json({ ok: true, ignored: ev.type || 'unknown' });
  const subject = String(d.subject || '').slice(0, 120);
  for (const to of [].concat(d.to || []).map((x) => String(x).toLowerCase().trim()).filter(Boolean)) {
    const owner = await env.DB.prepare('SELECT email FROM owners WHERE email = ?').bind(to).first();
    if (owner) {
      await env.DB.prepare('UPDATE owners SET heart_mail_off = 1, heart_mail_off_at = COALESCE(heart_mail_off_at, ?) WHERE email = ?').bind(now(), to).run();
      await stepBack(env, kind, to, subject);
    } else {
      await env.DB.prepare('INSERT OR IGNORE INTO suppressed (to_hash, added_at) VALUES (?,?)').bind(await inviteeHash(env, to), now()).run();
      await stepBack(env, kind, null, `invite: ${subject}`);
    }
  }
  return json({ ok: true, kind });
}

// The off switch in every Sunday note. The GET only shows a page with one button, because mail scanners
// follow links; the button posts. Mail apps' own one-tap unsubscribe (List-Unsubscribe-Post) posts here too.
async function heartSwitch(env, request) {
  const url = new URL(request.url);
  const k = (url.searchParams.get('k') || '').replace(/[^a-f0-9]/g, '');
  const o = k ? await env.DB.prepare('SELECT email, heart_mail_off FROM owners WHERE mail_key = ?').bind(k).first() : null;
  if (!o) return html(notFoundPage(), 404);
  const action = `/api/hearts?k=${k}`;
  const onForm = (cls) => `<form method="post" action="${action}"><input type="hidden" name="set" value="on"><button type="submit" class="btn${cls}">Turn them back on</button></form>`;
  if (request.method === 'POST') {
    const form = await request.formData().catch(() => null);
    const want = form?.get('List-Unsubscribe') === 'One-Click' ? 'off' : form?.get('set');
    if (want !== 'off' && want !== 'on') return bad('set needed');
    // Keep when they turned it off (11/16), for the admin page and the Monday summary; only the first tap counts.
    await env.DB.prepare('UPDATE owners SET heart_mail_off = ?, heart_mail_off_at = CASE WHEN ? = 1 THEN COALESCE(heart_mail_off_at, ?) ELSE NULL END WHERE email = ?')
      .bind(want === 'off' ? 1 : 0, want === 'off' ? 1 : 0, now(), o.email).run();
    if ((want === 'off') !== !!o.heart_mail_off) await stepBack(env, want === 'off' ? 'mail_off' : 'mail_on', o.email, await dogsOf(env, o.email));
    return html(simplePage({ title: want === 'off' ? 'Emails are off' : 'Emails are on', noindex: true,
      bodyHtml: want === 'off'
        ? `<p>You won’t get our Sunday notes anymore. Your dogs stay on the wall, and their hearts keep counting.</p>${onForm(' quiet')}<p><a href="/wall">See the wall</a></p>`
        : '<p>You’ll get one short note on Sunday evenings, in weeks when your dogs get new hearts or new dogs join the wall. At most once a week.</p><p><a href="/wall">See the wall</a></p>' }));
  }
  return html(simplePage({ title: o.heart_mail_off ? 'Emails are off' : 'Turn these emails off?', noindex: true,
    bodyHtml: o.heart_mail_off
      ? `<p>You don’t get our Sunday notes now.</p>${onForm('')}<p><a href="/wall">See the wall</a></p>`
      : `<p>You’ll stop getting our Sunday notes about new hearts for your dogs and the week’s new dogs. Your dogs stay on the wall, and their hearts keep counting.</p><form method="post" action="${action}"><input type="hidden" name="set" value="off"><button type="submit" class="btn">Turn these emails off</button></form><p><a href="/wall">Keep them; see the wall.</a></p>` }));
}

// ---------------------------------------------------------------- email invites
// Up to five addresses per dedication, from the owner (session or the signed link in the "live" email),
// live entries only. Nothing about the invitee is stored: a salted hash in invite_sends and, if they ask,
// in suppressed. The copy is fixed; the owner cannot add a message.
async function sendInvites(env, request) {
  if (!ready(env)) return NOT_READY();
  const form = await request.formData().catch(() => null);
  if (!form) return bad('expected form data');
  const id = String(form.get('id') || '').replace(/[^a-z0-9]/g, '');
  const k = String(form.get('k') || '');
  const e = await env.DB.prepare('SELECT * FROM entries WHERE id = ?').bind(id).first();
  if (!e) return bad('not found', 404);
  let allowed = k && k === (await inviteKey(env, id));
  if (!allowed) {
    const sess = await requireSession(env, request);
    allowed = !!(sess && sess.email === e.owner_email);
  }
  if (!allowed) return bad('not allowed', 403);
  const back = `${site(env)}/d/${id}${k ? `?k=${k}` : ''}`;
  if (e.status !== 'live') return Response.redirect(`${back}${k ? '&' : '?'}msg=notlive`, 303);

  const raw = String(form.get('emails') || '');
  const wanted = [...new Set(raw.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(validEmail))].slice(0, MAX_INVITES);
  const sentBefore = (await env.DB.prepare('SELECT COUNT(*) AS n FROM invite_sends WHERE entry_id = ?').bind(id).first()).n;
  let left = Math.max(0, MAX_INVITES - sentBefore);
  let sent = 0, skipped = 0;
  for (const email of wanted) {
    if (left <= 0) { skipped++; continue; }
    if (email === e.owner_email) { skipped++; continue; }
    const hash = await inviteeHash(env, email);
    const dup = await env.DB.prepare('SELECT 1 FROM invite_sends WHERE entry_id = ? AND to_hash = ?').bind(id, hash).first();
    const sup = await env.DB.prepare('SELECT 1 FROM suppressed WHERE to_hash = ?').bind(hash).first();
    if (dup || sup) { skipped++; continue; }
    const unsub = `${site(env)}/u/${hash}?s=${await unsubSig(env, hash)}`;
    const r = await sendMail(env, { ...inviteMail(env, e, unsub), to: email, kind: 'invite', entry_id: id, logTo: `invitee:${hash.slice(0, 16)}` });
    if (r.status === 'failed') { skipped++; continue; }
    await env.DB.prepare('INSERT OR IGNORE INTO invite_sends (entry_id, to_hash, sent_at) VALUES (?,?,?)').bind(id, hash, now()).run();
    sent++; left--;
  }
  const wantsJson = (request.headers.get('accept') || '').includes('application/json');
  if (wantsJson) return json({ ok: true, sent, skipped, left });
  return Response.redirect(`${back}${k ? '&' : '?'}sent=${sent}&skipped=${skipped}`, 303);
}

function inviteMail(env, e, unsub) {
  const dog = e.dog_name;
  const page = `${site(env)}/i/${e.invite_code}?utm_source=invite&utm_medium=email&utm_campaign=ops-57`;
  const maker = `${site(env)}/?utm_source=invite&utm_medium=email&utm_campaign=ops-57`;
  const magnet = env.MAGNET_URL || 'https://www.brockalston.com';
  const addr = env.POSTAL_ADDRESS || 'Natchez Press LLC, Franklin, Tennessee';
  const text = `Someone you know made a dedication for their dog, ${dog}, on the Dedication Wall: the kind that opens a book, written for a dog.

See ${dog}’s page and leave a heart:
${page}

Make one for your own dog. Free, a minute, on your phone:
${maker}

Dog people who read: get Riverspook, a free novella from the world of Jetson’s Journey, when you join Brock Alston’s letters:
${magnet}

This one-time note was sent at the request of ${dog}’s person. We did not keep your address; we remember only not to write again if you ask:
${unsub}

${addr}`;
  const html = branded(env, `<p>Someone you know made a dedication for their dog, <strong>${h(dog)}</strong>, on the Dedication Wall: the kind that opens a book, written for a dog.</p>
<p><a href="${page}" style="display:inline-block;background:#1f2a44;color:#fff;text-decoration:none;padding:11px 18px;border-radius:999px">See ${h(dog)}’s page and leave a heart</a></p>
<p>Make one for your own dog. Free, a minute, on your phone: <a href="${maker}">${h(site(env).replace(/^https?:\/\//, ''))}</a></p>
<p>Dog people who read: get <em>Riverspook</em>, a free novella from the world of <em>Jetson’s Journey</em>, when you join Brock Alston’s letters: <a href="${magnet}">${h(magnet)}</a></p>
<p style="color:#6f665d;font-size:13px">This one-time note was sent at the request of ${h(dog)}’s person. We did not keep your address; we remember only not to write again if you ask: <a href="${unsub}">don’t email me again</a>.<br>${h(addr)}</p>`);
  return { subject: `A dedication for ${dog}`, text, html };
}

async function unsubscribe(env, request, hash, url) {
  hash = hash.replace(/[^a-f0-9]/g, '');
  const s = url.searchParams.get('s') || '';
  if (!hash || s !== (await unsubSig(env, hash))) return html(notFoundPage(), 404);
  const r = await env.DB.prepare('INSERT OR IGNORE INTO suppressed (to_hash, added_at) VALUES (?,?)').bind(hash, now()).run();
  if (r.meta?.changes) await stepBack(env, 'invite_off', null, null);
  return html(simplePage({ title: 'Done', bodyHtml: '<p>You won’t get another email from the Dedication Wall. We never had your address on file; now we also remember not to send.</p>', noindex: true }));
}

async function subscribeNewsletter(env, email) {
  if (!env.MAILERLITE_API_KEY || !env.MAILERLITE_GROUP_ID) return;
  try {
    const r = await fetch('https://connect.mailerlite.com/api/subscribers', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MAILERLITE_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email, groups: [env.MAILERLITE_GROUP_ID] }),
    });
    if (!r.ok) await sense(env, 'newsletter', `mailerlite ${r.status}: ${(await r.text().catch(() => '')).slice(0, 160)}`);
  } catch (e) { console.error('mailerlite', e); await sense(env, 'newsletter', String(e).slice(0, 200)); }
}

async function mine(env, request) {
  const sess = await requireSession(env, request);
  if (!sess) return bad('sign in first', 401);
  const { results } = await env.DB.prepare('SELECT id, dog_name, line, mode, status, hearts, invite_code, created_at, live_at FROM entries WHERE owner_email = ? AND status != \'removed\' ORDER BY created_at DESC').bind(sess.email).all();
  return json({ ok: true, email: sess.email, entries: results });
}

// Owner removal: the signed link from the "live" email (GET) or a signed-in POST.
// The "take it down" link in the owner's email is a GET: it shows a confirmation with one button, and the
// button posts. Mail scanners and link previews follow GETs, so a GET must never remove anything by itself.
async function removeConfirm(env, request) {
  const url = new URL(request.url);
  const id = (url.searchParams.get('id') || '').replace(/[^a-z0-9]/g, '');
  const key = url.searchParams.get('key') || '';
  if (!id || !key || key !== (await sha256(`${secret(env)}|remove|${id}`))) return html(notFoundPage(), 404);
  const e = await env.DB.prepare('SELECT dog_name, status FROM entries WHERE id = ?').bind(id).first();
  if (!e) return html(notFoundPage(), 404);
  if (e.status === 'removed') return html(simplePage({ title: 'Already down', bodyHtml: '<p>This dedication is already off the wall, and its photos are deleted. <a href="/">Make another any time.</a></p>', noindex: true }));
  const action = `/api/remove?id=${id}&key=${encodeURIComponent(key)}`;
  return html(simplePage({ title: `Take ${h(e.dog_name)}’s dedication down?`, bodyHtml: `<p>This removes ${h(e.dog_name)}’s page from the wall and deletes its photos right away. It can’t be undone, but you can always make a new one.</p><form method="post" action="${action}"><button type="submit" class="btn">Take it down</button></form><p><a href="/d/${id}">Keep it; go back to the page.</a></p>`, noindex: true }));
}

async function remove(env, request) {
  const url = new URL(request.url);
  const id = url.searchParams.get('id') || (await request.formData().catch(() => null))?.get('id');
  if (!id) return bad('id needed');
  const key = url.searchParams.get('key');
  let allowed = false;
  if (key && key === (await sha256(`${secret(env)}|remove|${id}`))) allowed = true;
  if (!allowed) {
    const sess = await requireSession(env, request);
    const e = await env.DB.prepare('SELECT owner_email FROM entries WHERE id = ?').bind(id).first();
    allowed = !!(sess && e && e.owner_email === sess.email);
  }
  if (!allowed) return bad('not allowed', 403);
  const e = await env.DB.prepare('SELECT * FROM entries WHERE id = ?').bind(id).first();
  if (e && e.status !== 'removed') {
    await env.DB.prepare('UPDATE entries SET status = \'removed\', removed_at = ? WHERE id = ?').bind(now(), id).run();
    await deletePhotos(env, e);
    await stepBack(env, 'dog_removed', e.owner_email, e.dog_name);
  }
  return html(simplePage({ title: 'Removed', bodyHtml: '<p>The dedication is off the wall, and its photos are deleted. <a href="/">Make another any time.</a></p>', noindex: true }));
}

// ---------------------------------------------------------------- Dog of the Week (or of the Day)
// 11/13: with eight dogs on the wall the daily pick came round about every eight days, and a morning
// notification that keeps showing the same dogs teaches people to ignore it, so Brock went weekly while
// the wall is small: a new dog each Monday (Central), the notification Monday mornings, the dog's person
// emailed that Monday. The admin switch (settings dotd_cadence) puts it back to daily. Every word people
// see about it comes from feature(), so the wall, the dog's page, the emails and the notifications agree.
// 11/29 (Brock): “can you make monthly as well”: a third choice, the Dog of the Month, new on the 1st.
function feature(cadence = 'weekly') {
  if (cadence === 'daily') return {
    period: 'day', weekly: false, name: 'Dog of the Day', current: 'today’s Dog of the Day', Current: 'Today’s Dog of the Day', span: 'day', when: 'today',
    meet: 'meet the Dog of the Day each morning', get: 'get the Dog of the Day each morning at 9, your time',
    tellHead: 'New: the Dog of the Day on your phone.', tellBody: 'Each morning at 9, your time, one notification with that day’s dog.',
    welcome: 'Each morning at 9, your time: the Dog of the Day. One notification a day, nothing else.',
    starts: 'new each day', thisLabel: 'Today', nextLabel: 'Tomorrow', pushWhen: 'morning', pushTitle: (n) => `Today’s Dog of the Day: ${n}`,
  };
  if (cadence === 'monthly') return {
    period: 'month', weekly: false, name: 'Dog of the Month', current: 'this month’s Dog of the Month', Current: 'This month’s Dog of the Month', span: 'month', when: 'this month',
    meet: 'meet the Dog of the Month on the first of each month', get: 'get the Dog of the Month on the first of each month at 9, your time',
    tellHead: 'New: the Dog of the Month on your phone.', tellBody: 'On the first of each month at 9, your time, one notification with that month’s dog.',
    welcome: 'On the first of each month at 9, your time: the Dog of the Month. One notification a month, nothing else.',
    starts: 'new on the 1st', thisLabel: 'This month', nextLabel: 'Next month', pushWhen: 'first-of-the-month', pushTitle: (n) => `Dog of the Month: ${n}`,
  };
  return {
    period: 'week', weekly: true, name: 'Dog of the Week', current: 'this week’s Dog of the Week', Current: 'This week’s Dog of the Week', span: 'week', when: 'this week',
    meet: 'meet the Dog of the Week every Monday', get: 'get the Dog of the Week every Monday at 9, your time',
    tellHead: 'New: the Dog of the Week on your phone.', tellBody: 'Every Monday at 9, your time, one notification with that week’s dog.',
    welcome: 'Every Monday at 9, your time: the Dog of the Week. One notification a week, nothing else.',
    starts: 'new each Monday', thisLabel: 'This week', nextLabel: 'Next Monday', pushWhen: 'Monday-morning', pushTitle: (n) => `Dog of the Week: ${n}`,
  };
}
const dayAdd = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekday = (day) => new Date(Date.parse(`${day}T12:00:00Z`)).getUTCDay(); // 0 Sunday, 1 Monday …
const weekStart = (day) => dayAdd(day, -((weekday(day) + 6) % 7));            // that week's Monday
const monthStart = (day) => `${day.slice(0, 8)}01`;
const periodStart = (cadence, day) => (cadence === 'daily' ? day : cadence === 'monthly' ? monthStart(day) : weekStart(day));
// The first day of the period after the one holding `day`, and whether `day` is a period's first day.
const nextPeriodStart = (cadence, day) => (cadence === 'daily' ? dayAdd(day, 1)
  : cadence === 'monthly' ? monthStart(dayAdd(monthStart(day), 31)) : dayAdd(weekStart(day), 7));
const periodBegins = (cadence, day) => periodStart(cadence, day) === day;

// One dog per period (a Central day, or a week starting Monday), kept in dotd_log under the period's first
// day so the wall, the dog's page, the email and the notification all agree. Brock's admin override
// (settings dog_of_the_day) wins while it's set. Otherwise a rotation: dogs that have never had a turn go
// first, in the order they joined the wall; once every dog has had one, the dog whose last turn is longest
// ago. Main-wall dogs only (In Memory has none); never a test entry. If the dog comes down, the next in
// line takes the rest of the period. A week that began daily keeps the dog already picked most recently.
const DOTD_COLS = 'e.id, e.dog_name, e.line, e.mode, e.card_key, e.owner_email, e.invite_code, e.hearts';
async function nextInLine(env, day) {
  return env.DB.prepare(`SELECT e.id FROM entries e
    LEFT JOIN (SELECT entry_id, MAX(day) AS last FROM dotd_log WHERE day < ? GROUP BY entry_id) l ON l.entry_id = e.id
    WHERE e.status = 'live' AND e.is_test = 0 AND e.mode = 'for' AND e.live_at IS NOT NULL
    ORDER BY (l.last IS NOT NULL), l.last, e.live_at LIMIT 1`).bind(day).first();
}
async function dogOfTheDay(env, day = centralDay()) {
  const s = await settings(env);
  const key = periodStart(s.dotdCadence, day);
  if (s.dogOfTheDay) {
    const e = await env.DB.prepare(`SELECT ${DOTD_COLS} FROM entries e WHERE e.id = ? AND e.status = 'live'`).bind(s.dogOfTheDay).first();
    if (e) {
      await env.DB.prepare('INSERT INTO dotd_log (day, entry_id, picked_at) VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET entry_id = excluded.entry_id WHERE dotd_log.entry_id != excluded.entry_id AND dotd_log.mailed_at IS NULL')
        .bind(key, e.id, now()).run();
      return e;
    }
  }
  const have = await env.DB.prepare(`SELECT ${DOTD_COLS} FROM dotd_log d JOIN entries e ON e.id = d.entry_id WHERE d.day >= ? AND d.day <= ? AND e.status = 'live' ORDER BY d.day DESC LIMIT 1`).bind(key, day).first();
  if (have) return have;
  const pick = await nextInLine(env, key);
  if (!pick) return null;
  await env.DB.prepare('INSERT INTO dotd_log (day, entry_id, picked_at) VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET entry_id = excluded.entry_id, picked_at = excluded.picked_at')
    .bind(key, pick.id, now()).run();
  return env.DB.prepare(`SELECT ${DOTD_COLS} FROM entries e WHERE e.id = ?`).bind(pick.id).first();
}
const centralTomorrow = (ts = Date.now()) => centralDay(ts + 26 * 3600 * 1000 - centralHour(ts) * 3600 * 1000);

// 11/29 (Brock): the featured dog is chosen by name, with “Automatic” first and the default, and entry ids
// stay behind the scenes, on /admin and in Nat alike. One picture of it serves both: the mode, the dog
// Brock chose (if any), this period's dog and the next one, each with its card, and every dog he can choose.
// While a dog is chosen it is also the next one; “Automatic” goes back to taking turns from the next period.
async function featuredState(env) {
  const s = await settings(env);
  const f = feature(s.dotdCadence);
  const { results } = await env.DB.prepare(`SELECT id, dog_name, mode, card_key, live_at FROM entries
    WHERE status = 'live' AND is_test = 0 ORDER BY dog_name COLLATE NOCASE, live_at`).all();
  const card = (e) => `${site(env)}/p/${e.id}/card.jpg${picV(e.card_key) ? `?v=${picV(e.card_key)}` : ''}`;
  const dog = (e) => (e ? { id: e.id, name: e.dog_name, in_memory: e.mode === 'in_memory', card: card(e) } : null);
  const centralDate = (ts) => new Date(ts * 1000).toLocaleDateString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric' });
  const dup = new Set(results.map((e) => e.dog_name.toLowerCase()).filter((n, i, a) => a.indexOf(n) !== i));
  const choices = results.map((e) => ({ ...dog(e),
    label: `${e.dog_name}${e.mode === 'in_memory' ? ' (In Memory)' : ''}${dup.has(e.dog_name.toLowerCase()) ? ` · posted ${centralDate(e.live_at)}` : ''}` }));
  const chosen = s.dogOfTheDay ? results.find((e) => e.id === s.dogOfTheDay) : null;
  const day = centralDay();
  const current = await dogOfTheDay(env, day);
  const nextStart = nextPeriodStart(s.dotdCadence, day);
  const nextRow = chosen || (await (async () => {
    const n = await nextInLine(env, nextStart);
    return n ? env.DB.prepare('SELECT id, dog_name, mode, card_key FROM entries WHERE id = ?').bind(n.id).first() : null;
  })());
  return {
    mode: s.dotdCadence, name: f.name,
    automatic: !chosen,
    chosen: dog(chosen),
    chosen_gone: !!(s.dogOfTheDay && !chosen), // a chosen dog that has since left the wall: it's automatic again
    current: current ? { ...dog(current), since: periodStart(s.dotdCadence, day) } : null,
    next: nextRow ? { ...dog(nextRow), from: nextStart } : null,
    choices,
  };
}
async function setFeatured(env, b) {
  const stmts = [];
  const put = (k, v) => env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').bind(k, v, now());
  if ('mode' in b) {
    if (!['weekly', 'daily', 'monthly'].includes(String(b.mode))) return 'mode is weekly, daily or monthly';
    stmts.push(put('dotd_cadence', String(b.mode)));
  }
  if ('choose' in b) {
    const id = b.choose ? String(b.choose) : '';
    if (id && !(await env.DB.prepare('SELECT 1 FROM entries WHERE id = ? AND status = \'live\' AND is_test = 0').bind(id).first())) return 'that dog isn’t on the wall';
    stmts.push(put('dog_of_the_day', id));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return null;
}

// ---------------------------------------------------------------- the morning: the featured dog goes out
// On the first morning of its period (Monday, when weekly) the dog's person gets one email at the 9 or
// 10 a.m. Central tick (the dog's picture and a one-tap share). Phones get their notification that morning
// at 9 a.m. their own time (11/13: people could be anywhere), so
// every tick checks which time zones have just reached 9, with 10 as the retry. Whatever is Dog of the Day
// on the wall at that moment is the one they hear about. Each send is claimed first, so a repeated tick
// never sends twice; a deploy after 11 starts the next morning.
const MORNING = [9, 11];        // local hours: from, up to (not including)
const HOME_TZ = 'America/Chicago';
const PUSH_PER_TICK = 30;       // phones per tick, well inside a Worker's outbound-request allowance
const DOTD_MAIL_GAP = 27 * 86400; // a dog's person hears it at most once a month (27 days, so February's 1st still counts)

async function morning(env, ts = Date.now()) {
  const out = { mail: null, push: null };
  const hour = centralHour(ts);
  if (hour >= MORNING[0] && hour < MORNING[1]) {
    const day = centralDay(ts);
    const cad = (await settings(env)).dotdCadence;
    const f = feature(cad);
    const e = await dogOfTheDay(env, day);
    if (e && periodBegins(cad, day)) {
      Object.assign(out, { day, dog: e.dog_name });
      const claim = await env.DB.prepare('UPDATE dotd_log SET mailed_at = ? WHERE day = ? AND mailed_at IS NULL').bind(now(), day).run();
      if (claim.meta.changes) out.mail = await dotdOwnerMail(env, e, day, f);
    }
  }
  out.push = await pushMorning(env, ts);
  return out;
}

async function ownerMailKey(env, email, have) {
  if (have) return have;
  const key = (await sha256(`${secret(env)}|hearts|${email}`)).slice(0, 32);
  await env.DB.prepare('UPDATE owners SET mail_key = ? WHERE email = ?').bind(key, email).run();
  return key;
}

async function dotdOwnerMail(env, e, day, f = feature()) {
  const o = await env.DB.prepare('SELECT email, heart_mail_off, mail_key FROM owners WHERE email = ?').bind(e.owner_email).first();
  if (!o || o.heart_mail_off) return 'off';
  const recent = await env.DB.prepare('SELECT 1 FROM notices WHERE kind = \'dotd\' AND entry_id = ? AND sent_at > ? AND status != \'failed\'').bind(e.id, now() - DOTD_MAIL_GAP).first();
  if (recent) return 'told this month';
  const key = await ownerMailKey(env, o.email, o.mail_key);
  const m = await dotdMailBody(env, e, key, f);
  const r = await sendMail(env, { to: o.email, kind: 'dotd', entry_id: e.id, subject: m.subject, text: m.text, html: m.html,
    headers: { 'List-Unsubscribe': `<${m.off}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
  // It is this person's one email for the day; their hearts wait for Sunday's note.
  if (r.status !== 'failed') await env.DB.prepare('UPDATE owners SET heart_mail_day = ? WHERE email = ?').bind(day, o.email).run();
  return devMode(env) ? { status: r.status, to: o.email, subject: m.subject, text: m.text, html: m.html } : r.status;
}

async function dotdMailBody(env, e, key, f = feature()) {
  const s = site(env), dog = e.dog_name;
  const utm = (src, medium = 'email') => `utm_source=${src}&utm_medium=${medium}&utm_campaign=ops-57`;
  const share = `${s}/d/${e.id}?k=${await inviteKey(env, e.id)}&${utm('dotd-email')}#share`;
  const fb = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(`${s}/i/${e.invite_code}?${utm('dotd-facebook', 'social')}`)}`;
  const card = `${s}/p/${e.id}/card.jpg${picV(e.card_key) ? `?v=${picV(e.card_key)}` : ''}`;
  const off = `${s}/api/hearts?k=${key}`;
  const addr = env.POSTAL_ADDRESS || 'Natchez Press LLC, Franklin, Tennessee';
  const btn = (href, label) => `<a href="${href}" style="display:inline-block;background:#1f2a44;color:#fff;text-decoration:none;padding:11px 18px;border-radius:999px">${label}</a>`;
  const subject = `${dog} is ${f.current}`;
  const text = `${dog} is ${f.current} on the Dedication Wall. Everyone who opens the wall ${f.when} sees ${dog} first.

Share ${dog}’s ${f.span}. This opens ${dog}’s page, where the Share button sends the picture straight to Facebook, Instagram or a text:
${share}

Or post the link on Facebook:
${fb}

Rather not get these? Turn these emails off:
${off}
${dog} stays on the wall either way.

${addr}`;
  const html = branded(env, `<p><strong>${h(dog)}</strong> is ${f.current} on the Dedication Wall. Everyone who opens the wall ${f.when} sees ${h(dog)} first.</p>
<p><a href="${share}" style="text-decoration:none"><img src="${card}" width="280" alt="${h(dog)}’s dedication" style="display:block;width:280px;max-width:100%;height:auto;border:0;border-radius:14px"></a></p>
<p>${btn(share, `Share ${h(dog)}’s ${f.span}`)}</p>
<p style="font-size:15px">The button opens ${h(dog)}’s page; tap Share there and the picture goes straight to Facebook, Instagram or a text. Or <a href="${fb}">post the link on Facebook</a>.</p>
<p style="color:#6f665d;font-size:13px">Rather not get these? <a href="${off}">Turn these emails off</a>. ${h(dog)} stays on the wall either way.<br>${h(addr)}</p>`);
  return { subject, text, html, off };
}

// ---------------------------------------------------------------- morning notes (web push)
// Phones that asked for the featured dog (Monday mornings when weekly). iPhones can only ask from the home-screen app;
// Android can ask in the browser too. The site's push key pair is made on first use and kept in settings,
// so there is nothing to set up. Only the big push services are accepted as addresses, so nobody can point
// the Worker at some other server. A phone the push service says is gone (404/410) is dropped; five
// failures in a row drop one too.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;
async function vapid(env) {
  const read = async () => {
    const { results } = await env.DB.prepare('SELECT key, value FROM settings WHERE key IN (\'vapid_public\', \'vapid_private\')').all();
    const m = Object.fromEntries(results.map((r) => [r.key, r.value]));
    return m.vapid_public && m.vapid_private ? { publicKey: m.vapid_public, privateJwk: m.vapid_private } : null;
  };
  const have = await read();
  if (have) return have;
  const k = await newVapidKeys();
  const put = 'INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?,?,?)';
  await env.DB.batch([env.DB.prepare(put).bind('vapid_public', k.publicKey, now()), env.DB.prepare(put).bind('vapid_private', k.privateJwk, now())]);
  return read();
}
const pushSubject = (env) => `mailto:${env.CONTACT_EMAIL || 'admin@brockalston.com'}`;

// One phone. Returns the status; keeps the table tidy as it goes.
async function pushOne(env, sub, payload, v) {
  let status;
  if (devMode(env)) {
    await encryptPush({ p256dh: sub.p256dh, auth: sub.auth, payload: JSON.stringify(payload) }); // exercise the crypto, send nothing
    status = 'dev';
  } else {
    try { status = await sendPush(sub, payload, v, pushSubject(env)); } catch (err) { status = 0; console.error('push', String(err).slice(0, 120)); }
  }
  if (status === 404 || status === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(sub.endpoint).run();
  else if (status === 'dev' || (status >= 200 && status < 300)) await env.DB.prepare('UPDATE push_subs SET last_ok_at = ?, fails = 0 WHERE endpoint = ?').bind(now(), sub.endpoint).run();
  else {
    await env.DB.prepare('UPDATE push_subs SET fails = fails + 1 WHERE endpoint = ?').bind(sub.endpoint).run();
    await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ? AND fails >= 5').bind(sub.endpoint).run();
  }
  return status;
}

async function pushMorning(env, ts) {
  // Which phones' time zones are at 9 (or 10) right now? Phones that never told us count as Central.
  // Weekly, only the ones where it is Monday; monthly, only where it is the 1st.
  const cad = (await settings(env)).dotdCadence;
  const f = feature(cad);
  const { results: zones } = await env.DB.prepare('SELECT DISTINCT COALESCE(tz, ?) AS tz FROM push_subs').bind(HOME_TZ).all();
  const due = [];
  for (const z of zones) {
    const tz = validZone(z.tz) || HOME_TZ;
    const hour = centralHour(ts, tz);
    const day = centralDay(ts, tz);
    if (hour >= MORNING[0] && hour < MORNING[1] && periodBegins(cad, day)) due.push({ tz: z.tz, day });
  }
  if (!due.length) return { sent: 0 };
  const e = await dogOfTheDay(env, centralDay(ts));
  if (!e) return { sent: 0 };
  const subs = [];
  for (const z of due) {
    if (subs.length >= PUSH_PER_TICK) break;
    const { results } = await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subs WHERE COALESCE(tz, ?) = ? AND (last_day IS NULL OR last_day != ?) LIMIT ?')
      .bind(HOME_TZ, z.tz, z.day, PUSH_PER_TICK - subs.length).all();
    for (const r of results) subs.push({ ...r, day: z.day });
  }
  if (!subs.length) return { sent: 0 };
  // Claim the batch first: a phone gets at most one try a morning (its own morning).
  await env.DB.batch(subs.map((x) => env.DB.prepare('UPDATE push_subs SET last_day = ? WHERE endpoint = ?').bind(x.day, x.endpoint)));
  const v = await vapid(env);
  const line = e.line.length > 110 ? `${e.line.slice(0, 107).trimEnd()}…` : e.line;
  const payload = {
    title: f.pushTitle(e.dog_name), body: line, tag: 'dotd',
    url: `/d/${e.id}?utm_source=push&utm_medium=push&utm_campaign=ops-57`,
    image: `${site(env)}/p/${e.id}/card.jpg${picV(e.card_key) ? `?v=${picV(e.card_key)}` : ''}`,
  };
  const tally = {};
  for (const x of subs) { const st = await pushOne(env, x, payload, v); tally[st] = (tally[st] || 0) + 1; }
  return { sent: subs.length, dog: e.dog_name, zones: due.map((z) => z.tz), tally };
}

async function pushKey(env) {
  const v = await vapid(env);
  return json({ ok: true, key: v.publicKey });
}

async function pushSubscribe(env, request, ctx) {
  const b = await request.json().catch(() => ({}));
  const endpoint = String(b.endpoint || ''), p256dh = String(b.keys?.p256dh || ''), auth = String(b.keys?.auth || '');
  const tz = validZone(b.tz);
  let u = null;
  try { u = new URL(endpoint); } catch { /* not a URL */ }
  if (!u || u.protocol !== 'https:' || !PUSH_HOSTS.test(u.hostname) || endpoint.length > 1000) return bad('not a push service address');
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) return bad('push keys needed');
  const known = await env.DB.prepare('SELECT 1 FROM push_subs WHERE endpoint = ?').bind(endpoint).first();
  if (!known && (await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs').first()).n >= 20000) return bad('full', 503);
  await env.DB.prepare('INSERT INTO push_subs (endpoint, p256dh, auth, created_at, ua, tz) VALUES (?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, fails = 0, tz = COALESCE(excluded.tz, push_subs.tz)')
    .bind(endpoint, p256dh, auth, now(), uaFamily(request.headers.get('user-agent') || ''), tz).run();
  // A brand-new phone gets a hello right away, so the person sees it works.
  if (!known && b.welcome) {
    ctx.waitUntil((async () => {
      const v = await vapid(env);
      const f = feature((await settings(env)).dotdCadence);
      await pushOne(env, { endpoint, p256dh, auth }, { title: 'You’re set', body: f.welcome, tag: 'welcome', url: '/wall?utm_source=push&utm_medium=push&utm_campaign=ops-57' }, v);
    })().catch((err) => console.error('push welcome', err)));
  }
  return json({ ok: true, new: !known });
}

async function pushUnsubscribe(env, request) {
  const b = await request.json().catch(() => ({}));
  const r = await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(String(b.endpoint || '')).run();
  if (r.meta?.changes) await stepBack(env, 'push_off', null, null);
  return json({ ok: true });
}

// ---------------------------------------------------------------- the wall
async function wall(env, request, memory) {
  const mode = memory ? 'in_memory' : 'for';
  const { results } = await env.DB.prepare('SELECT id, dog_name, line, hearts, card_key FROM entries WHERE status = \'live\' AND mode = ? AND is_test = 0 ORDER BY live_at DESC LIMIT 200').bind(mode).all();
  const dotd = memory ? null : await dogOfTheDay(env);
  const f = feature((await settings(env)).dotdCadence);
  return html(wallPage({ entries: results, dotd, memory, site: site(env), feature: f }), 200, { 'cache-control': 'public, max-age=60' });
}

async function dog(env, request, id) {
  id = id.replace(/[^a-z0-9]/g, '');
  const url = new URL(request.url);
  const e = await env.DB.prepare('SELECT * FROM entries WHERE id = ?').bind(id).first();
  if (!e) return html(notFoundPage(), 404);
  // The owner may see a pending page (to check it); everyone else only a live one.
  const k = url.searchParams.get('k') || '';
  let owner = k && k === (await inviteKey(env, id));
  if (!owner) { const sess = await requireSession(env, request); owner = !!(sess && sess.email === e.owner_email); }
  if (e.status !== 'live' && !(owner && e.status === 'pending')) return html(notFoundPage(), 404);
  const vh = await visitorHash(request, secret(env));
  const hearted = !!(await env.DB.prepare('SELECT 1 FROM hearts WHERE entry_id = ? AND visitor_hash = ? AND day = ?').bind(id, vh, centralDay()).first());
  let invite = null;
  if (owner) {
    const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM invite_sends WHERE entry_id = ?').bind(id).first()).n;
    invite = { key: k || (await inviteKey(env, id)), left: Math.max(0, MAX_INVITES - n), max: MAX_INVITES,
      sent: url.searchParams.get('sent'), skipped: url.searchParams.get('skipped'), msg: url.searchParams.get('msg'), pending: e.status === 'pending' };
  }
  const headers = owner ? { 'cache-control': 'no-store' } : { 'cache-control': 'public, max-age=60' };
  const today = e.status === 'live' && e.mode === 'for' ? await dogOfTheDay(env) : null;
  const f = feature((await settings(env)).dotdCadence);
  return html(dogPage({ e, site: site(env), hearted, owner: invite, dotd: today?.id === e.id, feature: f }), 200, headers);
}

async function photo(env, request, rest) {
  // A photo parked for the cutout: served once to Cloudflare's image pipeline, never cached.
  const tmp = /^tmp\/([a-f0-9]{32})\.jpg$/.exec(rest);
  if (tmp) {
    const obj = await env.PHOTOS.get(`tmp/cut/${tmp[1]}.jpg`);
    if (!obj) return new Response('not found', { status: 404 });
    return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType || 'image/jpeg', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  }
  // 12/10 (PageSpeed step from 12/8): besides the full-size JPEGs, phone-size WebP copies of the card (360 and
  // 640 wide, for the wall's grid) and the story (760 and 1330 wide, for a dog's page); the page's srcset lets
  // each phone take the one it needs. Only the sizes in PIC_SIZES, so a stranger can't spend the Images
  // allowance on sizes of their own. See smallPic below.
  const m = /^([a-z0-9]+)\/(story|feed|card)(-\d+)?\.(jpg|webp)$/.exec(rest);
  if (!m) return new Response('not found', { status: 404 });
  const sized = m[3] ? `${m[2]}${m[3]}.${m[4]}` : null;
  if (sized ? !PIC_SIZES[sized] : m[4] !== 'jpg') return new Response('not found', { status: 404 });
  const e = await env.DB.prepare('SELECT status, owner_email, story_key, feed_key, card_key FROM entries WHERE id = ?').bind(m[1]).first();
  if (!e) return new Response('not found', { status: 404 });
  const url = new URL(request.url);
  const notLive = e.status !== 'live';
  if (notLive) {
    // The owner may preview a pending entry's images (signed key or session), and the admin may see any
    // entry's, so a post held by the screener can be judged before deciding (11/12: the queue showed no
    // picture until the post was published). Nobody else.
    const k = url.searchParams.get('k') || '';
    let allowed = e.status === 'pending' && k && k === (await inviteKey(env, m[1]));
    if (!allowed && e.status === 'pending') { const sess = await requireSession(env, request); allowed = !!(sess && sess.email === e.owner_email); }
    if (!allowed && e.status !== 'removed') allowed = await adminAuth(env, request, url);
    if (!allowed) return new Response('not found', { status: 404 });
  }
  const key = { story: e.story_key, feed: e.feed_key, card: e.card_key }[m[2]];
  // A picture that isn't on the wall is never kept by a shared cache. A live one asked for at its current
  // version (?v= matches the key, or neither has one) never changes at that address, since a replaced picture
  // gets a new key and so a new ?v=, and browsers may keep it for a year. An old ?v= gets a day.
  const current = (url.searchParams.get('v') || '') === picV(key);
  const keep = notLive ? 'private, no-store' : current ? 'public, max-age=31536000, immutable' : 'public, max-age=86400';
  if (sized && !notLive) {
    const small = await smallPic(env, url, m[1], m[2], key, PIC_SIZES[sized]);
    if (small) return new Response(small.body, { headers: { 'content-type': 'image/webp', 'cache-control': keep, ...(small.etag ? { etag: small.etag } : {}) } });
  }
  // The full-size JPEG: asked for, or standing in for a small copy that couldn't be made (a pending post, or
  // a preview or local copy, where Cloudflare's image service doesn't run). The stand-in keeps an hour, so the
  // small copy takes over once it can be made.
  const obj = await env.PHOTOS.get(key);
  if (!obj) return new Response('not found', { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('cache-control', sized && !notLive ? 'public, max-age=3600' : keep);
  if (notLive) headers.set('x-robots-tag', 'noindex');
  return new Response(obj.body, { headers });
}

const PIC_SIZES = { 'card-360.webp': 360, 'card-640.webp': 640, 'story-760.webp': 760, 'story-1330.webp': 1330 };
// WebP quality for the small copies. 12/10: 80 made Jetson's gold-leaf story 286 KB at 760 wide; 60 looks the
// same side by side at twice the size and is a quarter to a half smaller (Charlie Hof's 79 KB → 44 KB).
const PIC_Q = 60;
// Where a picture's small copy is kept in R2: beside the original, named after it and the quality, so a
// replaced picture (new key) or a new quality gets a new copy, and deleting the originals deletes these too.
const smallKey = (key, width) => `${key}.w${width}q${PIC_Q}.webp`;
const oldSmallKey = (key, width) => `${key}.w${width}.webp`; // #80/#81's copies at quality 80
const smallKeys = (e) => Object.entries(PIC_SIZES).flatMap(([name, w]) => { const k = name.startsWith('card') ? e.card_key : e.story_key; return k ? [smallKey(k, w), oldSmallKey(k, w)] : []; });

// The small copy: from R2 if it has been made, otherwise made once now by Cloudflare's image service from the
// full-size JPEG (one transformation per picture, kept, so the monthly allowance is barely touched) and kept.
// Returns null when it can't be made, and the caller serves the JPEG instead.
async function smallPic(env, url, id, kind, key, width) {
  const sk = smallKey(key, width);
  const have = await env.PHOTOS.get(sk);
  if (have) return { body: have.body, etag: have.httpEtag };
  try {
    const v = picV(key);
    const src = `${url.origin}/p/${id}/${kind}.jpg${v ? `?v=${v}` : ''}`;
    const r = await fetch(src, { cf: { image: { width, fit: 'scale-down', format: 'webp', quality: PIC_Q, metadata: 'none' } } });
    if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image/webp')) return null;
    const buf = await r.arrayBuffer();
    await env.PHOTOS.put(sk, buf, { httpMetadata: { contentType: 'image/webp' } });
    await env.PHOTOS.delete(oldSmallKey(key, width)).catch(() => {});
    return { body: buf };
  } catch (err) {
    console.error('small picture', id, kind, err);
    return null;
  }
}

async function heart(env, request) {
  const form = await request.formData().catch(() => null);
  const id = String(form?.get('entry_id') || '').replace(/[^a-z0-9]/g, '');
  if (!id) return bad('entry_id needed');
  const e = await env.DB.prepare('SELECT status FROM entries WHERE id = ?').bind(id).first();
  if (!e || e.status !== 'live') return bad('not found', 404);
  const vh = await visitorHash(request, secret(env));
  const r = await env.DB.prepare('INSERT OR IGNORE INTO hearts (entry_id, visitor_hash, day) VALUES (?,?,?)').bind(id, vh, centralDay()).run();
  if (r.meta.changes) await env.DB.prepare('UPDATE entries SET hearts = hearts + 1 WHERE id = ?').bind(id).run();
  const wantsJson = (request.headers.get('accept') || '').includes('application/json');
  if (wantsJson) {
    const n = (await env.DB.prepare('SELECT hearts FROM entries WHERE id = ?').bind(id).first()).hearts;
    return json({ ok: true, hearts: n, counted: !!r.meta.changes });
  }
  // A fresh address, so the phone doesn't show its saved (un-hearted) copy of the page from a minute ago.
  return Response.redirect(`${site(env)}/d/${id}?hearted=1`, 303);
}

// ---------------------------------------------------------------- word help
// JSON { mode, name, about } → { ok, lines: [...] }. Nothing typed is stored. Two caps keep the bill
// bounded: per visitor per Central day, and for everyone per day.
const SUGGEST_PER_VISITOR = 12;
const SUGGEST_PER_DAY = 600;
async function suggest(env, request) {
  if (!env.ANTHROPIC_API_KEY) return bad('word help is not on', 503);
  const body = await request.json().catch(() => ({}));
  const mode = body.mode === 'inMemory' || body.mode === 'in_memory' ? 'in_memory' : 'for';
  const name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const about = String(body.about || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (about.length < 3) return bad('say a little about your dog');
  const vh = await visitorHash(request, secret(env));
  const day = centralDay();
  const mine = await env.DB.prepare('SELECT n FROM suggest_uses WHERE visitor = ? AND day = ?').bind(vh, day).first();
  if ((mine?.n || 0) >= SUGGEST_PER_VISITOR) { await sense(env, 'cap', 'word help: one visitor at the daily limit', { visitor: vh }); return bad('that’s plenty for today; try a line of your own', 429); }
  const all = await env.DB.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM suggest_uses WHERE day = ?').bind(day).first();
  if ((all?.n || 0) >= SUGGEST_PER_DAY) { await sense(env, 'cap', 'word help: the whole site at the daily limit'); return bad('word help is resting for today', 429); }
  await env.DB.prepare('INSERT INTO suggest_uses (visitor, day, n) VALUES (?,?,1) ON CONFLICT(visitor, day) DO UPDATE SET n = n + 1').bind(vh, day).run();
  const r = await suggestLines(env, { mode, name, about });
  if (!r.ok) { console.error('suggest', r.error); await sense(env, 'words', r.error, { visitor: vh, ua: request.headers.get('user-agent'), email: await whoIs(env, request) }); return bad('no lines just now', 503); }
  return json({ ok: true, lines: r.lines });
}

// ---------------------------------------------------------------- photo cutout
// multipart { photo } (JPEG/PNG, ≤ 6 MB; the maker downsizes first) → PNG with a transparent background.
// The photo is parked in R2 for the seconds Cloudflare Images needs to fetch it, then deleted. Nothing is
// kept; the table only counts uses. Needs Image Transformations enabled on the zone.
const CUTOUT_PER_VISITOR = 8;
const CUTOUT_PER_DAY = 300;
const MAX_CUTOUT_IN = 6 * 1024 * 1024;
async function cutout(env, request, ctx) {
  const form = await request.formData().catch(() => null);
  const f = form && form.get('photo');
  if (!(f instanceof File)) return bad('expected a photo');
  if (f.size > MAX_CUTOUT_IN) return bad('photo is too large', 413);
  if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return bad('photo must be a JPEG, PNG or WebP');
  const vh = await visitorHash(request, secret(env));
  const day = centralDay();
  const mine = await env.DB.prepare('SELECT n FROM cutout_uses WHERE visitor = ? AND day = ?').bind(vh, day).first();
  if ((mine?.n || 0) >= CUTOUT_PER_VISITOR) { ctx.waitUntil(sense(env, 'cap', 'cutout: one visitor at the daily limit', { visitor: vh })); return bad('that’s plenty of cutouts for today', 429); }
  const all = await env.DB.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM cutout_uses WHERE day = ?').bind(day).first();
  if ((all?.n || 0) >= CUTOUT_PER_DAY) { ctx.waitUntil(sense(env, 'cap', 'cutout: the whole site at the daily limit')); return bad('the cutout is resting for today', 429); }
  await env.DB.prepare('INSERT INTO cutout_uses (visitor, day, n) VALUES (?,?,1) ON CONFLICT(visitor, day) DO UPDATE SET n = n + 1').bind(vh, day).run();

  const id = tokenHex(16);
  const key = `tmp/cut/${id}.jpg`;
  await env.PHOTOS.put(key, f.stream(), { httpMetadata: { contentType: f.type } });
  const cleanup = () => env.PHOTOS.delete(key).catch(() => {});
  try {
    const r = await fetch(`${site(env)}/p/tmp/${id}.jpg`, {
      cf: { image: { segment: 'foreground', format: 'png', width: 1600, height: 1600, fit: 'scale-down', metadata: 'none' } },
    });
    const ct = r.headers.get('content-type') || '';
    const resized = r.headers.get('cf-resized') || '';
    if (!r.ok || !ct.startsWith('image/png')) {
      console.error('cutout', r.status, ct, resized);
      ctx.waitUntil(cleanup());
      ctx.waitUntil(sense(env, 'cutout', `images ${r.status} ${ct} ${resized}`.trim(), { visitor: vh, ua: request.headers.get('user-agent'), email: await whoIs(env, request) }));
      return bad('cutout is not available right now', 503);
    }
    const png = await r.arrayBuffer();
    ctx.waitUntil(cleanup());
    return new Response(png, { headers: { 'content-type': 'image/png', 'cache-control': 'no-store' } });
  } catch (e) {
    console.error('cutout', String(e).slice(0, 200));
    ctx.waitUntil(cleanup());
    ctx.waitUntil(sense(env, 'cutout', String(e).slice(0, 200), { visitor: vh, ua: request.headers.get('user-agent'), email: await whoIs(env, request) }));
    return bad('cutout is not available right now', 503);
  }
}

// Who's signed in on this request, if anyone: kept with a failure so the admin page can say whether they got
// through afterwards (11/16). Swept with the failures after 30 days.
async function whoIs(env, request) {
  try { return (await readSession(secret(env), request.headers.get('cookie')))?.email || null; } catch { return null; }
}

// ---------------------------------------------------------------- the page's own errors
// POST /api/log {detail, step}: a JavaScript error or a dead call, reported by the maker. Five per
// visitor a day; kept: the message, the step, the browser family and, if they're signed in, their email.
async function pageError(env, request, ctx) {
  const body = await request.json().catch(() => ({}));
  const detail = String(body.detail || '').replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!detail) return bad('nothing to log');
  // Pages opened before 11/11 still send the browser's blanked “Script error. @ :0” (someone else's script).
  if (/^Script error\.?\s*@\s*:0$/i.test(detail)) return json({ ok: true, kept: false });
  // Microsoft's email link scanner (Outlook Safe Links) opens links in emails to check them, in a
  // headless browser that throws its own “Object Not Found Matching Id:N, MethodName:update…”. Not a
  // person, nothing of ours (11/19: nine at 10:05 a.m. from one “Windows PC, Chrome”).
  if (/Object Not Found Matching Id:\d+/i.test(detail)) return json({ ok: true, kept: false });
  const step = String(body.step || '').slice(0, 40);
  const vh = await visitorHash(request, secret(env));
  const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM failures WHERE kind = \'page\' AND visitor = ? AND at > ?').bind(vh, now() - 86400).first())?.n || 0;
  if (n >= 5) return json({ ok: true, kept: false });
  ctx.waitUntil(sense(env, 'page', `${step ? `[${step}] ` : ''}${detail}`, { visitor: vh, ua: request.headers.get('user-agent'), email: await whoIs(env, request) }));
  return json({ ok: true, kept: true });
}

async function invite(env, request, code) {
  code = code.replace(/[^a-z0-9]/g, '');
  const inv = await env.DB.prepare('SELECT entry_id FROM invites WHERE code = ?').bind(code).first();
  if (!inv) return html(notFoundPage(), 404);
  await env.DB.prepare('UPDATE invites SET visits = visits + 1 WHERE code = ?').bind(code).run();
  // Keep any UTMs the share or invite link carried, so GA4 sees the source on the dog page.
  const q = new URL(request.url).searchParams;
  const utm = [...q.entries()].filter(([k]) => k.startsWith('utm_')).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('');
  return Response.redirect(`${site(env)}/d/${inv.entry_id}?via=invite${utm}`, 302);
}

async function requestBackground(env, request) {
  const body = await request.json().catch(() => ({}));
  const text = String(body.text || '').trim().slice(0, 500);
  const email = String(body.email || '').trim().toLowerCase().slice(0, 254);
  if (!text) return bad('say what you’d like');
  await env.DB.prepare('INSERT INTO requests (text, email, created_at) VALUES (?,?,?)').bind(text, validEmail(email) ? email : null, now()).run();
  if (env.CONTACT_EMAIL) {
    await sendMail(env, { to: env.CONTACT_EMAIL, kind: 'alert', subject: 'Background request', text: `${text}\n\nfrom: ${email || '(no email)'}`, html: `<p>${h(text)}</p><p>from: ${h(email || '(no email)')}</p>` });
  }
  return json({ ok: true });
}

// ---------------------------------------------------------------- admin (token in header or ?token=, then cookie)
// With no ADMIN_TOKEN set, a DEV_MODE deployment (local, branch previews) accepts "dev"; production never does.
const adminToken = (env) => env.ADMIN_TOKEN || (devMode(env) ? 'dev' : null);
// The wall's contact address is the admin (11/12: Brock wanted /admin on his phone without the token).
// Signing in there with the emailed six-digit code, like any poster, opens /admin; the token still works.
const adminEmail = (env) => String(env.ADMIN_EMAIL || env.CONTACT_EMAIL || '').trim().toLowerCase();

async function adminAuth(env, request, url) {
  const tok = adminToken(env);
  if (tok) {
    const t = request.headers.get('x-admin-token') || url.searchParams.get('token');
    if (t && t === tok) return true;
    const m = /(?:^|;\s*)dw_admin=([^;]+)/.exec(request.headers.get('cookie') || '');
    if (m && m[1] === (await sha256(`${tok}|admin`))) return true;
  }
  const who = await readSession(secret(env), request.headers.get('cookie'));
  return !!(who && adminEmail(env) && who.email === adminEmail(env));
}

// /admin for anyone not signed in as the admin: the same email-and-code sign-in the maker uses.
async function adminSignInPage(env, request) {
  const who = await readSession(secret(env), request.headers.get('cookie'));
  const other = who ? `<p class="small">You’re signed in as ${h(who.email)}, which isn’t the admin account. <a href="/api/auth/logout?next=/admin">Sign out</a> first.</p>` : '';
  const bodyHtml = `${other}
<p>Sign in with the wall’s admin email. We’ll send a six-digit code.</p>
<form id="a-ask"><p><label>Email <input type="email" id="a-email" autocomplete="email" required style="width:100%;max-width:340px"></label></p><p><button class="btn" type="submit">Email me a code</button></p></form>
<form id="a-code" hidden><p><label>Six-digit code <input type="text" id="a-digits" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="6" style="width:10em;font-size:20px;letter-spacing:.15em"></label></p><p><button class="btn" type="submit">Sign in</button></p></form>
<p class="small" id="a-status" aria-live="polite"></p>
<script>
const st = document.getElementById('a-status');
document.getElementById('a-ask').addEventListener('submit', async (e) => {
  e.preventDefault(); st.textContent = 'Sending…';
  const email = document.getElementById('a-email').value.trim();
  const r = await fetch('/api/auth/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, next: '/admin' }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) { st.textContent = j.error || ('Couldn’t send (' + r.status + ').'); return; }
  document.getElementById('a-ask').hidden = true; document.getElementById('a-code').hidden = false;
  st.textContent = j.dev_code ? 'Test site: the code is ' + j.dev_code + '.' : 'Check your email for the code. It works for 15 minutes.';
  document.getElementById('a-digits').focus();
});
document.getElementById('a-code').addEventListener('submit', async (e) => {
  e.preventDefault(); st.textContent = 'Checking…';
  const email = document.getElementById('a-email').value.trim(), code = document.getElementById('a-digits').value.trim();
  const r = await fetch('/api/auth/code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, code }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) { st.textContent = j.error || ('Couldn’t check the code (' + r.status + ').'); return; }
  location.replace('/admin');
});
document.getElementById('a-digits').addEventListener('input', (e) => { if (e.target.value.replace(/\D/g, '').length === 6) document.getElementById('a-code').requestSubmit(); });
</script>`;
  return html(simplePage({ title: 'Admin', bodyHtml, noindex: true, analytics: false }), 401, { 'x-robots-tag': 'noindex, nofollow' });
}

// Fixing a post's pictures from /admin: the maker reopens the post (/?fix=<id>) with the owner's own photo,
// words and background; the admin moves things and the three new cuts replace the old ones. The words stay
// the owner's (only the pictures change). New files get new names (…-v<time>.jpg), so pages and browsers
// that cached the old pictures ask for the new ones; the old files are deleted once the new ones are in.
async function adminFix(env, request, id, part) {
  const e = await env.DB.prepare('SELECT id, dog_name, line, mode, background_id, photo_key, story_key, feed_key, card_key, status FROM entries WHERE id = ?').bind(id).first();
  if (!e || e.status === 'removed') return bad('no such entry', 404);
  if (!part && request.method === 'GET') {
    return json({ ok: true, entry: { id: e.id, dog_name: e.dog_name, line: e.line, mode: e.mode, background_id: e.background_id, status: e.status } }, 200, { 'cache-control': 'no-store' });
  }
  if (part === 'original' && request.method === 'GET') {
    const obj = await env.PHOTOS.get(e.photo_key);
    if (!obj) return bad('the original photo is missing', 404);
    return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType || 'image/jpeg', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
  }
  if (part === 'pictures' && request.method === 'POST') {
    const form = await request.formData().catch(() => null);
    if (!form) return bad('expected multipart form data');
    const files = {};
    for (const k of ['story', 'feed', 'card']) {
      const f = form.get(k);
      if (!(f instanceof File) || f.type !== 'image/jpeg') return bad(`missing JPEG: ${k}`);
      if (f.size > MAX_CUT) return bad(`${k} is too large`);
      files[k] = f;
    }
    const v = now();
    const keys = { story: `entries/${id}/story-v${v}.jpg`, feed: `entries/${id}/feed-v${v}.jpg`, card: `entries/${id}/card-v${v}.jpg` };
    await Promise.all(Object.entries(keys).map(([k, key]) => env.PHOTOS.put(key, files[k].stream(), { httpMetadata: { contentType: 'image/jpeg' } })));
    await env.DB.prepare('UPDATE entries SET story_key = ?, feed_key = ?, card_key = ? WHERE id = ?').bind(keys.story, keys.feed, keys.card, id).run();
    try { await env.PHOTOS.delete([e.story_key, e.feed_key, e.card_key, ...smallKeys(e)].filter(Boolean)); } catch { /* old files linger; harmless */ }
    return json({ ok: true, url: `${site(env)}/d/${id}`, v });
  }
  return bad('not found', 404);
}

async function admin(env, request, url) {
  if (!(await adminAuth(env, request, url))) return bad('admin token needed', 401);
  const p = url.pathname.replace(/^\/api\/admin\/?/, '');
  const fix = /^entry\/([a-z0-9]+)(?:\/(original|pictures))?$/.exec(p);
  if (fix) return adminFix(env, request, fix[1], fix[2]);
  if (p === 'queue' && request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, dog_name, line, mode, owner_email, status, screen_result, created_at, is_test FROM entries WHERE status = \'pending\' ORDER BY created_at ASC LIMIT 100').all();
    return json({ ok: true, entries: results });
  }
  if (p === 'entries' && request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, dog_name, line, mode, owner_email, status, hearts, created_at, live_at, is_test FROM entries ORDER BY created_at DESC LIMIT 200').all();
    return json({ ok: true, entries: results });
  }
  if (p === 'decide' && request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const id = String(b.id || ''), to = String(b.status || '');
    if (!['live', 'rejected', 'hidden', 'removed'].includes(to)) return bad('status must be live, rejected, hidden or removed');
    const e = await env.DB.prepare('SELECT * FROM entries WHERE id = ?').bind(id).first();
    if (!e) return bad('not found', 404);
    const t = now();
    if (to === 'live') {
      await env.DB.prepare('UPDATE entries SET status = \'live\', live_at = COALESCE(live_at, ?) WHERE id = ?').bind(t, id).run();
      if (!e.live_at) await notifyLive(env, { ...e, live_at: t });
    } else if (to === 'rejected') {
      await rejectEntry(env, e);
    } else if (to === 'removed') {
      // An admin take-down: off the wall and photos deleted, like the owner's own link; no email.
      if (e.status !== 'removed') {
        await env.DB.prepare('UPDATE entries SET status = \'removed\', removed_at = ? WHERE id = ?').bind(t, id).run();
        await deletePhotos(env, e);
      }
    } else {
      await env.DB.prepare('UPDATE entries SET status = ? WHERE id = ?').bind(to, id).run();
    }
    return json({ ok: true, id, status: to });
  }
  if (p === 'featured' && request.method === 'GET') return json({ ok: true, featured: await featuredState(env) });
  if (p === 'featured' && request.method === 'POST') {
    // {"choose": "<entry id>"} or {"choose": null} for Automatic; optional {"mode": "weekly"|"daily"|"monthly"}.
    const err = await setFeatured(env, await request.json().catch(() => ({})));
    if (err) return bad(err);
    return json({ ok: true, featured: await featuredState(env) });
  }
  if (p === 'settings' && request.method === 'GET') return json({ ok: true, settings: await settings(env) });
  if (p === 'settings' && request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const allowed = ['terms_version', 'dog_of_the_day', 'notify_live', 'dotd_cadence'];
    if ('dotd_cadence' in b && !['daily', 'weekly', 'monthly'].includes(String(b.dotd_cadence))) return bad('dotd_cadence is daily, weekly or monthly');
    if (b.dog_of_the_day && !(await env.DB.prepare('SELECT 1 FROM entries WHERE id = ? AND status = \'live\' AND is_test = 0').bind(String(b.dog_of_the_day)).first())) return bad('that dog isn’t on the wall');
    const stmts = [];
    for (const [k, v] of Object.entries(b)) {
      if (!allowed.includes(k)) continue;
      stmts.push(env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').bind(k, String(v), now()));
    }
    if (stmts.length) await env.DB.batch(stmts);
    return json({ ok: true, settings: await settings(env) });
  }
  if (p === 'failures' && request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT at, kind, detail, ua FROM failures WHERE at > ? ORDER BY at DESC LIMIT 50').bind(now() - 86400).all();
    return json({ ok: true, failures: results });
  }
  if (p === 'failures/test' && request.method === 'POST') {
    // Records one failure of the given kind and emails at once, so the whole path can be tried.
    const b = await request.json().catch(() => ({}));
    const kind = FAILURE_LABEL[String(b.kind || '')] ? String(b.kind) : 'server';
    await failure(env, kind, 'test from /admin: nothing is wrong');
    const sent = await alertIfNeeded(env, kind, { force: true });
    return json({ ok: true, kind, sent });
  }
  if (p === 'requests' && request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM requests ORDER BY created_at DESC LIMIT 200').all();
    return json({ ok: true, requests: results });
  }
  if (p === 'requests' && request.method === 'POST') {
    // Close (or reopen) a background request from the admin page.
    const b = await request.json().catch(() => ({}));
    const id = String(b.id || ''), to = String(b.status || '');
    if (!['new', 'done'].includes(to)) return bad('status must be new or done');
    const r = await env.DB.prepare('UPDATE requests SET status = ? WHERE id = ?').bind(to, id).run();
    if (!r.meta.changes) return bad('not found', 404);
    return json({ ok: true, id, status: to });
  }
  if (p === 'notices' && request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM notices ORDER BY sent_at DESC LIMIT 100').all();
    return json({ ok: true, notices: results });
  }
  if (p === 'stats' && request.method === 'GET') {
    const q = async (sql) => (await env.DB.prepare(sql).first());
    return json({ ok: true,
      entries: (await env.DB.prepare('SELECT status, COUNT(*) AS n FROM entries WHERE is_test = 0 GROUP BY status').all()).results,
      tests: (await q('SELECT COUNT(*) AS n FROM entries WHERE is_test = 1')).n,
      live: (await q('SELECT COUNT(*) AS n FROM entries WHERE status = \'live\' AND is_test = 0')).n,
      hearts: (await q('SELECT COALESCE(SUM(hearts),0) AS n FROM entries WHERE is_test = 0')).n,
      owners: (await q('SELECT COUNT(*) AS n FROM owners')).n,
      invites: (await q('SELECT COALESCE(SUM(visits),0) AS n FROM invites')).n,
      requests: (await q('SELECT COUNT(*) AS n FROM requests WHERE status = \'new\'')).n,
    });
  }
  return bad('no such admin route', 404);
}

// The failure list in plain words (11/16): grouped, explained, and for someone who was signed in while trying
// to post, whether they got through afterwards.
async function describeFailures(env, rows) {
  const out = groupFailures(rows);
  for (const f of out) {
    f.x = explainFailure(f);
    if (f.email && TRYING(f)) {
      const e = await env.DB.prepare('SELECT id, dog_name, created_at FROM entries WHERE owner_email = ? AND created_at >= ? ORDER BY created_at ASC LIMIT 1').bind(f.email, f.first - 60).first();
      f.after = e ? `Got through: <a href="/d/${h(e.id)}">${h(e.dog_name)}</a>, ${h(centralDateTime(e.created_at))}` : 'Hasn’t posted since';
      f.afterText = e ? `got through: ${e.dog_name}, ${centralDateTime(e.created_at)}` : 'hasn’t posted since';
    }
  }
  return out;
}

async function adminPage(env, request, url) {
  if (!(await adminAuth(env, request, url))) return adminSignInPage(env, request);
  const headers = { 'x-robots-tag': 'noindex, nofollow' };
  if (url.searchParams.get('token')) headers['set-cookie'] = `dw_admin=${await sha256(`${adminToken(env)}|admin`)}; Path=/; Max-Age=${90 * 86400}; HttpOnly; SameSite=Lax; Secure`;
  const s = await settings(env);
  const f = feature(s.dotdCadence);
  const fs = await featuredState(env);
  const pushPhones = (await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs').first()).n;
  const { results: queue } = await env.DB.prepare('SELECT id, dog_name, line, mode, owner_email, screen_result, created_at, is_test, card_key, story_key FROM entries WHERE status = \'pending\' ORDER BY created_at ASC LIMIT 50').all();
  const { results: reqs } = await env.DB.prepare('SELECT id, text, email, created_at FROM requests WHERE status = \'new\' ORDER BY created_at DESC LIMIT 50').all();
  const { results: liveRows } = await env.DB.prepare('SELECT id, dog_name, line, owner_email, hearts, live_at, is_test FROM entries WHERE status = \'live\' ORDER BY live_at DESC LIMIT 50').all();
  // Real posts only (11/19): Brock's own tests are flagged is_test and counted apart.
  const { results: counts } = await env.DB.prepare('SELECT status, COUNT(*) AS n FROM entries WHERE is_test = 0 GROUP BY status').all();
  const tests = (await env.DB.prepare('SELECT COUNT(*) AS n FROM entries WHERE is_test = 1').first())?.n || 0;
  const countOf = (st) => counts.find((c) => c.status === st)?.n || 0;
  const countLine = [...['live', 'pending', 'rejected', 'removed'].map((st) => `${st} ${countOf(st)}`),
    ...counts.filter((c) => !['live', 'pending', 'rejected', 'removed'].includes(c.status)).map((c) => `${h(c.status)} ${c.n}`)].join(' · ');
  const { results: failRows } = await env.DB.prepare('SELECT at, kind, detail, ua, visitor, email FROM failures WHERE at > ? ORDER BY at DESC LIMIT 40').bind(now() - 86400).all();
  const fails = await describeFailures(env, failRows);
  // Who turned the wall's emails off, newest first (11/16).
  const { results: offRows } = await env.DB.prepare(`SELECT o.email, o.heart_mail_off_at, (SELECT GROUP_CONCAT(dog_name, ', ') FROM entries e WHERE e.owner_email = o.email AND e.status = 'live') AS dogs
    FROM owners o WHERE o.heart_mail_off = 1 ORDER BY COALESCE(o.heart_mail_off_at, 0) DESC LIMIT 100`).all();
  const invOff = (await env.DB.prepare('SELECT COUNT(*) AS n FROM suppressed').first())?.n || 0;
  const { results: steps } = await env.DB.prepare('SELECT at, kind, email, detail FROM stepbacks WHERE at > ? ORDER BY at DESC LIMIT 100').bind(now() - 30 * 86400).all();
  // Asked for a sign-in in the last week and never posted (11/11: a friend asked whether she “did it right”
  // and nothing showed where she stopped). Signed in = the newest link or code was used.
  const { results: stalled } = await env.DB.prepare(`SELECT o.email, o.link_sent_at, o.links_n, o.magic_token IS NULL AS signed_in FROM owners o
    WHERE o.link_sent_at > ? AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.owner_email = o.email AND e.created_at >= o.link_sent_at - 3600)
    ORDER BY o.link_sent_at DESC LIMIT 30`).bind(now() - 7 * 86400).all();
  const body = `
<h2>Queue (${queue.length})</h2>
${queue.length ? queue.map((e) => `<div class="dotd" style="grid-template-columns:120px 1fr"><a href="/p/${h(e.id)}/story.jpg${picV(e.story_key) ? `?v=${picV(e.story_key)}` : ''}" target="_blank" rel="noopener" title="Open the full picture"><img src="/p/${h(e.id)}/card.jpg${picV(e.card_key) ? `?v=${picV(e.card_key)}` : ''}" onerror="this.closest('a').replaceWith(Object.assign(document.createElement('span'),{className:'small',textContent:'Picture missing'}))" alt="${h(e.dog_name)}" style="width:100%;display:block" /><span class="small" style="display:block;margin-top:4px">Tap for the full picture</span></a><div><strong>${h(e.dog_name)}</strong> · ${e.mode === 'in_memory' ? 'In memory' : 'To'} · ${h(e.owner_email)}${e.is_test ? ' · TEST' : ''}<br><em>${h(e.line)}</em><br><span class="small">${h(e.screen_result || 'not screened yet')}</span><div class="row"><button class="btn" onclick="decide('${h(e.id)}','live')">Publish</button><button class="btn quiet" onclick="decide('${h(e.id)}','rejected')">Reject</button><a class="btn quiet" href="/?fix=${h(e.id)}">Fix pictures</a></div></div></div>`).join('') : '<p class="small">Nothing waiting.</p>'}
<h2>On the wall (${liveRows.length})</h2>
${liveRows.length ? `<ul class="small">${liveRows.map((e) => `<li><a href="/d/${h(e.id)}">${h(e.dog_name)}</a> · <em>${h(e.line)}</em> · ${h(e.owner_email)} · ♥ ${e.hearts} · ${h(centralDateTime(e.live_at))}${e.is_test ? ' · TEST' : ''} · <a class="btn quiet" style="padding:4px 10px;font-size:13px" href="/?fix=${h(e.id)}">Fix pictures</a> · <button class="btn quiet" style="padding:4px 10px;font-size:13px" onclick="takeDown('${h(e.id)}','${h(e.dog_name).replace(/'/g, '&#39;')}')">Take down</button></li>`).join('')}</ul>` : '<p class="small">Nothing live.</p>'}
<h2>Started but didn’t post (${stalled.length})</h2>
${stalled.length ? `<ul class="small">${stalled.map((o) => `<li><a href="mailto:${h(o.email)}">${h(o.email)}</a> · asked to sign in ${h(centralDateTime(o.link_sent_at))}${o.links_n > 1 ? ` (${o.links_n} emails that day)` : ''} · ${o.signed_in ? '<strong>signed in</strong>, then stopped' : 'never used the link or code'}</li>`).join('')}</ul>` : '<p class="small">Nobody this week.</p>'}
<h2>Switches</h2>
<form onsubmit="return saveSettings(event)">
<p><label>Featured dog <select name="dotd_cadence">${[['weekly', 'Weekly: Dog of the Week, new each Monday'], ['monthly', 'Monthly: Dog of the Month, new on the 1st'], ['daily', 'Daily: Dog of the Day']].map(([v, t]) => `<option value="${v}"${s.dotdCadence === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label></p>
<p><label>${f.name} <select name="dog_of_the_day"><option value="">Automatic (${f.starts})</option>${fs.choices.map((c) => `<option value="${h(c.id)}"${fs.chosen && fs.chosen.id === c.id ? ' selected' : ''}>${h(c.label)}</option>`).join('')}</select></label></p>
<p class="small">Automatic takes turns: dogs that haven’t had a turn go first, in the order they joined the wall. A dog you choose stays the ${h(f.name)} until you set it back to Automatic.${fs.chosen_gone ? ' The dog you chose has left the wall, so it’s Automatic again.' : ''}</p>
<div class="row" style="gap:18px;align-items:flex-start">${[[f.thisLabel, fs.current], [f.nextLabel, fs.next]].map(([when, d]) => `<div style="text-align:center;width:120px"><div class="small">${when}</div>${d ? `<a href="/d/${h(d.id)}"><img src="${h(d.card)}" alt="${h(d.name)}" onerror="this.style.visibility='hidden'" style="width:120px;height:120px;object-fit:cover;border-radius:8px;display:block;margin:4px 0;background:#efe6d6"></a><div class="small"><strong>${h(d.name)}</strong>${fs.chosen && fs.chosen.id === d.id ? ' · your pick' : ''}</div>` : '<div class="small">nobody yet</div>'}</div>`).join('')}</div>
<p class="small">Phones getting the ${h(f.name)} notification: ${pushPhones}</p>
<p><label>Terms version recorded on new posts <input name="terms_version" value="${h(s.termsVersion)}" size="28"/></label></p>
<p><label><input type="checkbox" name="notify_live"${s.notifyLive ? ' checked' : ''}/> Email me each time a dog goes live (the “needs your look” note always comes)</label></p>
<p><button class="btn" type="submit">Save</button> <span class="small" id="saved"></span></p>
</form>
<h2>Background requests (${reqs.length} open)</h2>
${reqs.length ? `<ul class="small">${reqs.map((r) => `<li>${h(centralDateTime(r.created_at))} · <em>${h(r.text)}</em>${r.email ? ` · <a href="mailto:${h(r.email)}?subject=Your%20background%20request">${h(r.email)}</a>` : ''} · <button class="btn quiet" style="padding:4px 10px;font-size:13px" onclick="closeRequest('${h(r.id)}')">Done</button></li>`).join('')}</ul>` : '<p class="small">None open.</p>'}
<h2>Stepped back (last 30 days: ${steps.length})</h2>
${steps.length ? `<ul class="small">${steps.map((x) => `<li>${h(stepWords(x, f))} · ${h(centralDateTime(x.at))}</li>`).join('')}</ul>` : '<p class="small">Nobody has stepped back.</p>'}
<h2>Turned the emails off (${offRows.length})</h2>
${offRows.length ? `<ul class="small">${offRows.map((o) => `<li>${h(o.email)}${o.dogs ? ` · ${h(o.dogs)}` : ''} · ${o.heart_mail_off_at ? h(centralDateTime(o.heart_mail_off_at)) : 'before Nov 16'}</li>`).join('')}</ul>` : '<p class="small">Nobody has turned the wall’s emails off.</p>'}
<p class="small">They tapped “Turn these emails off” (or their mail app’s Unsubscribe) in a Sunday note or the ${h(f.name)} email; their dogs stay on the wall. Invited friends who said “don’t email me again”: ${invOff} (their addresses aren’t kept, only a scrambled check).</p>
<h2>Last 24 hours (${failRows.length} failure${failRows.length === 1 ? '' : 's'})</h2>
${fails.length ? `<ul>${fails.map((f) => `<li style="margin-bottom:12px"><strong>${h(f.x.what)}</strong>${f.n > 1 ? ` (${f.n} times)` : ''}
<div class="small">${h(centralDateTime(f.at))}${f.ua ? ` · ${h(device(f.ua))}` : ''}${f.email ? ` · ${h(f.email)}` : ''}${f.after ? ` · <strong>${f.after}</strong>` : ''}</div>
<div class="small">${h(f.x.saw)}${f.x.todo ? ` <em>What to do:</em> ${h(f.x.todo)}` : ''}</div>
<div class="small" style="color:#8a8178">${h(FAILURE_LABEL[f.kind] || f.kind)}: ${h(f.detail || '')}</div></li>`).join('')}</ul>` : '<p class="small">Nothing failed.</p>'}
<p class="small">An email comes when one kind fails three times in an hour (posting: once), then rests six hours. <button class="btn quiet" style="padding:4px 10px;font-size:13px" onclick="testAlert()">Send a test alert</button> <span class="small" id="tested"></span></p>
<p class="small">Entries: ${countLine}${tests ? ` (not counting ${tests} test post${tests === 1 ? '' : 's'})` : ''}. Posting on the live site: <strong>${postingOn(env) ? 'ON' : 'OFF'}</strong> (a deploy variable, not a switch here).</p>
<script>
async function takeDown(id, name){ if(!window.confirm('Take ' + name + ' off the wall and delete the photos? This cannot be undone.')) return; await decide(id, 'removed'); }
async function testAlert(){ const r = await fetch('/api/admin/failures/test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind:'server'})}); const j = await r.json(); document.getElementById('tested').textContent = j.sent ? 'Sent; check your inbox.' : 'Recorded, but no email went out.'; }
async function closeRequest(id){ const r = await fetch('/api/admin/requests',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,status:'done'})}); if((await r.json()).ok) location.reload(); }
async function decide(id, status){ const r = await fetch('/api/admin/decide',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,status})}); if((await r.json()).ok) location.reload(); }
async function saveSettings(ev){ ev.preventDefault(); const f=ev.target; const b={}; for(const el of f.elements){ if(!el.name) continue; b[el.name]= el.type==='checkbox'? String(el.checked) : el.value; } const r=await fetch('/api/admin/settings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}); document.getElementById('saved').textContent=(await r.json()).ok?'Saved.':'Failed.'; return false; }
</script>`;
  return html(simplePage({ title: 'Admin · Dedication Wall', bodyHtml: body, noindex: true, analytics: false }), 200, headers);
}

// ---------------------------------------------------------------- daily cron
async function daily(env) {
  const t = now();
  // Sweep any parked cutout photos a failed request left behind (normally deleted within seconds).
  try {
    const list = await env.PHOTOS.list({ prefix: 'tmp/cut/' });
    const stale = list.objects.filter((o) => (t - Math.floor(new Date(o.uploaded).getTime() / 1000)) > 3600).map((o) => o.key);
    if (stale.length) await env.PHOTOS.delete(stale);
  } catch (err) { console.error('tmp sweep', err); }
  const q = async (sql, ...b) => (await env.DB.prepare(sql).bind(...b).first());
  // Yesterday, in one 7 a.m. email, only when something happened (11/16): who stepped back, then what broke.
  // Then the canary, then the sweep.
  try {
    const m = await yesterdayEmail(env, t);
    if (m && env.CONTACT_EMAIL) await sendMail(env, { to: env.CONTACT_EMAIL, kind: 'digest', ...m });
  } catch (err) { console.error('morning digest', err); }
  await canary(env);
  try { await env.DB.prepare('DELETE FROM failures WHERE at < ?').bind(t - 30 * 86400).run(); } catch (err) { console.error('failure sweep', err); }
  const isMonday = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short' }).format(new Date()) === 'Mon';
  if (isMonday && env.CONTACT_EMAIL) await sendMail(env, { to: env.CONTACT_EMAIL, kind: 'digest', ...(await weekSummary(env, t)) });
}

// The 7 a.m. email's words (11/16): who stepped back and what broke in the 24 hours before t, or null.
async function yesterdayEmail(env, t) {
  const { results: all } = await env.DB.prepare('SELECT at, kind, detail, ua, visitor, email FROM failures WHERE at > ? AND at <= ? ORDER BY at ASC LIMIT 60').bind(t - 86400, t).all();
  // 12/24 (Brock: “i've been getting these weekly”): a dropped connection on a visitor's phone (them leaving
  // the page, or losing signal) said “Nothing, unless it keeps happening,” so it is mailed only when it does:
  // QUIET_DAILY or more in the day. Fewer still show on /admin and in the Monday count.
  const quiet = all.filter((r) => explainFailure(r).quiet);
  const rows = quiet.length >= QUIET_DAILY ? all : all.filter((r) => !explainFailure(r).quiet);
  const { results: steps } = await env.DB.prepare('SELECT at, kind, email, detail FROM stepbacks WHERE at > ? AND at <= ? ORDER BY at ASC LIMIT 60').bind(t - 86400, t).all();
  if (!rows.length && !steps.length) return null;
  const f = feature((await settings(env)).dotdCadence);
  const list = await describeFailures(env, rows);
  // One item per failure, in plain words (11/16), with what to do and whether the person got through.
  // When the quiet ones are mailed, it's because they kept happening, so their “nothing to do” no longer holds.
  const todo = (x) => (x.x.quiet ? `Worth a look: it happened ${quiet.length} times yesterday.` : x.x.todo);
  const one = (x) => `${centralDateTime(x.at)}: ${x.x.what.replace(/\.$/, '')}${x.n > 1 ? ` (${x.n} times)` : ''}${x.email ? ` ${x.email}` : ''}${x.afterText ? `, ${x.afterText}` : ''}.${todo(x) ? ` What to do: ${todo(x)}` : ''}`;
  const parts = [];
  if (steps.length) parts.push(`${steps.length} stepped back`);
  if (rows.length) parts.push(`${rows.length} ${rows.length === 1 ? 'thing' : 'things'} broke`);
  const stepText = steps.length ? `Stepped back:\n\n${steps.map((x) => `${centralDateTime(x.at)}: ${stepWords(x, f)}`).join('\n')}\n\n` : '';
  const failText = rows.length ? `What broke:\n\n${list.map(one).join('\n\n')}\n\n` : '';
  const stepHtml = steps.length ? `<h3 style="margin:0 0 6px">Stepped back</h3><ul>${steps.map((x) => `<li style="margin-bottom:6px">${h(stepWords(x, f))}<br><span style="color:#6f665d">${h(centralDateTime(x.at))}</span></li>`).join('')}</ul>` : '';
  const failHtml = rows.length ? `<h3 style="margin:14px 0 6px">What broke</h3><ul>${list.map((x) => `<li style="margin-bottom:10px"><strong>${h(x.x.what)}</strong>${x.n > 1 ? ` (${x.n} times)` : ''}<br><span style="color:#6f665d">${h(centralDateTime(x.at))}${x.ua ? ` · ${h(device(x.ua))}` : ''}${x.email ? ` · ${h(x.email)}` : ''}${x.afterText ? ` · ${h(x.afterText)}` : ''}</span><br>${h(x.x.saw)}${todo(x) ? ` <em>What to do:</em> ${h(todo(x))}` : ''}</li>`).join('')}</ul>` : '';
  return { subject: `Dedication Wall yesterday: ${parts.join(', ')}`,
    text: `${stepText}${failText}The details: ${site(env)}/admin`,
    html: `${stepHtml}${failHtml}<p><a href="${site(env)}/admin">The details on the admin page</a></p>` };
}

// The Monday summary (11/16, Brock: “can we make that more explicit”): each number with one line saying what
// it counts. The week is the seven days up to the Monday-morning send.
async function weekSummary(env, t) {
  const q = async (sql, ...b) => (await env.DB.prepare(sql).bind(...b).first());
  const since = t - 7 * 86400;
  const f = feature((await settings(env)).dotdCadence);
  const md = (ts) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric' }).format(new Date(ts * 1000));
  const range = `${md(since)}–${md(t).replace(md(since).split(' ')[0] + ' ', '')}`;
  const n = {
    newLive: (await q('SELECT COUNT(*) AS n FROM entries WHERE status = \'live\' AND is_test = 0 AND live_at > ?', since)).n,
    allLive: (await q('SELECT COUNT(*) AS n FROM entries WHERE status = \'live\' AND is_test = 0')).n,
    offAll: (await q('SELECT COUNT(*) AS n FROM owners WHERE heart_mail_off = 1')).n,
    pending: (await q('SELECT COUNT(*) AS n FROM entries WHERE status = \'pending\'')).n,
    heartsWeek: (await q('SELECT COUNT(*) AS n FROM hearts hh JOIN entries e ON e.id = hh.entry_id WHERE e.is_test = 0 AND hh.day >= ?', centralDay(since * 1000))).n,
    hearts: (await q('SELECT COALESCE(SUM(hearts),0) AS n FROM entries WHERE is_test = 0')).n,
    notes: (await q('SELECT COUNT(*) AS n FROM notices WHERE kind = \'hearts\' AND status = \'sent\' AND sent_at > ?', since)).n,
    notePeople: (await q('SELECT COUNT(DISTINCT to_email) AS n FROM notices WHERE kind = \'hearts\' AND status = \'sent\' AND sent_at > ?', since)).n,
    phones: (await q('SELECT COUNT(*) AS n FROM push_subs')).n,
    requests: (await q('SELECT COUNT(*) AS n FROM requests WHERE status = \'new\'')).n,
    fails: (await q('SELECT COUNT(*) AS n FROM failures WHERE at > ?', since)).n,
  };
  // Evening emails by evening (11/16: “21” alone said nothing; it was the same eight people on three evenings).
  const { results: noteRows } = await env.DB.prepare('SELECT sent_at FROM notices WHERE kind = \'hearts\' AND status = \'sent\' AND sent_at > ? ORDER BY sent_at').bind(since).all();
  const evenings = {};
  for (const r of noteRows) { const d = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short' }).format(new Date(r.sent_at * 1000)); evenings[d] = (evenings[d] || 0) + 1; }
  const byEvening = Object.entries(evenings).map(([d, k]) => `${d} ${k}`).join(' · ');
  // Stepped back this week, by kind (11/16).
  const { results: stepRows } = await env.DB.prepare('SELECT kind, COUNT(*) AS n FROM stepbacks WHERE at > ? GROUP BY kind').bind(since).all();
  const STEP = {
    mail_off: (k) => `${k} turned the emails off`, mail_on: (k) => `${k} turned them back on`,
    spam: (k) => `${k} marked an email as spam`, bounce: (k) => `${k} ${k === 1 ? 'address' : 'addresses'} bounced for good`,
    push_off: (k) => `${k} ${k === 1 ? 'phone' : 'phones'} turned off the notification`, dog_removed: (k) => `${k} took a dog off the wall`,
    invite_off: (k) => `${k} invited ${k === 1 ? 'friend' : 'friends'} said “don’t email me again”`,
  };
  const stepped = stepRows.filter((r) => r.kind !== 'mail_on').reduce((a, r) => a + r.n, 0);
  const stepLine = stepRows.map((r) => (STEP[r.kind] ? STEP[r.kind](r.n) : `${r.n} ${r.kind}`)).join(', ');
  const rows = [
    [`New dogs on the wall: ${n.newLive} this week, ${n.allLive} in all`, 'Dogs that went up this week, and every dog on the wall now (In Memory included).'],
    [`Waiting for your look: ${n.pending}`, 'Posts the screener held back for you to put up or turn down (the queue on the admin page).'],
    [`Hearts: ${n.heartsWeek} this week, ${n.hearts} in all`, 'Hearts visitors left on the dogs (one per person, per dog, per day).'],
    [n.notes ? `Evening emails: ${n.notes}, to ${n.notePeople} ${n.notePeople === 1 ? 'person' : 'people'} on ${Object.keys(evenings).length} ${Object.keys(evenings).length === 1 ? 'evening' : 'evenings'} (${byEvening})` : 'Evening emails: none',
      'On Sunday between 6 and 8 p.m., someone who has posted gets one email: the week’s new hearts on their dogs and the week’s new dogs, with pictures. No news, no email; at most once a week (since Nov 21; before that, hearts went out any evening).'],
    [`Stepped back: ${stepped} this week`, `${stepLine ? `${stepLine}. ` : 'Nobody stepped back. '}Emails off now: ${n.offAll} ${n.offAll === 1 ? 'person' : 'people'}. Who and when: the admin page, and the 7 a.m. email the morning after.`],
    [`Phones getting the ${f.name}: ${n.phones}`, `Phones that turned on the ${f.pushWhen} notification about the ${f.name}. iPhones can only do it from the wall saved to the home screen.`],
    [`Background requests waiting: ${n.requests}`, 'Backgrounds visitors asked for that you haven’t marked done.'],
    [`Failures this week: ${n.fails}`, n.fails ? 'Things that broke, each one explained on the admin page.' : 'Nothing broke.'],
  ];
  return {
    subject: `Dedication Wall, this week (${range})`,
    text: `The seven days to Monday morning, ${range}.\n\n${rows.map(([a, b]) => `${a}\n${b}`).join('\n\n')}\n\nAdmin: ${site(env)}/admin`,
    html: `<p>The seven days to Monday morning, ${h(range)}.</p>${rows.map(([a, b]) => `<p style="margin:0 0 12px"><strong>${h(a)}</strong><br><span style="color:#6f665d">${h(b)}</span></p>`).join('')}<p><a href="${site(env)}/admin">Admin</a></p>`,
  };
}

// The nightly canary: one tiny call to Anthropic and one to Cloudflare Images, so an expired key or a
// lapsed allowance is caught before a visitor finds it. Each failure records and emails at once.
const CANARY_JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwClRRRWJqFFFVrnUrKzOJ7hFYHBUcsO/Qc0wLNFU7fVrC6bbFdIWyAA2VJJ9M9auUAFFFFIAooooAxNf1drVRa2zgTOPnYHlB/if89RXLMzOxZmLMxySTkk1NeT/ar2afLEO5I3dQOw/KoKtEhXR6BrMjy/Y7uXdu/1buec/wB3Pf2/L0rnKVWZGDKxVlOQQcEGgD0SimQyrPBHMoIWRQwB64IzT6goKKKKAPPZI2ileJxh0Yqw9CKZWx4i042t2blP9VOxPQ/K3fP16/n6Vj1ZIUUVf0fTjqN6Fb/VR4aQ4PI9Pqf8aAOwso2isbeJxh0iVWHoQKmooqCgooooAZNDHcQtDMgdHGCprAu/CxLs9pOoUtxHID8o+vOfyroqKdxHNW/hWUt/pNwiqCOIwSSO/Jxj9a6C2tYLOHyreMImc4Hc/WpaKLgFFFFIZ//Z';
async function canary(env) {
  if (env.ANTHROPIC_API_KEY) {
    try {
      const { r, data } = await anthropic(env, { model: 'claude-haiku-5-5', max_tokens: 5, messages: [{ role: 'user', content: 'Say ok.' }] });
      if (!r.ok) await sense(env, 'canary', `anthropic ${r.status}: ${String(data?.error?.message || '').slice(0, 160)}`);
    } catch (e) { await sense(env, 'canary', `anthropic: ${String(e).slice(0, 160)}`); }
  }
  const id = tokenHex(16); // the tmp route only serves 32-hex names
  const key = `tmp/cut/${id}.jpg`;
  try {
    const bytes = Uint8Array.from(atob(CANARY_JPEG), (c) => c.charCodeAt(0));
    await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
    const r = await fetch(`${site(env)}/p/tmp/${id}.jpg`, { cf: { image: { segment: 'foreground', format: 'png', width: 64, height: 64, fit: 'scale-down', metadata: 'none' } } });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || !ct.startsWith('image/png')) await sense(env, 'canary', `images ${r.status} ${ct} ${r.headers.get('cf-resized') || ''}`.trim());
  } catch (e) { await sense(env, 'canary', `images: ${String(e).slice(0, 160)}`); }
  finally { await env.PHOTOS.delete(key).catch(() => {}); }
}

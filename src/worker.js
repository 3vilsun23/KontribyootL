// Kontributomy: one Worker for the API, GitHub OAuth, atomic claims, PR validation and static hosting.

const enc = new TextEncoder();
const dec = new TextDecoder();
const UA = 'kontributomy-worker';
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const ID_RE = /^hc-[a-z0-9]{10}$/;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};
const SITE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; " +
  "font-src https://fonts.gstatic.com; img-src 'self' https://avatars.githubusercontent.com data:; " +
  "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
// Contributions run in an opaque origin: they can run scripts, but cannot read cookies,
// call our API as the visitor, or navigate the top window.
const SANDBOX_CSP =
  'sandbox allow-scripts allow-forms allow-popups allow-modals allow-pointer-lock allow-downloads';

/* ---------- small helpers ---------- */
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS },
  });

const redirect = (location, cookies = []) => {
  const h = new Headers({ Location: location, 'cache-control': 'no-store' });
  cookies.forEach((c) => h.append('Set-Cookie', c));
  return new Response(null, { status: 302, headers: h });
};

const parseCookies = (req) =>
  Object.fromEntries(
    (req.headers.get('cookie') || '')
      .split(';')
      .map((c) => c.trim())
      .filter(Boolean)
      .map((c) => {
        const i = c.indexOf('=');
        return [c.slice(0, i), c.slice(i + 1)];
      })
  );

const setCookie = (name, value, maxAge) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

const randomId = (n) =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ALPHABET[b % ALPHABET.length]).join('');

const b64u = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const hmacKey = (secret) =>
  crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

async function sign(payload, secret) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body));
  return `${body}.${b64u(sig)}`;
}
async function verify(token, secret) {
  try {
    if (!token || !secret || !token.includes('.')) return null;
    const [body, sig] = token.split('.');
    if (!(await crypto.subtle.verify('HMAC', await hmacKey(secret), unb64u(sig), enc.encode(body)))) return null;
    const p = JSON.parse(dec.decode(unb64u(body)));
    return p.exp && p.exp < Date.now() / 1000 ? null : p;
  } catch {
    return null;
  }
}

async function bearer(request, secret) {
  const h = request.headers.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!secret || !token) return false;
  const [a, b] = await Promise.all([token, secret].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const avatarFor = (id) => `https://avatars.githubusercontent.com/u/${id}?v=4`;
const clean = (v, max) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';

/* ---------- entry ---------- */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await route(request, env, url);
      return await serveAsset(request, env, url);
    } catch (err) {
      console.error(err);
      return json({ error: 'server_error' }, 500);
    }
  },
};

async function serveAsset(request, env, url) {
  const res = await env.ASSETS.fetch(request);
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (url.pathname.startsWith('/c/')) {
    out.headers.set('Content-Security-Policy', SANDBOX_CSP);
    out.headers.set('Access-Control-Allow-Origin', '*'); // lets sandboxed pages load their own modules/files
  } else if ((out.headers.get('content-type') || '').includes('text/html')) {
    out.headers.set('Content-Security-Policy', SITE_CSP);
  }
  return out;
}

async function route(request, env, url) {
  const p = url.pathname, m = request.method;
  if (p === '/api/state' && m === 'GET') return json(await getState(env));
  if (p === '/api/me' && m === 'GET') return me(request, env);
  if (p === '/api/auth/login' && m === 'GET') return login(env, url);
  if (p === '/api/auth/callback' && m === 'GET') return callback(request, env, url);
  if (p === '/api/auth/logout' && m === 'POST') return redirectless(setCookie('session', '', 0));
  if (p.startsWith('/api/internal/') && m === 'POST') {
    if (!(await bearer(request, env.ACTION_SECRET))) return json({ error: 'unauthorized' }, 401);
    return internal(request, env, p);
  }
  if (p.startsWith('/api/admin/')) {
    if (!(await bearer(request, env.ADMIN_TOKEN))) return json({ error: 'unauthorized' }, 401);
    return admin(request, env, p, m);
  }
  return json({ error: 'not_found' }, 404);
}

function redirectless(cookie) {
  const r = json({ ok: true });
  r.headers.append('Set-Cookie', cookie);
  return r;
}

/* ---------- public state ---------- */
async function expireClaims(env, now) {
  await env.DB.prepare(`UPDATE claims SET status='expired' WHERE status='reserved' AND expires_at < ?`).bind(now).run();
}

async function getState(env) {
  await expireClaims(env, Date.now());
  const [opp, hall, stats, layers] = await Promise.all([
    env.DB.prepare(
      `SELECT o.id, o.title, o.brief, o.created_at, c.status AS claim_status, c.expires_at AS claim_expires_at
       FROM opportunities o
       LEFT JOIN claims c ON c.opportunity_id = o.id AND c.status IN ('reserved','submitted')
       WHERE o.status = 'open' ORDER BY o.id DESC LIMIT 1`
    ).first(),
    env.DB.prepare(
      `SELECT number, login, avatar_url, contribution_id, title, description, pr_url, accepted_at
       FROM hall ORDER BY number DESC LIMIT 500`
    ).all(),
    env.DB.prepare(
      `SELECT COUNT(*) AS accepted, COUNT(DISTINCT github_id) AS contributors FROM claims WHERE status='accepted'`
    ).first(),
    env.DB.prepare(
      `SELECT id, title, description, accepted_at FROM claims WHERE status='accepted' ORDER BY accepted_at DESC LIMIT 500`
    ).all(),
  ]);
  return {
    repo: env.REPO,
    claimHours: Number(env.CLAIM_HOURS || 48),
    opportunity: opp || null,
    stats: stats || { accepted: 0, contributors: 0 },
    hall: hall.results,
    layers: layers.results,
  };
}

/* ---------- auth + claiming ---------- */
async function session(request, env) {
  const t = parseCookies(request).session;
  return t ? verify(t, env.SESSION_SECRET) : null;
}

async function me(request, env) {
  const s = await session(request, env);
  if (!s) return json({ error: 'unauthenticated' }, 401);
  await expireClaims(env, Date.now());
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.status, c.hall_consent, c.created_at, c.expires_at, c.pr_url, c.title,
            o.title AS opportunity_title, o.brief AS opportunity_brief
     FROM claims c JOIN opportunities o ON o.id = c.opportunity_id
     WHERE c.github_id = ? ORDER BY c.created_at DESC LIMIT 20`
  ).bind(s.gid).all();
  return json({ user: { login: s.login, avatar: s.avatar }, repo: env.REPO, claims: results });
}

async function login(env, url) {
  const opp = parseInt(url.searchParams.get('opportunity') || '0', 10) || 0;
  const consent = url.searchParams.get('consent') === '1' ? 1 : 0;
  const state = randomId(32);
  const tx = await sign({ state, opp, consent, exp: Math.floor(Date.now() / 1000) + 600 }, env.SESSION_SECRET);
  const gh = new URL('https://github.com/login/oauth/authorize');
  gh.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  gh.searchParams.set('redirect_uri', url.origin + '/api/auth/callback');
  gh.searchParams.set('state', state);
  return redirect(gh.toString(), [setCookie('oauth_tx', tx, 600)]);
}

async function callback(request, env, url) {
  const wipeTx = setCookie('oauth_tx', '', 0);
  const fail = (code) => redirect(`/claim.html?error=${code}`, [wipeTx]);
  const tx = await verify(parseCookies(request).oauth_tx, env.SESSION_SECRET);
  const code = url.searchParams.get('code');
  if (!tx || !code || tx.state !== url.searchParams.get('state')) return fail('state');

  const tokRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'content-type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: url.origin + '/api/auth/callback',
    }),
  });
  const tok = await tokRes.json().catch(() => ({}));
  if (!tok.access_token) return fail('oauth');

  const uRes = await fetch('https://api.github.com/user', {
    headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': UA },
  });
  if (!uRes.ok) return fail('oauth');
  const u = await uRes.json(); // the token is used once and never stored

  const sess = await sign(
    { gid: u.id, login: u.login, avatar: avatarFor(u.id), exp: Math.floor(Date.now() / 1000) + 7 * 86400 },
    env.SESSION_SECRET
  );
  const cookies = [wipeTx, setCookie('session', sess, 7 * 86400)];

  if (tx.opp) {
    const ageDays = (Date.now() - Date.parse(u.created_at)) / 864e5;
    if (ageDays < Number(env.MIN_ACCOUNT_AGE_DAYS || 0)) return redirect('/claim.html?error=young', cookies);
    const r = await createClaim(env, { id: u.id, login: u.login }, tx.opp, tx.consent ? 1 : 0);
    if (r.error) return redirect(`/claim.html?error=${r.error}`, cookies);
  }
  return redirect('/claim.html', cookies);
}

async function createClaim(env, user, oppId, consent) {
  const now = Date.now();
  await expireClaims(env, now);

  const existing = await env.DB.prepare(
    `SELECT id FROM claims WHERE github_id = ? AND status IN ('reserved','submitted')`
  ).bind(user.id).first();
  if (existing) return { id: existing.id, existing: true };

  const opp = await env.DB.prepare(`SELECT id FROM opportunities WHERE id = ? AND status = 'open'`).bind(oppId).first();
  if (!opp) return { error: 'closed' };

  const id = 'hc-' + randomId(10);
  const expires = now + Number(env.CLAIM_HOURS || 48) * 3600 * 1000;
  try {
    // Atomic: the partial UNIQUE index rejects this INSERT if anyone else already holds the opportunity.
    await env.DB.prepare(
      `INSERT INTO claims (id, opportunity_id, github_id, github_login, avatar_url, hall_consent, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`
    ).bind(id, oppId, user.id, user.login, avatarFor(user.id), consent, now, expires).run();
  } catch (e) {
    if (String(e.message || e).includes('UNIQUE')) return { error: 'taken' };
    throw e;
  }
  return { id };
}

/* ---------- GitHub Actions callbacks ---------- */
async function internal(request, env, path) {
  const body = await request.json().catch(() => null);
  if (!body) return json({ error: 'bad_json' }, 400);
  const prNumber = parseInt(body.pr_number, 10);
  if (!prNumber) return json({ error: 'bad_pr' }, 400);
  const now = Date.now();

  if (path === '/api/internal/validate') {
    const bad = (reason, fatal = true) => json({ ok: false, fatal, reason });
    const id = clean(body.contribution_id, 40);
    if (!ID_RE.test(id)) return bad('That is not a valid contribution ID.');
    const claim = await env.DB.prepare(`SELECT * FROM claims WHERE id = ?`).bind(id).first();
    if (!claim) return bad('No reservation exists for this contribution ID.');
    if (String(claim.github_id) !== String(body.github_id))
      return bad('This contribution ID is reserved by a different GitHub account.');
    if (claim.status === 'reserved' && claim.expires_at < now) {
      await env.DB.prepare(`UPDATE claims SET status='expired' WHERE id=? AND status='reserved'`).bind(id).run();
      return bad('This reservation has expired.');
    }
    if (!['reserved', 'submitted'].includes(claim.status)) return bad(`This reservation is ${claim.status}.`);
    if (claim.status === 'submitted' && claim.pr_number !== prNumber)
      return bad('A different pull request is already attached to this reservation.');

    const title = clean(body.title, 80), description = clean(body.description, 280);
    if (title && description) {
      await env.DB.prepare(
        `UPDATE claims SET status='submitted', pr_number=?, pr_url=?, title=?, description=?, submitted_at=? WHERE id=? AND status IN ('reserved','submitted')`
      ).bind(prNumber, clean(body.pr_url, 200), title, description, now, id).run();
    }
    return json({ ok: true, hall_consent: !!claim.hall_consent });
  }

  const claim = await env.DB.prepare(`SELECT * FROM claims WHERE pr_number = ? AND status = 'submitted'`).bind(prNumber).first();
  if (!claim) return json({ ok: true, note: 'no matching submitted claim' });

  if (path === '/api/internal/accept') {
    await acceptClaim(env, claim);
    return json({ ok: true, accepted: claim.id });
  }
  if (path === '/api/internal/closed') {
    const sender = clean(body.sender, 60).toLowerCase();
    if (sender && sender === String(env.OWNER_LOGIN).toLowerCase()) {
      await env.DB.prepare(`UPDATE claims SET status='rejected' WHERE id=? AND status='submitted'`).bind(claim.id).run();
      return json({ ok: true, status: 'rejected' });
    }
    // Closed by the contributor or the validator bot: back to reserved (or expired) so they can resubmit.
    const next = claim.expires_at > now ? 'reserved' : 'expired';
    await env.DB.prepare(`UPDATE claims SET status=?, pr_number=NULL, pr_url=NULL WHERE id=? AND status='submitted'`)
      .bind(next, claim.id).run();
    return json({ ok: true, status: next });
  }
  return json({ error: 'not_found' }, 404);
}

async function acceptClaim(env, claim) {
  const now = Date.now();
  const { n } = await env.DB.prepare(`SELECT COALESCE(MAX(contribution_number), 0) + 1 AS n FROM claims`).first();
  await env.DB.batch([
    env.DB.prepare(`UPDATE claims SET status='accepted', accepted_at=?, contribution_number=? WHERE id=? AND status='submitted'`)
      .bind(now, n, claim.id),
    env.DB.prepare(
      `INSERT OR IGNORE INTO hall (number, github_id, login, avatar_url, contribution_id, title, description, pr_url, accepted_at)
       SELECT contribution_number, github_id, github_login, avatar_url, id, title, description, pr_url, accepted_at
       FROM claims WHERE id=? AND status='accepted' AND hall_consent=1`
    ).bind(claim.id),
    env.DB.prepare(`UPDATE opportunities SET status='completed' WHERE id=?`).bind(claim.opportunity_id),
  ]);
}

/* ---------- owner admin API (Bearer ADMIN_TOKEN) ---------- */
async function admin(request, env, path, method) {
  if (path === '/api/admin/opportunities' && method === 'POST') {
    const b = await request.json().catch(() => ({}));
    const title = clean(b.title, 80), brief = clean(b.brief, 600);
    if (title.length < 3 || brief.length < 10) return json({ error: 'title and brief required' }, 400);
    const r = await env.DB.prepare(`INSERT INTO opportunities (title, brief, status, created_at) VALUES (?, ?, 'open', ?)`)
      .bind(title, brief, Date.now()).run();
    return json({ ok: true, id: r.meta.last_row_id });
  }
  if (path === '/api/admin/claims' && method === 'GET') {
    await expireClaims(env, Date.now());
    const { results } = await env.DB.prepare(`SELECT * FROM claims ORDER BY created_at DESC LIMIT 100`).all();
    return json({ claims: results });
  }
  let m = path.match(/^\/api\/admin\/claims\/(hc-[a-z0-9]{10})\/(accept|reject)$/);
  if (m && method === 'POST') {
    const claim = await env.DB.prepare(`SELECT * FROM claims WHERE id = ?`).bind(m[1]).first();
    if (!claim) return json({ error: 'not_found' }, 404);
    if (m[2] === 'accept') {
      if (claim.status !== 'submitted') return json({ error: 'claim is not submitted' }, 409);
      await acceptClaim(env, claim);
    } else {
      await env.DB.prepare(`UPDATE claims SET status='rejected' WHERE id=? AND status IN ('reserved','submitted')`).bind(m[1]).run();
    }
    return json({ ok: true });
  }
  m = path.match(/^\/api\/admin\/opportunities\/(\d+)\/cancel$/);
  if (m && method === 'POST') {
    await env.DB.prepare(`UPDATE opportunities SET status='cancelled' WHERE id=? AND status='open'`).bind(Number(m[1])).run();
    return json({ ok: true });
  }
  return json({ error: 'not_found' }, 404);
}

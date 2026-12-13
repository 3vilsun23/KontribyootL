document.documentElement.classList.add('js');

const $ = (s) => document.querySelector(s);
const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
};
const fmt = (ms) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
const okUrl = (u, prefix) => (typeof u === 'string' && u.startsWith(prefix) ? u : '#');
const okLogin = (l) => (/^[A-Za-z0-9-]{1,39}$/.test(l) ? l : '');

function renderOpportunity(state) {
  const box = $('#opportunity-body');
  box.replaceChildren();
  const o = state.opportunity;
  if (!o) {
    box.append(
      h('p', { class: 'quiet' }, 'Nothing is open right now. The next opportunity arrives without warning, so come back and look.')
    );
    return;
  }
  box.append(h('h3', {}, o.title), h('p', {}, o.brief));

  if (o.claim_status) {
    const msg = o.claim_status === 'submitted'
      ? 'Claimed, and a contribution is now under review.'
      : `Claimed. The holder's window closes ${new Date(o.claim_expires_at).toLocaleString()}. If it lapses, this opens again.`;
    box.append(h('span', { class: 'status' }, msg));
    return;
  }

  const consent = h('input', { type: 'checkbox', id: 'consent', checked: 'checked' });
  const btn = h('a', { class: 'btn', rel: 'nofollow' }, 'Claim this opportunity');
  const sync = () => btn.setAttribute('href', `/api/auth/login?opportunity=${o.id}&consent=${consent.checked ? 1 : 0}`);
  consent.addEventListener('change', sync);
  sync();
  box.append(
    h('p', {}, h('span', { class: 'pulse' }), `Open now. Claiming it holds it for ${state.claimHours} hours, and you sign in with GitHub to do so.`),
    h('label', { class: 'consent' }, consent, h('span', {}, 'If my contribution is accepted, list my GitHub name and picture in the Hall of Fame.')),
    btn
  );
}

function renderHall(state) {
  $('#stat-contributors').textContent = state.stats.contributors;
  $('#stat-accepted').textContent = state.stats.accepted;
  const list = $('#hall-list');
  list.replaceChildren();
  if (!state.hall.length) {
    list.append(h('p', { class: 'quiet' }, 'The hall is empty. The first name has not been written yet.'));
    return;
  }
  for (const e of state.hall) {
    const login = okLogin(e.login);
    const avatar = okUrl(e.avatar_url, 'https://avatars.githubusercontent.com/');
    list.append(
      h('article', { class: 'entry' },
        h('header', {},
          h('img', { src: avatar, alt: '', width: 54, height: 54, loading: 'lazy' }),
          h('div', {},
            h('a', { class: 'who', href: `https://github.com/${login}`, rel: 'noopener' }, '@' + login),
            h('span', { class: 'num' }, `Contribution No. ${String(e.number).padStart(3, '0')}`))),
        h('h3', {}, e.title),
        h('p', {}, e.description),
        h('footer', {},
          h('time', {}, fmt(e.accepted_at)),
          h('a', { href: okUrl(e.pr_url, 'https://github.com/'), rel: 'noopener' }, 'Pull request')))
    );
  }
}

function renderLayers(state) {
  const ul = $('#layer-list');
  ul.replaceChildren();
  if (!state.layers.length) {
    ul.append(h('li', { class: 'quiet' }, 'Only the original layer exists so far.'));
    return;
  }
  for (const l of state.layers) {
    if (!/^hc-[a-z0-9]{10}$/.test(l.id)) continue;
    ul.append(h('li', {}, h('a', { href: `/c/${l.id}/` }, l.title), h('p', {}, l.description)));
  }
}

function reveal() {
  const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && (e.target.classList.add('in'), io.unobserve(e.target))), { threshold: 0.08 });
  document.querySelectorAll('.reveal').forEach((el) => io.observe(el));
}

(async function init() {
  reveal();
  try {
    const state = await (await fetch('/api/state')).json();
    const repo = `https://github.com/${state.repo}`;
    $('#repo-link').href = repo;
    $('#repo-link-2').href = repo;
    renderOpportunity(state);
    renderHall(state);
    renderLayers(state);
    // newly rendered content may be taller; make sure nothing stays hidden
    reveal();
  } catch {
    $('#opportunity-body').replaceChildren(h('p', { class: 'quiet' }, 'The site could not reach its memory. Try again in a moment.'));
  }
})();

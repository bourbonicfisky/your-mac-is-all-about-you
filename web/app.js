'use strict';

/* ------------------------------------------------------------ helpers ---- */

const $ = id => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter(k => k != null && k !== false));
  return el;
}

const num = n => Number(n).toLocaleString();
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
const fmtDate = (sec, time = true) =>
  new Date(sec * 1000).toLocaleString(undefined, time ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });

// Every read goes through a command in the Rust side of the app (src-tauri).
async function call(command, args) {
  const tauri = window.__TAURI__;
  if (!tauri) throw new Error('This page only works inside the app.');
  try {
    return await tauri.core.invoke(command, args);
  } catch (e) {
    const info = e && typeof e === 'object' ? e : { error: String(e) };
    throw Object.assign(new Error(info.error || 'Something went wrong.'), { hint: info.hint, denied: info.denied });
  }
}

function showError(err) {
  const overlay = $('overlay');
  overlay.hidden = false;
  const again = h('button', { class: 'push', onclick: () => $('reload').click() }, 'Try Again');
  if (!err.denied) {
    overlay.replaceChildren(h('b', null, err.message), err.hint ? h('p', null, err.hint) : null, again);
    return;
  }
  overlay.replaceChildren(
    h('b', null, 'This app needs your permission to read these files'),
    h('p', null, 'Your Mac keeps its knowledge graph behind a privacy setting called Full Disk Access. This app only reads the files: it changes nothing and sends nothing anywhere.'),
    h('ol', null,
      h('li', null, 'Click Open Privacy Settings below.'),
      h('li', null, 'Turn on Your Mac is all about you in the list. If it is not listed, click + and choose it.'),
      h('li', null, 'If your Mac offers to quit and reopen the app, accept. Otherwise come back here and click Try Again.')),
    h('button', { class: 'push primary', onclick: () => call('open_privacy_settings').catch(() => {}) }, 'Open Privacy Settings…'),
    again,
    h('p', { class: 'sub' }, 'You can switch the permission off again whenever you like.'));
}

/* ------------------------------------------------------------ popover ---- */
// One floating panel, used for "where does this come from?" notes and for search results.

let popAnchor = null;

function closePop() {
  if (popAnchor) popAnchor.removeAttribute('aria-expanded');
  popAnchor = null;
  $('pop').hidden = true;
}

function openPop(anchor, nodes, cls) {
  const pop = $('pop');
  const again = popAnchor === anchor && !cls;
  closePop();
  if (again) return;                      // a second click on the same value closes its note
  popAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  pop.className = cls ? `pop ${cls}` : 'pop';
  pop.replaceChildren(...nodes.filter(Boolean));
  pop.hidden = false;
  const a = anchor.getBoundingClientRect(), w = pop.offsetWidth, ht = pop.offsetHeight;
  const below = a.bottom + 6, above = a.top - ht - 6;
  pop.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, cls ? a.right - w : a.left))}px`;
  pop.style.top = `${below + ht > innerHeight - 8 && above > 8 ? above : below}px`;
}

/* -------------------------------------------------------------- kinds ---- */
// Each kind of entity keeps one color and one shape, so identity never rests
// on color alone. Unit-radius outlines, shared by the canvas and the legend.

const SHAPES = {
  circle: 'M1,0A1,1 0 1,1 -1,0A1,1 0 1,1 1,0Z',
  square: 'M-.86,-.86H.86V.86H-.86Z',
  diamond: 'M0,-1.2L1.2,0L0,1.2L-1.2,0Z',
  triDown: 'M-1.15,-.85H1.15L0,1.2Z',
  triUp: 'M-1.15,.85H1.15L0,-1.2Z',
  plus: 'M-.4,-1.1H.4V-.4H1.1V.4H.4V1.1H-.4V.4H-1.1V-.4H-.4Z',
  dot: 'M.7,0A.7,.7 0 1,1 -.7,0A.7,.7 0 1,1 .7,0Z',
};
const KINDS = {
  SB104: { key: 'person', shape: 'circle', one: 'Person', many: 'People' },
  SB2: { key: 'group', shape: 'square', one: 'Group', many: 'Groups' },
  SB472: { key: 'event', shape: 'diamond', one: 'Calendar event', many: 'Calendar events' },
  SB152: { key: 'place', shape: 'triDown', one: 'Place', many: 'Places' },
  SB10: { key: 'org', shape: 'triUp', one: 'Organization', many: 'Organizations' },
  SB144: { key: 'software', shape: 'plus', one: 'App', many: 'Apps' },
};
const KIND_ORDER = Object.keys(KINDS);
const OTHER = { key: 'other', shape: 'dot' };
const kindOf = cls => KINDS[cls] || OTHER;
const PATHS = Object.fromEntries(Object.entries(SHAPES).map(([k, d]) => [k, new Path2D(d)]));

function glyph(cls) {
  const kind = kindOf(cls);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '-1.3 -1.3 2.6 2.6');
  svg.setAttribute('class', `glyph k-${kind.key}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', SHAPES[kind.shape]);
  svg.append(path);
  return svg;
}

/* -------------------------------------------------------------- state ---- */

const S = {
  data: null,
  byId: new Map(),
  out: new Map(),       // id -> edges leaving it
  inc: new Map(),       // id -> edges arriving
  classOn: null,        // Set of class ids shown in the graph
  hideIsolated: true,
  query: '',
  matches: null,        // Set of ids matching the search, or null
  selected: null,
  view: 'overview',
  graphMode: 'near',    // 'near': you and whatever has been opened; 'all': the whole graph
  open: new Set(),      // ids whose connections are shown in 'near' mode
  baseline: new Map(),  // relationship -> scores so many people share that they are probably defaults
  private: false,       // names and personal details blurred
};

const capital = s => s.charAt(0).toUpperCase() + s.slice(1);
const classLabel = cls => (KINDS[cls] ? KINDS[cls].one : capital(S.data.classes[cls] || cls || 'unclassified'));
const predLabel = p => (S.data.predicates[p] || p);

/* --------------------------------------------------------------- load ---- */

async function load() {
  const overlay = $('overlay');
  try {
    const data = await call('load_graph');
    S.data = data;
    S.byId = new Map(data.entities.map(e => [e.id, e]));
    S.out = new Map(); S.inc = new Map();
    for (const edge of data.edges) {
      (S.out.get(edge.s) || S.out.set(edge.s, []).get(edge.s)).push(edge);
      (S.inc.get(edge.t) || S.inc.set(edge.t, []).get(edge.t)).push(edge);
    }
    for (const e of data.entities) {
      const parts = [e.label, classLabel(e.cls)];
      for (const f of e.facts) if (!f.o.startsWith('md:')) parts.push(f.o);
      for (const r of e.rels) for (const f of r.fields) if (!f.o.startsWith('md:')) parts.push(f.o);
      e.blob = parts.join('\n').toLowerCase();
      e.deg = new Set([...(S.out.get(e.id) || []).map(x => x.t), ...(S.inc.get(e.id) || []).map(x => x.s)]).size;
      if (e.cls === 'SB104') summarizePerson(e);
    }
    S.facts = data.entities.reduce((n, e) => n + e.facts.length + e.rels.length, 0);
    S.baseline = findBaselines(data.entities.filter(e => e.cls === 'SB104' && !e.me));
    const me = data.entities.find(e => e.me);
    S.open = new Set([...S.open].filter(id => S.byId.has(id)));
    if (!S.open.size && me) S.open.add(me.id);
    if (!me) S.graphMode = 'all';
    markGraphMode();
    if (!S.classOn) {
      S.classOn = new Set(data.entities.map(e => e.cls));
      S.classOn.delete('SB144');   // hundreds of installed apps; off until asked for
    }
    if (S.selected && !S.byId.has(S.selected)) S.selected = null;
    overlay.hidden = true;
    renderStats();
    renderLegend();
    applySearch();
    rebuildGraph();
    renderDetail();
    renderOverview();
    renderPeople();
  } catch (err) {
    if (S.view !== 'tables') showError(err);
  }
}

function renderStats() {
  const m = S.data.meta;
  $('stats').textContent = m.graphModified ? `Last updated by your Mac ${fmtDate(m.graphModified)}` : '';
  $('stats').title = m.root;
}

/* ------------------------------------------------------ legend + list ---- */

function classesPresent() {
  const counts = new Map();
  for (const e of S.data.entities) counts.set(e.cls, (counts.get(e.cls) || 0) + 1);
  const rank = c => { const i = KIND_ORDER.indexOf(c); return i < 0 ? 99 : i; };
  return [...counts].sort((a, b) => rank(a[0]) - rank(b[0]) || classLabel(a[0]).localeCompare(classLabel(b[0])));
}

function renderLegend() {
  $('legend').replaceChildren(...classesPresent().map(([cls, n]) => {
    const box = h('input', { type: 'checkbox', checked: S.classOn.has(cls) });
    box.addEventListener('change', () => {
      box.checked ? S.classOn.add(cls) : S.classOn.delete(cls);
      renderList();
      rebuildGraph();
    });
    return h('li', null, h('label', { title: cls }, box, glyph(cls), h('span', null, classLabel(cls)), h('span', { class: 'n' }, num(n))));
  }));
}

function applySearch() {
  const q = S.query.trim().toLowerCase();
  S.matches = q ? new Set(S.data.entities.filter(e => e.blob.includes(q)).map(e => e.id)) : null;
  renderList();
  renderPeople();
  requestDraw();
  showResults();
}

// The Overview has nothing to filter, so a search there lists what it found, grouped by kind.
function showResults() {
  const results = $('pop').classList.contains('results') && !$('pop').hidden;
  if (S.view !== 'overview' || !S.matches) { if (results) closePop(); return; }
  const hits = S.data.entities.filter(e => S.matches.has(e.id));
  const nodes = [];
  if (!hits.length) nodes.push(h('p', { class: 'more' }, 'Nothing matches.'));
  for (const [cls] of classesPresent()) {
    const found = hits.filter(e => e.cls === cls).sort((a, b) => (b.me ? 1 : 0) - (a.me ? 1 : 0) || lettered(b) - lettered(a) || a.label.localeCompare(b.label));
    if (!found.length) continue;
    nodes.push(h('h4', null, `${(KINDS[cls] && KINDS[cls].many) || classLabel(cls)} · ${num(found.length)}`));
    for (const e of found.slice(0, 5)) {
      nodes.push(h('button', { class: 'hit', title: e.label, onclick: () => openResult(e) }, glyph(e.cls), h('span', { class: 'name' }, e.label)));
    }
    if (found.length > 5) nodes.push(h('p', { class: 'more' }, `and ${num(found.length - 5)} more`));
  }
  if (hits.length) nodes.push(h('button', { class: 'all', onclick: () => setView('graph') }, `Show all ${num(hits.length)} in the Graph list`));
  openPop($('search'), nodes, 'results');
}

// People open in the People table; everything else opens in the graph.
function openResult(e) {
  closePop();
  if (e.cls !== 'SB104') { select(e.id, true); return; }
  P.set = 'summary';
  setView('people');
  renderPeople();
  select(e.id, false);
  const row = [...$('people-scroll').querySelectorAll('tr[data-id]')].find(tr => tr.dataset.id === e.id);
  if (row) { row.scrollIntoView({ block: 'center' }); row.focus(); }
}

const LIST_CAP = 400;
const lettered = e => (/^\p{L}/u.test(e.label) ? 1 : 0);

function renderList() {
  // A search looks through every kind; otherwise the list follows the legend.
  const items = S.data.entities
    .filter(e => (S.matches ? S.matches.has(e.id) : S.classOn.has(e.cls)))
    .sort((a, b) => (b.me ? 1 : 0) - (a.me ? 1 : 0) || lettered(b) - lettered(a) || a.label.localeCompare(b.label, undefined, { numeric: true }));
  $('list-title').textContent = `${S.matches ? 'Matches' : 'Everything'} · ${num(items.length)}`;
  const rows = items.slice(0, LIST_CAP).map(e => h('li', null,
    h('button', { 'data-id': e.id, 'aria-current': e.id === S.selected ? 'true' : null, title: e.label, onclick: () => select(e.id, true) },
      glyph(e.cls), h('span', { class: 'name' }, e.label), e.me ? h('span', { class: 'badge' }, 'You') : null)));
  if (!items.length) rows.push(h('li', { class: 'more' }, 'Nothing matches.'));
  if (items.length > LIST_CAP) rows.push(h('li', { class: 'more' }, `${num(items.length - LIST_CAP)} more. Search to narrow the list.`));
  $('list').replaceChildren(...rows);
}

function markCurrent() {
  for (const b of $('list').querySelectorAll('button[data-id]')) {
    if (b.dataset.id === S.selected) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  }
}

/* ---------------------------------------------------------- selection ---- */

function select(id, center) {
  S.selected = id && S.byId.has(id) ? id : null;
  const e = S.selected && S.byId.get(S.selected);
  if (e && S.view !== 'graph' && S.view !== 'people') setView('graph');
  let rebuilt = false;
  if (e && !S.classOn.has(e.cls)) { S.classOn.add(e.cls); renderLegend(); renderList(); rebuilt = true; }
  // In the graph's "around you" mode, picking something adds what it connects to.
  if (e && S.view === 'graph' && S.graphMode === 'near' && !S.open.has(e.id)) { S.open.add(e.id); rebuilt = true; }
  if (rebuilt || (e && !sim.index.has(e.id)) || S.hideIsolated) rebuildGraph();
  markCurrent();
  renderDetail();
  showInspector();
  const want = S.selected ? `#e=${S.selected}` : '';
  if (location.hash !== want) history.replaceState(null, '', want || location.pathname);
  if (e && center) centerOn(e.id);
  requestDraw();
}

/* ------------------------------------------------------------- detail ---- */

function sourceNames(mask) {
  const names = [];
  let rest = mask;
  for (const s of S.data.sources) if (mask & s.bit) { names.push(s.name); rest &= ~s.bit; }
  if (rest) names.push(`source ${rest}`);
  return names.join(', ');
}

function entityLink(e) {
  return h('button', { class: 'link', title: classLabel(e.cls), onclick: () => select(e.id, true) }, e.label);
}

function valueNode(o, pred) {
  let m = /^md:(-?\d+)$/.exec(o);
  if (m) {
    const e = S.byId.get(m[1]);
    return e ? entityLink(e) : h('span', { class: 'mono muted', title: 'This item is not in the graph right now' }, o);
  }
  if (/^(SB|CS|nm_)/.test(o) && S.data.classes[o]) return h('span', { title: o }, S.data.classes[o]);
  if (S.data.ranges[pred] === 'dateTime' && /^-?\d+(\.\d+)?$/.test(o)) {
    return h('span', { title: `${o} seconds since 2001-01-01` }, fmtDate(Number(o) + 978307200));
  }
  m = /^_\$!<(.+)>!\$_$/.exec(o);   // Contacts' built-in labels, e.g. _$!<Work>!$_
  if (m) return h('span', { title: o }, m[1]);
  return h('span', null, o);
}

function metaNode(item) {
  const bits = [sourceNames(item.s), `confidence ${item.c.toFixed(2)}`];
  if (item.t) bits.push(fmtDate(item.t, false));
  const src = item.src || [];
  if (!src.length) return h('div', { class: 'meta' }, bits.join(' · '));
  bits.push(plural(src.length, 'source record'));
  const details = h('details', { class: 'meta' }, h('summary', { title: 'Show the records this was derived from' }, bits.join(' · ')));
  details.addEventListener('toggle', () => {
    if (details.open && details.children.length === 1) {
      details.append(h('ul', { class: 'mono' }, src.slice(0, 100).map(s => h('li', null, s)),
        src.length > 100 ? h('li', null, `… ${num(src.length - 100)} more`) : null));
    }
  });
  return details;
}

function collapsible(nodes, limit, noun) {
  if (nodes.length <= limit + 1) return nodes;
  const rest = nodes.slice(limit);
  const btn = h('button', { class: 'showmore' }, `Show ${num(rest.length)} more ${noun}`);
  btn.addEventListener('click', () => btn.replaceWith(...rest));
  return [...nodes.slice(0, limit), btn];
}

function group(title, count, ...kids) {
  return h('section', { class: 'group' }, h('h2', null, h('span', null, title), count != null ? h('span', { class: 'n' }, num(count)) : null), kids);
}

function graphRows() {
  const m = S.data.meta;
  const rows = [
    ['Lasting facts', plural(m.triples.stable, 'row'), 'The table Apple calls stable_graph'],
    ['Events', plural(m.triples.event, 'row'), 'The table Apple calls event_graph'],
    ['Retracted', `${plural(m.triples.expired, 'row')} kept after removal`, 'The expired tables'],
  ];
  if (m.graphState.buildFromScratchTimestamp) rows.push(['Rebuilt from scratch', fmtDate(m.graphState.buildFromScratchTimestamp)]);
  if (m.graphState.expiredTriplesPruneTimestamp) rows.push(['Last cleanup', fmtDate(m.graphState.expiredTriplesPruneTimestamp)]);
  const onto = Object.entries(m.ontology).map(([f, v]) => `${f.replace('.json', '')} ${v}`).join(', ');
  if (onto) rows.push(['Schema version', onto, 'The ontology Apple ships']);
  rows.push(['Folder', m.root]);
  return rows.map(([k, v, tip]) => h('div', { class: 'row', title: tip || null }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v)));
}

function renderNoSelection() {
  return [
    h('div', { class: 'title' }, h('div', null, h('h3', null, 'Nothing Selected'),
      h('div', { class: 'sub' }, 'Click a dot or a name to see everything your Mac holds about it.'))),
    group('Under the hood', null, h('div', { class: 'box' }, graphRows())),
  ];
}

function renderDetail() {
  const el = $('detail');
  const e = S.selected && S.byId.get(S.selected);
  el.scrollTop = 0;
  if (!e) { el.replaceChildren(...renderNoSelection()); return; }

  const parts = [];
  const sub = [classLabel(e.cls)];
  if (e.when) sub.unshift(fmtDate(e.when));
  parts.push(h('div', { class: 'title' }, glyph(e.cls), h('div', null,
    h('h3', null, e.label, e.me ? h('span', { class: 'badge' }, 'You') : null),
    h('div', { class: 'sub' }, sub.join(' · ')))));

  // Relationship scores from entityTagging.db. Scores that many people share
  // exactly are probably the model's starting values, so they are set aside.
  const tags = Object.entries(e.tags || {}).filter(t => t[1] > 0).sort((a, b) => b[1] - a[1]);
  const real = tags.filter(([name, v]) => !isBaseline(name, v));
  const shared = tags.filter(([name, v]) => isBaseline(name, v));
  if (tags.length) {
    const grid = h('div', { class: 'scores' });
    for (const [name, v] of real) {
      const fill = h('div', { class: 'fill' });
      fill.style.width = `${Math.max(0, Math.min(1, v)) * 100}%`;
      grid.append(h('div', null, TAG_LABELS[name] || tagName(name)), h('div', { class: 'track' }, fill), h('div', { class: 'v' }, v.toFixed(2)));
    }
    parts.push(group('Relationship to you', null,
      h('p', { class: 'sub' }, 'How strongly your Mac believes each relationship, from 0 (no) to 1 (certain).'),
      real.length ? h('div', { class: 'box' }, grid) : null,
      shared.length ? h('p', { class: 'sub' },
        `Left out: ${shared.map(([name, v]) => `${tagName(name)} ${v.toFixed(2)}`).join(', ')}. Many people have exactly these scores, so they are probably starting values, not a judgment about this person.`) : null));
  }

  if (e.cls === 'SB104') parts.push(...personPatterns(e));

  // Links to other entities
  const conns = new Map();
  const addConn = (key, title, other, field) => {
    const g = conns.get(key) || conns.set(key, { title, items: new Map() }).get(key);
    if (other && !g.items.has(other.id)) g.items.set(other.id, { other, field });
  };
  for (const edge of S.out.get(e.id) || []) addConn(`o${edge.p}`, predLabel(edge.p), S.byId.get(edge.t));
  for (const edge of S.inc.get(e.id) || []) addConn(`i${edge.p}`, `${predLabel(edge.p)} (seen from the other item)`, S.byId.get(edge.s));
  let total = 0;
  const connNodes = [];
  for (const g of conns.values()) {
    const rows = [...g.items.values()].sort((a, b) => a.other.label.localeCompare(b.other.label)).map(({ other }) =>
      h('div', { class: 'conn' }, glyph(other.cls), entityLink(other),
        h('span', { class: 'sub' }, other.when ? fmtDate(other.when, false) : classLabel(other.cls))));
    total += rows.length;
    connNodes.push(h('div', { class: 'box' }, h('h4', null, `${g.title} · ${num(rows.length)}`), collapsible(rows, 8, 'connections')));
  }
  if (connNodes.length) parts.push(group('Connections', total, connNodes));

  // Plain facts, grouped by predicate
  const byPred = new Map();
  for (const f of e.facts) (byPred.get(f.p) || byPred.set(f.p, []).get(f.p)).push(f);
  const last = p => (p === 'PS102' ? 2 : p === 'PS1' ? 1 : 0);   // "same as" ids are long; keep them at the end
  const preds = [...byPred.keys()].filter(p => !byPred.get(p).every(f => /^md:/.test(f.o) && S.byId.has(f.o.slice(3))))
    .sort((a, b) => last(a) - last(b) || predLabel(a).localeCompare(predLabel(b)));
  const factNodes = [];
  for (const p of preds) {
    const rows = byPred.get(p).sort((a, b) => b.c - a.c).map(f =>
      h('div', { class: 'row' }, h('div', { class: 'k', title: p }, predLabel(p)), h('div', { class: 'v' }, valueNode(f.o, p)), metaNode(f)));
    factNodes.push(...collapsible(rows, 4, `“${predLabel(p)}” values`));
  }
  if (factNodes.length) parts.push(group('Facts', e.facts.length, h('div', { class: 'box' }, factNodes)));

  // Structured facts: one card per reified relationship
  const relGroups = new Map();
  for (const r of e.rels) (relGroups.get(r.p) || relGroups.set(r.p, []).get(r.p)).push(r);
  for (const [p, rels] of [...relGroups].sort((a, b) => predLabel(a[0]).localeCompare(predLabel(b[0])))) {
    const cards = rels.map(r => h('div', { class: 'box', title: r.type ? `${classLabel(r.type)} (${r.type})` : null },
      r.fields.map(f => h('div', { class: 'row' }, h('div', { class: 'k', title: f.p }, predLabel(f.p)), h('div', { class: 'v' }, valueNode(f.o, f.p)))),
      h('div', { class: 'row only-meta' }, metaNode(r))));
    parts.push(group(predLabel(p), rels.length, collapsible(cards, 3, 'entries')));
  }

  if (e.expired && e.expired.length) {
    parts.push(group('Retracted', e.expired.length,
      h('p', { class: 'sub' }, 'Withdrawn by your Mac, but still kept on disk.'),
      h('div', { class: 'box retracted' }, collapsible(e.expired.map(x =>
        h('div', { class: 'row' }, h('div', { class: 'k' }, predLabel(x.rp || x.p)), h('div', { class: 'v' }, valueNode(x.o, x.rp || x.p)),
          h('div', { class: 'meta' }, x.t ? fmtDate(x.t, false) : ''))), 6, 'retracted facts'))));
  }
  parts.push(group('Technical details', null, h('div', { class: 'box' },
    h('div', { class: 'row' }, h('div', { class: 'k' }, 'Identifier'), h('div', { class: 'v mono' }, `md:${e.id}`)),
    h('div', { class: 'row' }, h('div', { class: 'k' }, 'Stored in'), h('div', { class: 'v' }, e.g === 'event' ? 'event_graph' : 'stable_graph')),
    h('div', { class: 'row' }, h('div', { class: 'k' }, 'Kind code'), h('div', { class: 'v mono' }, e.cls || 'none')))));
  el.replaceChildren(...parts);
}

/* ------------------------------------------------------------- people ---- */
// One row per person. The column sets put the same people next to different
// things the system has worked out about them. The time, day and Focus columns
// come from features.db; their meaning here is read from Apple's feature names
// (for example "morningPopularityGivenPerson"), which Apple does not document.

const TAGS = [['family', 'Family'], ['friend', 'Friend'], ['familyAndFriends', 'Family or friend'], ['partner', 'Partner'],
  ['parent', 'Parent'], ['mother', 'Mother'], ['father', 'Father'], ['sibling', 'Sibling'], ['sister', 'Sister'], ['brother', 'Brother'],
  ['child', 'Child'], ['son', 'Son'], ['daughter', 'Daughter'], ['coworker', 'Coworker'], ['alumni', 'Alumni'],
  ['myself', 'Yourself'], ['unknown', 'Unknown']];
const TAG_LABELS = Object.fromEntries(TAGS);
const TIMES = [['morning', 'Morning'], ['afternoon', 'Afternoon'], ['evening', 'Evening'], ['night', 'Night']];
const WEEK = [['weekday', 'Weekdays'], ['weekend', 'Weekends']];
const DAYS = [['monday', 'Mon'], ['tuesday', 'Tue'], ['wednesday', 'Wed'], ['thursday', 'Thu'], ['friday', 'Fri'], ['saturday', 'Sat'], ['sunday', 'Sun']];
const FOCUSES = [['default', 'No Focus'], ['work', 'Work'], ['personalTime', 'Personal'], ['sleep', 'Sleep'], ['driving', 'Driving'],
  ['exercise', 'Fitness'], ['gaming', 'Gaming'], ['mindfulness', 'Mindfulness'], ['reading', 'Reading']];
const APP_NAMES = {
  'com.apple.MobileSMS': 'Messages', 'com.apple.Contacts.Autocomplete': 'Address suggestions', 'com.apple.CalendarUI': 'Calendar',
  'com.apple.InCallService': 'Calls', 'com.apple.mobilephone': 'Phone', 'com.apple.mobilemail': 'Mail', 'com.apple.mail': 'Mail', 'com.apple.facetime': 'FaceTime',
};
const NOTED = [['sameLastName', 'Same last name as you'], ['sharesHomeAddress', 'Shares your home address'], ['sharesWorkAddress', 'Shares your work address'],
  ['iCloudFamilyMember', 'In your iCloud Family'], ['hasBirthday', 'Birthday on file'], ['hasSameEmailDomains', 'Same email domain as you'],
  ['hasSamePrivateEmailDomain', 'Same private email domain as you']];
const MARKS = { favorite: 'Favorite contact', emergency: 'Emergency contact', family: 'iCloud Family' };

const timeKey = k => `${k}PopularityGivenPerson`;
const focusKey = k => `${k}FocusPopularityGivenPerson`;
const hasPatterns = e => !!e.feat && typeof e.feat[timeKey('morning')] === 'number';
const P = { set: 'summary', sort: null, dir: -1 };
const THIN = 10;   // fewer logged interactions than this is too few to show a pattern

// The tagging model gives many people the very same low score for a
// relationship (0.25 "parent", 0.13 "mother"…). A score below the 0.5 line
// that five or more people share exactly is treated as a starting value.
function findBaselines(people) {
  const out = new Map();
  for (const [tag] of TAGS) {
    const seen = new Map();
    for (const e of people) {
      const v = e.tags && e.tags[tag];
      if (v > 0 && v < 0.5) seen.set(v.toFixed(2), (seen.get(v.toFixed(2)) || 0) + 1);
    }
    out.set(tag, new Map([...seen].filter(([, n]) => n >= 5)));
  }
  return out;
}
const sharedBy = (tag, v) => (v > 0 && v < 0.5 && S.baseline.has(tag) && S.baseline.get(tag).get(v.toFixed(2))) || 0;
const isBaseline = (tag, v) => sharedBy(tag, v) > 0;

function summarizePerson(e) {
  let mask = 0;
  for (const f of e.facts) mask |= f.s;
  for (const r of e.rels) mask |= r.s;
  e.from = sourceNames(mask);
  e.handles = emailsOf(e).length + phonesOf(e).length;
  const inc = S.inc.get(e.id) || [];
  e.events = new Set(inc.filter(x => x.p === 'PS232' || x.p === 'PS578').map(x => x.s)).size;
  e.groups = new Set(inc.filter(x => x.p === 'PS753').map(x => x.s)).size;
  const best = TAG_ORDER.map(t => [t, (e.tags && e.tags[t]) || 0]).filter(t => t[1] >= 0.5).sort((a, b) => b[1] - a[1])[0];
  e.guess = e.me ? 'You' : best ? TAG_LABELS[best[0]] : '';
}

function peopleSets() {
  const pattern = (pairs, key, what) => pairs.map(([k, label]) => ({
    key: key(k), label, kind: 'share', title: `Share of your interactions with this person that happened ${what(label)}`,
    get: e => (e.feat && typeof e.feat[key(k)] === 'number' ? e.feat[key(k)] : null),
  }));
  const interactions = { key: 'ix', label: 'Interactions', kind: 'count', title: 'Messages, calls, invitations and address suggestions the system logged', get: e => (e.ix ? e.ix.n : 0) };
  return [
    { id: 'summary', label: 'Summary', sort: 'ix', note: 'Everyone your Mac lists as a person, and how much it knows about each.',
      cols: [
        { key: 'guess', label: 'Apple’s guess', kind: 'text', title: 'The relationship your Mac scores highest, if any reaches 0.5 out of 1', get: e => e.guess },
        interactions,
        { key: 'last', label: 'Last interaction', kind: 'date', get: e => (e.ix ? e.ix.last : null) },
        { key: 'events', label: 'Events together', kind: 'count', title: 'Calendar events on record that list this person', get: e => e.events },
        { key: 'groups', label: 'Groups', kind: 'count', title: 'Group conversations that include this person', get: e => e.groups },
        { key: 'handles', label: 'Phones and emails', kind: 'count', get: e => e.handles },
        { key: 'rel', label: 'Relevance', kind: 'score', title: 'How relevant your Mac rates this person right now, 0 to 1', get: e => (e.rel == null ? null : e.rel) },
        { key: 'from', label: 'Known from', kind: 'text', get: e => e.from },
      ] },
    { id: 'relationships', label: 'Relationships', sort: 'familyAndFriends',
      note: 'How strongly your Mac believes each person is your family, friend, partner and so on: 0 means no, 1 means certain. Greyed scores are shared exactly by many people, so they are probably starting values, not judgments.',
      cols: TAGS.map(([k, label]) => ({ key: k, label, kind: 'score', tag: k, get: e => (e.tags ? e.tags[k] || 0 : null) })) },
    { id: 'time', label: 'Time and day', sort: 'ix', only: hasPatterns,
      note: `When you are in touch with each person: the share of your logged interactions that fell in each part of the day or week. Rows with fewer than ${THIN} interactions are greyed, because that is too few to show a pattern.`,
      cols: [interactions, ...pattern(TIMES, timeKey, l => `in the ${l.toLowerCase()}`), ...pattern(WEEK, timeKey, l => `on ${l.toLowerCase()}`), ...pattern(DAYS, timeKey, l => `on a ${l}`)] },
    { id: 'focus', label: 'Focus', sort: 'ix', only: hasPatterns,
      note: 'Which Focus was on when you were in touch with each person, Sleep included: the share of your logged interactions with them.',
      cols: [interactions, ...pattern(FOCUSES, focusKey, l => (l === 'No Focus' ? 'with no Focus on' : `during ${l} Focus`))] },
  ];
}

function peopleCell(col, v, thin) {
  if (v == null || v === '') return h('td', { class: col.kind === 'text' ? null : 'num' });
  if (col.kind === 'text') return h('td', { title: String(v).length > 28 ? v : null }, v);
  if (col.kind === 'date') return h('td', { class: 'num' }, fmtDate(v, false));
  if (col.kind === 'count') return h('td', { class: v ? 'num' : 'num zero' }, num(v));
  const text = col.kind === 'share' ? `${Math.round(v * 100)}%` : v.toFixed(2);
  const shared = col.tag ? sharedBy(col.tag, v) : 0;
  if (shared) {
    return h('td', { class: 'num base', title: `${num(shared)} people have exactly this score, so it is probably a starting value, not a judgment about this person.` }, text);
  }
  const td = h('td', { class: v ? 'num' : 'num zero' }, text);
  // Shade by magnitude in one hue; the number stays in the text color.
  if (v > 0 && !(thin && col.kind === 'share')) td.style.background = `color-mix(in srgb, var(--accent) ${Math.round(Math.min(1, v) * 42)}%, transparent)`;
  return td;
}

function renderPeople() {
  if (!S.data) return;
  const sets = peopleSets();
  const set = sets.find(x => x.id === P.set) || sets[0];
  $('people-sets').replaceChildren(...sets.map(x => h('button', {
    role: 'tab', 'aria-selected': String(x.id === set.id), onclick: () => { P.set = x.id; P.sort = null; P.dir = -1; renderPeople(); },
  }, x.label)));

  const everyone = S.data.entities.filter(e => e.cls === 'SB104');
  let rows = set.only ? everyone.filter(set.only) : everyone;
  const covered = rows.length;
  if (S.matches) rows = rows.filter(e => S.matches.has(e.id));

  const sortKey = P.sort || set.sort;
  const col = set.cols.find(x => x.key === sortKey);
  const value = e => (sortKey === 'name' ? e.label.toLowerCase() : col ? col.get(e) : null);
  const blank = v => v == null || v === '';
  rows.sort((a, b) => {
    const x = value(a), y = value(b);
    if (blank(x) !== blank(y)) return blank(x) ? 1 : -1;      // people with nothing to show go last either way
    const order = typeof x === 'string' ? x.localeCompare(String(y)) : (x || 0) - (y || 0);
    return order * P.dir || (b.me ? 1 : 0) - (a.me ? 1 : 0) || a.label.localeCompare(b.label);
  });

  // A set where Apple computes the values but every one of them is 0 says more as a sentence than as a table.
  const empty = !!set.only && covered > 0 && everyone.filter(set.only).every(e => set.cols.every(x => x.kind !== 'share' || !x.get(e)));
  let note = set.note;
  if (set.only) note += ` Your Mac has worked these out for ${num(covered)} of ${num(everyone.length)} people.`;
  if (S.matches && !empty) note += ` Showing ${num(rows.length)} that match your search.`;
  $('people-note').textContent = note;
  if (empty) {
    $('people-scroll').replaceChildren(h('p', { class: 'empty' },
      h('b', null, 'Nothing here yet. '),
      `Your Mac keeps these figures for ${num(covered)} people, but every one of them is 0: it has no history of this kind to learn from on this Mac.`));
    return;
  }

  const head = (key, label, kind, title) => {
    const on = sortKey === key;
    return h('th', { class: kind === 'text' || kind === 'name' ? null : 'num', 'aria-sort': on ? (P.dir < 0 ? 'descending' : 'ascending') : null, title: title || null },
      h('button', { onclick: () => { P.dir = on ? -P.dir : (key === 'name' || kind === 'text' ? 1 : -1); P.sort = key; renderPeople(); } }, label));
  };
  const body = rows.map(e => {
    const n = e.ix ? e.ix.n : 0;
    const thin = !!set.only && n < THIN;
    const tr = h('tr', {
      'data-id': e.id, tabindex: '0', class: thin ? 'thin' : null, 'aria-current': e.id === S.selected ? 'true' : null,
      title: thin ? `Only ${plural(n, 'logged interaction')}: too few to show a pattern.` : null,
    },
      h('td', { title: e.label }, h('div', { class: 'cellname' }, glyph(e.cls), h('span', { class: 'name' }, e.label), e.me ? h('span', { class: 'badge' }, 'You') : null)),
      set.cols.map(x => peopleCell(x, x.get(e), thin)));
    const toggle = () => select(e.id === S.selected ? null : e.id, false);
    tr.addEventListener('click', () => { if (!String(getSelection())) toggle(); });
    tr.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); }
      else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        const to = ev.key === 'ArrowDown' ? tr.nextElementSibling : tr.previousElementSibling;
        if (to) to.focus();
      }
    });
    return tr;
  });
  const scroll = $('people-scroll');
  const keep = scroll.scrollTop;
  scroll.replaceChildren(rows.length
    ? h('table', { class: 'people' }, h('thead', null, h('tr', null, head('name', 'Name', 'name'), set.cols.map(x => head(x.key, x.label, x.kind, x.title)))), h('tbody', null, body))
    : h('p', { class: 'empty' }, S.matches ? 'No one matches your search.' : 'Nothing to show here on this Mac.'));
  scroll.scrollLeft = 0;
  scroll.scrollTop = keep;
}

function markPeopleRow() {
  for (const tr of $('people-scroll').querySelectorAll('tr[data-id]')) {
    if (tr.dataset.id === S.selected) tr.setAttribute('aria-current', 'true'); else tr.removeAttribute('aria-current');
  }
}

// What the system has worked out about one person, for the inspector.
function personPatterns(e) {
  const out = [];
  if (e.ix) {
    const apps = Object.entries(e.ix.apps).sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ label: APP_NAMES[id] || id, value: n, title: id }));
    out.push(group('How you interact', e.ix.n,
      h('p', { class: 'sub' }, `${plural(e.ix.n, 'logged interaction')}${e.ix.last ? `, most recently ${fmtDate(e.ix.last)}` : ''}.`),
      h('div', { class: 'box' }, barList(apps))));
  }
  if (hasPatterns(e)) {
    const bars = (pairs, key) => pairs.map(([k, label]) => ({ label, value: e.feat[key(k)] || 0 }));
    const focus = bars(FOCUSES, focusKey).filter(i => i.value);
    out.push(group('When you interact', null,
      h('p', { class: 'sub' }, 'Share of your interactions with this person, by time of day and by day.'
        + ((e.ix ? e.ix.n : 0) < THIN ? ` With only ${plural(e.ix ? e.ix.n : 0, 'logged interaction')}, this is too few to show a real pattern.` : '')),
      h('div', { class: 'box' }, barList(bars(TIMES, timeKey), true)),
      h('div', { class: 'box' }, barList(bars([...WEEK, ...DAYS], timeKey), true)),
      focus.length ? h('div', { class: 'box' }, barList(focus, true)) : null));
  }
  const chips = [];
  for (const m of e.marks || []) chips.push(MARKS[m] || m);
  for (const [k, label] of NOTED) if (e.feat && Number(e.feat[k]) === 1) chips.push(label);
  if (e.feat && e.feat.iCloudFamilyMemberType) chips.push(`Family role: ${String(e.feat.iCloudFamilyMemberType).toLowerCase()}`);
  if (e.rel != null) chips.push(`Relevance now ${e.rel.toFixed(2)}`);
  if (e.relLong != null) chips.push(`Long-term relevance ${e.relLong.toFixed(2)}`);
  if (chips.length) out.push(group('What your Mac noted', null, h('div', { class: 'chips' }, chips.map(c => h('span', { class: 'chip' }, c)))));
  return out;
}

/* ----------------------------------------------------------- overview ---- */

const TAG_ORDER = ['partner', 'mother', 'father', 'parent', 'sister', 'brother', 'sibling', 'child', 'son', 'daughter',
  'family', 'friend', 'familyAndFriends', 'coworker', 'alumni'];
const tagName = t => (TAG_LABELS[t] || t.replace(/([a-z])([A-Z])/g, '$1 $2')).toLowerCase();

function card(title, sub, ...kids) {
  return h('section', { class: 'card' }, h('h3', null, title), sub ? h('p', { class: 'sub' }, sub) : null, kids);
}

// Horizontal bars for a handful of named amounts: one hue, value printed at the end.
function barList(items, percent) {
  const max = percent ? 1 : Math.max(1, ...items.map(i => i.value));
  const grid = h('div', { class: 'scores' });
  for (const item of items) {
    const fill = h('div', { class: 'fill' });
    fill.style.width = `${(item.value / max) * 100}%`;
    grid.append(h('div', { title: item.title || null }, item.label), h('div', { class: 'track' }, fill),
      h('div', { class: 'v' }, percent ? `${Math.round(item.value * 100)}%` : num(item.value)));
  }
  return grid;
}

function entityRow(e, note) {
  return h('div', { class: 'conn' }, glyph(e.cls), entityLink(e), h('span', { class: 'sub' }, note));
}

// Every value an entity holds for a plain predicate, or for one field of a structured one.
function valuesOf(e, pred, field) {
  const raw = field
    ? e.rels.filter(r => r.p === pred).flatMap(r => r.fields.filter(f => f.p === field).map(f => f.o))
    : e.facts.filter(f => f.p === pred).map(f => f.o);
  const seen = new Map();
  for (const v of raw) {
    const clean = v.replace(/^(mailto|tel):/, '').trim();
    if (clean && !seen.has(clean.toLowerCase())) seen.set(clean.toLowerCase(), clean);
  }
  return [...seen.values()];
}

// Phone numbers, counting one number written two ways once.
function phonesOf(e) {
  const seen = new Map();
  for (const v of valuesOf(e, 'PS520', 'PS407')) {
    const digits = v.replace(/\D/g, '').slice(-10) || v;
    if (!seen.has(digits) || v.length > seen.get(digits).length) seen.set(digits, v);
  }
  return [...seen.values()];
}
const emailsOf = e => [...new Set(valuesOf(e, 'PS520', 'PS406').map(v => v.toLowerCase()))];

// The Overview opens with what the system has concluded about you, written as
// sentences. Every underlined value is read from the data; the words around
// them are this app's. Clicking a value says where it came from.
function blank(text, why, action, actionLabel) {
  const b = h('button', { class: 'blank', 'aria-haspopup': 'dialog' }, String(text));
  b.addEventListener('click', () => openPop(b, [
    h('p', null, String(text)),
    h('p', null, why),
    action ? h('button', { class: 'push', onclick: () => { closePop(); action(); } }, actionLabel || 'See the evidence') : null,
  ]));
  return b;
}

// [a, b, c] -> a, b and c
function listed(items) {
  const out = [];
  items.forEach((item, i) => {
    if (i) out.push(i === items.length - 1 ? ' and ' : ', ');
    out.push(item);
  });
  return out;
}

function displayName(type, code) {
  try { return new Intl.DisplayNames(['en'], { type }).of(code) || code; } catch { return code; }
}

const DAY_NAMES = { monday: 'Mondays', tuesday: 'Tuesdays', wednesday: 'Wednesdays', thursday: 'Thursdays', friday: 'Fridays', saturday: 'Saturdays', sunday: 'Sundays' };

function factSheet() {
  const me = S.data.entities.find(e => e.me);
  if (!me) return null;
  const people = S.data.entities.filter(e => e.cls === 'SB104' && !e.me);
  const sure = c => (c == null ? '' : ` Your Mac’s confidence in it is ${c.toFixed(2)} out of 1.`);
  const showPeople = (set, sort) => () => { P.set = set; P.sort = sort; P.dir = -1; setView('people'); renderPeople(); };
  const showMe = () => select(me.id, true);
  const ABOUT_YOU = 'Show Everything About You';
  const IN_PEOPLE = 'Show in People';
  const peopleCount = n => plural(n, 'person').replace('persons', 'people');

  // ---- What the Mac has concluded on its own.
  const concluded = [];
  const who = ['Your Mac thinks you are ', blank(me.label, 'The person your Mac’s knowledge graph marks as the current user.', showMe, ABOUT_YOU)];
  const role = me.facts.find(f => f.p === 'nm_familyMemberType');
  const age = me.facts.find(f => f.p === 'nm_age');
  if (role) {
    const word = role.o.toLowerCase();
    who.push(`, ${/^[aeiou]/.test(word) ? 'an' : 'a'} `, blank(word, `Your role in Family Sharing, as your Mac records it.${sure(role.c)}`, showMe, ABOUT_YOU));
  }
  if (age) who.push(role ? ' of about ' : ', aged about ', blank(age.o, `An age your Mac worked out; it is not something you typed in here.${sure(age.c)}`, showMe, ABOUT_YOU));

  const clauses = [];
  const languages = (S.data.meta.languages || []).slice(0, 3);
  if (languages.length) {
    clauses.push(['uses ', listed(languages.map(l => {
      const name = displayName('language', l.code) + (l.region ? ` (${displayName('region', l.region)})` : '');
      const from = l.sources && l.sources.length ? ` It worked this out from: ${l.sources.join(', ')}.` : '';
      return blank(name, `A language your Mac believes you use.${from}${sure(l.confidence)}`);
    }))]);
  }
  for (const [label, verb] of [['Home', 'lives in'], ['Work', 'works in']]) {
    const rel = me.rels.find(r => r.p === 'PS225' && r.fields.some(f => f.p === 'PS733' && f.o.includes(`<${label}>`)));
    const ref = rel && rel.fields.map(f => /^md:(-?\d+)$/.exec(f.o)).find(Boolean);
    const place = ref && S.byId.get(ref[1]);
    if (!place) continue;
    const town = [valuesOf(place, 'PS317', 'PS453')[0], valuesOf(place, 'PS317', 'PS455')[0]].filter(Boolean).join(', ');
    clauses.push([`${verb} `, blank(town || place.label, `The address your contact card labels ${label}.${sure(rel.c)}`, () => select(place.id, true), 'Show This Place')]);
  }
  const employer = (S.out.get(me.id) || []).filter(x => x.p === 'PS500').map(x => S.byId.get(x.t)).find(Boolean);
  if (employer) clauses.push(['works for ', blank(employer.label, 'The employer your Mac records for you.', () => select(employer.id, true), 'Show This Organization')]);
  if (clauses.length) who.push(', who ', listed(clauses).flat(Infinity));
  who.push('.');
  concluded.push(who);

  const scored = people.filter(e => e.tags);
  const everyone = blank(`${peopleCount(people.length)}`, 'Everyone else your Mac lists as a person.', showPeople('summary', null), IN_PEOPLE);
  if (scored.length) {
    const count = tag => scored.filter(e => e.tags[tag] >= 0.5).length;
    const groups = [['family', 'family'], ['friend', 'friends'], ['coworker', 'coworkers']]
      .map(([tag, noun]) => [tag, noun, count(tag)]).filter(x => x[2]);
    const line = ['It knows ', everyone, ' besides you'];
    if (groups.length) {
      line.push(' and believes ', listed(groups.map(([tag, noun, n], i) => [
        blank(num(n), `People your Mac scores 0.5 or higher, out of 1, as ${noun}. The 0.5 line is this app’s choice.`, showPeople('relationships', tag), IN_PEOPLE),
        `${i ? '' : n === 1 ? ' is' : ' are'} your ${noun}`])).flat(Infinity));
    }
    line.push('.');
    const partners = scored.filter(e => e.tags.partner >= 0.5).sort((a, b) => b.tags.partner - a.tags.partner);
    if (partners.length) {
      line.push(' It thinks ', blank(partners[0].label, `Your Mac scores this person ${partners[0].tags.partner.toFixed(2)} out of 1 as your partner.`, () => select(partners[0].id, true), 'Show This Person'), ' is your partner.');
    }
    concluded.push(line);
  } else {
    concluded.push(['It knows ', everyone, ' besides you.']);
  }

  // ---- What this app counts in the Mac's records. These are totals, not conclusions the Mac states.
  const counted = [];
  const active = people.filter(e => e.ix).sort((a, b) => b.ix.n - a.ix.n);
  if (active.length) {
    const line = ['Its log of messages, calls and invitations has you most in touch with ', listed(active.slice(0, 3).map(e =>
      blank(e.label, `${plural(e.ix.n, 'logged interaction')}, the most recent on ${e.ix.last ? fmtDate(e.ix.last, false) : 'an unknown date'}.`, () => select(e.id, true), 'Show This Person')))];
    const weigh = pairs => pairs.map(([k]) => [k, active.reduce((sum, e) => sum + (hasPatterns(e) ? e.ix.n * (e.feat[timeKey(k)] || 0) : 0), 0)])
      .sort((a, b) => b[1] - a[1])[0];
    const time = weigh(TIMES), day = weigh(DAYS);
    const rough = 'This app added up your Mac’s per-person figures, weighting each person by how often you are in touch. It is a rough total, not something your Mac states.';
    const how = [];
    if (time && time[1] > 0) how.push(['most often in the ', blank(time[0], rough, showPeople('time', timeKey(time[0])), IN_PEOPLE)]);
    if (day && day[1] > 0) how.push(['on ', blank(DAY_NAMES[day[0]], rough, showPeople('time', timeKey(day[0])), IN_PEOPLE)]);
    const apps = new Map();
    for (const e of active) for (const [id, n] of Object.entries(e.ix.apps)) apps.set(id, (apps.get(id) || 0) + n);
    const app = [...apps].sort((a, b) => b[1] - a[1])[0];
    if (app) how.push(['mostly through ', blank(APP_NAMES[app[0]] || app[0], `${plural(app[1], 'logged interaction')} came through this app (${app[0]}), more than any other.`, showPeople('summary', 'ix'), IN_PEOPLE)]);
    if (how.length) line.push(', ', listed(how).flat(Infinity));
    line.push('.');
    counted.push(line);
  }
  const kept = [];
  const emails = emailsOf(me).length, phones = phonesOf(me).length;
  if (emails) kept.push(blank(plural(emails, 'email address').replace('addresss', 'addresses'), 'Email addresses your Mac attaches to you.', showMe, ABOUT_YOU));
  if (phones) kept.push(blank(plural(phones, 'phone number'), 'Phone numbers your Mac attaches to you. The same number written two ways is counted once.', showMe, ABOUT_YOU));
  const line = ['It holds ', blank(plural(me.facts.length + me.rels.length, 'fact'), 'Every separate thing your Mac records about you: names, numbers, addresses, identifiers and more.', showMe, ABOUT_YOU), ' about you'];
  if (kept.length) line.push(', including ', listed(kept));
  line.push('.');
  counted.push(line);

  return h('section', { class: 'card factsheet' },
    h('h3', null, 'What your Mac thinks about you'),
    concluded.map(parts => h('p', null, parts)),
    h('h4', null, 'What its records show'),
    counted.map(parts => h('p', null, parts)),
    h('p', { class: 'sub' }, 'The first part is what your Mac has concluded by itself. The second is this app counting what your Mac has logged. Click any underlined value to see where it comes from. Any of it can be wrong.'));
}

// What is known about controlling this data. Nothing here is guesswork dressed
// up as advice: where a step is unconfirmed, the card says so.
function adviceCard() {
  const expired = S.data.meta.triples.expired;
  const row = (k, ...v) => h('div', { class: 'row' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v));
  return h('section', { class: 'card advice' },
    h('h3', null, 'What you can do about it'),
    h('p', { class: 'sub' }, 'Apple has not documented this store, and no setting is known to switch it off or erase it. This is what is known.'),
    h('div', { class: 'box' },
      row('Check who can read it',
        h('div', null, 'These files sit behind a privacy setting called Full Disk Access. Every app you have given that permission can read everything shown here. Look through the list and switch off what you do not need, this app included once you are done.'),
        h('button', { class: 'push', onclick: () => call('open_privacy_settings').catch(() => {}) }, 'Open Full Disk Access Settings…')),
      row('Limit what feeds it',
        'Apple documents two controls in System Settings, under Siri. Suggestions can be turned off for every app or one at a time. Excluded Apps stops Siri from using what those apps share to personalize your experience. Neither Apple nor the researchers say these shrink this store, so treat them as a reasonable guess, not a fix.'),
      row('Deleting is not erasing',
        `When your Mac withdraws a fact, for example after you delete a contact, it moves it to a “retracted” list instead of removing it. ${num(expired)} retracted ${expired === 1 ? 'entry is' : 'entries are'} still stored on this Mac. How long they are kept is not known.`),
      row('You cannot correct it',
        'As far as anyone has found, there is no way to tell your Mac that one of its conclusions is wrong.')),
    h('p', { class: 'sub' }, 'From the research by Dario Pasquini and Michał Bazyli (8rank) and Apple’s Mac User Guide, checked December 2026.'));
}

function relationshipsCard() {
  const people = [];
  for (const e of S.data.entities) {
    if (e.me || !e.tags) continue;
    const tags = TAG_ORDER.filter(t => e.tags[t] >= 0.5).map(t => [t, e.tags[t]]);
    if (tags.length) people.push({ e, tags, top: Math.max(...tags.map(t => t[1])) });
  }
  const scored = S.data.entities.filter(e => e.tags && Object.keys(e.tags).length).length;
  if (!people.length) {
    return card('Who your Mac thinks they are', scored
      ? `Your Mac has scored ${plural(scored, 'person').replace('persons', 'people')}, none at 0.5 or higher for any relationship.`
      : 'Your Mac holds no relationship scores yet.');
  }
  people.sort((a, b) => b.top - a.top || a.e.label.localeCompare(b.e.label));
  const rows = people.map(({ e, tags }) => entityRow(e, tags.map(([t, v]) => `${tagName(t)} ${v.toFixed(2)}`).join(' · ')));
  return card('Who your Mac thinks they are',
    `People your Mac scores 0.5 or higher, out of 1, for a relationship to you: ${num(people.length)} of the ${num(scored)} it has scored.`,
    h('div', { class: 'box' }, collapsible(rows, 10, 'people')));
}

function sourcesCard() {
  const items = S.data.sources.map(s => {
    let n = 0;
    for (const e of S.data.entities) {
      for (const f of e.facts) if (f.s & s.bit) n++;
      for (const r of e.rels) if (r.s & s.bit) n++;
    }
    return { label: s.name, value: n, title: s.key };
  }).sort((a, b) => b.value - a.value);
  return card('Where facts come from', 'Facts by where your Mac learned them. A fact can have more than one source.', h('div', { class: 'box' }, barList(items)));
}

function confidenceCard() {
  const buckets = [['1.00', c => c >= 0.995], ['0.90 to 0.99', c => c >= 0.895], ['0.80 to 0.89', c => c >= 0.795], ['Below 0.80', () => true]];
  const counts = buckets.map(() => 0);
  // What each source's facts are rated, going by facts that have that one source only.
  const bySource = new Map(S.data.sources.map(s => [s.bit, { name: s.name, n: 0, min: Infinity, max: -Infinity }]));
  for (const e of S.data.entities) {
    for (const f of [...e.facts, ...e.rels]) {
      counts[buckets.findIndex(b => b[1](f.c))]++;
      const src = bySource.get(f.s);
      if (src) { src.n++; src.min = Math.min(src.min, f.c); src.max = Math.max(src.max, f.c); }
    }
  }
  const sources = [...bySource.values()].filter(s => s.n).sort((x, y) => y.max - x.max || y.n - x.n);
  const two = v => v.toFixed(2);
  const same = s => two(s.min) === two(s.max);
  const kids = [h('div', { class: 'box' }, barList(buckets.map((b, i) => ({ label: b[0], value: counts[i] })).filter(i => i.value)))];
  if (sources.length) {
    kids.push(h('h4', null, 'What each source is rated'),
      h('div', { class: 'box rated' }, sources.map(s => h('div', { class: 'row', title: `${plural(s.n, 'fact')} with this as their only source` },
        h('span', { class: 'k' }, s.name), h('span', { class: 'v' }, same(s) ? two(s.max) : `${two(s.min)} to ${two(s.max)}`)))));
    const top = sources.filter(s => two(s.max) === two(sources[0].max)).map(s => s.name);
    kids.push(h('p', { class: 'sub after' }, sources.every(same) && sources.length > 1
      ? ['On this Mac every fact from the same place gets the same rating, with ', listed(top), ' rated highest. ',
        `So the number mostly tells you where a fact came from: a mistyped entry in ${top[0]} is rated as highly as a correct one.`]
      : 'Where a range is shown, your Mac rated facts from the same place differently.'));
  }
  return card('How sure your Mac is',
    'Your Mac attaches a confidence to every fact it stores, from 0 (a guess) to 1 (certain). '
    + 'It is the system’s own rating of how far it trusts a fact, not a check that the fact is true. '
    + 'It is also separate from the relationship scores in People, which a different model produces.',
    kids);
}

function connectedCard() {
  const people = S.data.entities.filter(e => e.cls === 'SB104' && !e.me && e.deg).sort((a, b) => b.deg - a.deg || a.label.localeCompare(b.label)).slice(0, 8);
  if (!people.length) return null;
  return card('Most connected people', 'By how many events, groups and other things they are connected to.',
    h('div', { class: 'box' }, people.map(e => entityRow(e, plural(e.deg, 'connection')))));
}

function groupsCard() {
  const size = e => new Set((S.out.get(e.id) || []).filter(x => x.p === 'PS753').map(x => x.t)).size;
  const groups = S.data.entities.filter(e => e.cls === 'SB2').map(e => ({ e, n: size(e) })).filter(g => g.n)
    .sort((a, b) => b.n - a.n || a.e.label.localeCompare(b.e.label)).slice(0, 6);
  if (!groups.length) return null;
  return card('Largest groups', 'Group conversations and the people in them.',
    h('div', { class: 'box' }, groups.map(g => entityRow(g.e, plural(g.n, 'member')))));
}

function eventsCard() {
  const now = Date.now() / 1000;
  const events = S.data.entities.filter(e => e.when);
  if (!events.length) return null;
  const upcoming = events.filter(e => e.when >= now).sort((a, b) => a.when - b.when).slice(0, 5);
  const recent = events.filter(e => e.when < now).sort((a, b) => b.when - a.when).slice(0, upcoming.length ? 3 : 6);
  const attendees = e => new Set((S.out.get(e.id) || []).filter(x => x.p === 'PS232').map(x => x.t)).size;
  const row = e => entityRow(e, `${fmtDate(e.when)} · ${plural(attendees(e), 'attendee')}`);
  return card('Calendar events', `Your Mac has ${num(events.length)} calendar events on record.`,
    upcoming.length ? [h('h4', null, 'Coming up'), h('div', { class: 'box' }, upcoming.map(row))] : null,
    recent.length ? [h('h4', null, 'Most recent'), h('div', { class: 'box' }, recent.map(row))] : null);
}

function timelineCard() {
  const times = [];
  for (const e of S.data.entities) for (const f of [...e.facts, ...e.rels]) if (f.t) times.push(f.t);
  if (times.length < 2) return null;
  let min = Infinity, max = -Infinity;
  for (const t of times) { if (t < min) min = t; if (t > max) max = t; }
  const DAY = 86400;
  const step = [1, 7, 30, 91, 365].map(d => d * DAY).find(s => (max - min) / s <= 90) || 365 * DAY;
  const unit = { 1: 'day', 7: 'week', 30: '30 days', 91: 'quarter', 365: 'year' }[step / DAY];
  const start = Math.floor(min / step) * step;
  const bins = new Array(Math.floor((max - start) / step) + 1).fill(0);
  for (const t of times) bins[Math.floor((t - start) / step)]++;
  const peak = Math.max(...bins);
  // One huge bar (the day the graph was rebuilt, say) would flatten every other
  // one. When that happens the scale stops just above the runner-up, and the
  // tall bar is drawn broken with its real count printed on it.
  const second = bins.filter(n => n < peak).reduce((a, b) => Math.max(a, b), 0);
  const top = second && peak > second * 3 ? second * 1.25 : peak;
  const chart = h('div', { class: 'columns', role: 'img', 'aria-label': `Facts written per ${unit}. The busiest had ${num(peak)}.` });
  let cut = 0;
  bins.forEach((n, i) => {
    const from = fmtDate(start + i * step, false);
    const col = h('div', { class: 'col', title: `${step === DAY ? from : `${unit === 'week' ? 'Week' : 'Period'} of ${from}`}: ${plural(n, 'fact')}` });
    const bar = h('div', { class: 'bar' });
    bar.style.height = n ? `${Math.max(2, Math.min(1, n / top) * 100)}%` : '0';
    if (n > top) {
      cut++;
      bar.classList.add('cut');
      col.append(h('span', { class: `cutlabel ${i < bins.length / 2 ? 'left' : 'right'}` }, num(n)));
    }
    col.append(bar);
    chart.append(col);
  });
  const note = cut
    ? `The busiest ${unit} had ${num(peak)}, far more than any other, so its bar is cut short and labelled.`
    : `The busiest ${unit} had ${num(peak)}.`;
  return h('section', { class: 'card wide' }, h('h3', null, 'When facts were written'),
    h('p', { class: 'sub' }, `Facts by the ${unit} they were last written. ${note} Hover a bar for its count.`),
    chart, h('div', { class: 'axis' }, h('span', null, fmtDate(min, false)), h('span', null, fmtDate(max, false))));
}

function renderOverview() {
  const m = S.data.meta;
  const lead = 'Read from the personal knowledge graph your Mac keeps about you.' + (m.graphModified ? ` It last changed ${fmtDate(m.graphModified)}.` : '');
  const tiles = classesPresent().map(([cls, n]) => h('div', { class: 'tile' },
    h('div', { class: 'num' }, num(n)), h('div', { class: 'lbl' }, glyph(cls), (KINDS[cls] && KINDS[cls].many) || classLabel(cls))));
  $('overview').replaceChildren(
    h('div', { class: 'ov-head' }, h('h2', null, 'Overview'), h('p', null, lead)),
    factSheet(),
    h('div', { class: 'tiles' }, tiles),
    h('div', { class: 'cards' },
      h('div', null, relationshipsCard(), connectedCard(), groupsCard()),
      h('div', null, sourcesCard(), eventsCard(), confidenceCard(), card('Under the hood', null, h('div', { class: 'box' }, graphRows())))),
    adviceCard(),
    timelineCard());
}

/* -------------------------------------------------------------- graph ---- */

const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const sim = { nodes: [], links: [], index: new Map(), adj: new Map(), pos: new Map(), alpha: 0, spread: 1 };
const view = { k: 1, x: 0, y: 0, w: 0, h: 0, touched: false };
let theme = {};
let raf = 0, hoverId = null, needFit = false;

function readTheme() {
  const probe = document.body.appendChild(document.createElement('span'));
  const v = name => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color; };
  theme = { surface: v('--content'), text: v('--text'), text2: v('--text-2'), axis: v('--edge'), kinds: {} };
  for (const key of ['person', 'group', 'event', 'place', 'org', 'software', 'other']) theme.kinds[key] = v(`--c-${key}`);
  probe.remove();
}

// "Around you" starts from you and grows by one step each time something is
// picked; "Everything" draws the whole graph at once.
function markGraphMode() {
  const me = S.data && S.data.entities.some(e => e.me);
  for (const b of $('graph-mode').children) {
    b.setAttribute('aria-selected', String(b.dataset.mode === S.graphMode));
    if (b.dataset.mode === 'near') b.disabled = !me;
  }
  $('hide-isolated-row').hidden = S.graphMode === 'near';
}

function setGraphMode(mode) {
  const me = S.data && S.data.entities.find(e => e.me);
  if (mode === 'near' && !me) return;
  if (mode === 'near' && S.graphMode === 'near') S.open = new Set([me.id]);   // pressing it again starts over
  S.graphMode = mode;
  markGraphMode();
  view.touched = false;
  rebuildGraph();
  needFit = true;
  requestDraw();
}

function rebuildGraph() {
  if (!S.data) return;
  const near = S.graphMode === 'near' && S.open.size > 0;
  let ents;
  if (near) {
    const show = new Set(S.open);
    for (const id of S.open) {
      for (const x of S.out.get(id) || []) show.add(x.t);
      for (const x of S.inc.get(id) || []) show.add(x.s);
    }
    ents = S.data.entities.filter(e => show.has(e.id) && (S.open.has(e.id) || S.classOn.has(e.cls)));
  } else {
    ents = S.data.entities.filter(e => S.classOn.has(e.cls));
  }
  const ids = new Set(ents.map(e => e.id));
  const seen = new Set();
  const links = [];
  const adj = new Map();
  for (const edge of S.data.edges) {
    if (!ids.has(edge.s) || !ids.has(edge.t)) continue;
    (adj.get(edge.s) || adj.set(edge.s, new Set()).get(edge.s)).add(edge.t);
    (adj.get(edge.t) || adj.set(edge.t, new Set()).get(edge.t)).add(edge.s);
    const key = edge.s < edge.t ? `${edge.s}|${edge.t}` : `${edge.t}|${edge.s}`;
    if (!seen.has(key)) { seen.add(key); links.push({ s: edge.s, t: edge.t }); }
  }
  const total = ents.length;
  if (!near && S.hideIsolated) ents = ents.filter(e => adj.has(e.id) || e.id === S.selected);

  for (const n of sim.nodes) sim.pos.set(n.id, { x: n.x, y: n.y });
  let fresh = 0;
  const nodes = ents.map((e, i) => {
    const deg = adj.has(e.id) ? adj.get(e.id).size : 0;
    const n = { id: e.id, e, deg, r: Math.min(16, 3.5 + 1.6 * Math.sqrt(deg)), x: 0, y: 0, vx: 0, vy: 0, pin: false };
    const p = sim.pos.get(e.id);
    if (p) { n.x = p.x; n.y = p.y; } else { n.fresh = true; n.i = i; fresh++; }
    return n;
  });
  const index = new Map(nodes.map(n => [n.id, n]));
  for (const n of nodes) {
    if (!n.fresh) continue;
    // Start beside an already-placed neighbour when there is one, else on a spiral.
    const near = [...(adj.get(n.id) || [])].map(id => index.get(id)).find(m => m && !m.fresh);
    if (near) { n.x = near.x + (Math.random() - 0.5) * 40; n.y = near.y + (Math.random() - 0.5) * 40; }
    else { const a = n.i * 2.39996, d = 14 * Math.sqrt(n.i + 1); n.x = Math.cos(a) * d; n.y = Math.sin(a) * d; }
  }
  for (const n of nodes) delete n.fresh;

  sim.nodes = nodes;
  sim.spread = nodes.length <= 120 ? 2.4 : 1;   // a small picture gets more room between its dots
  sim.index = index;
  sim.adj = adj;
  sim.links = links.map(l => ({ s: index.get(l.s), t: index.get(l.t) })).filter(l => l.s && l.t);

  const hidden = total - nodes.length;
  $('stage-note').textContent = !nodes.length ? 'Nothing to draw. Turn on a kind in the list on the left.'
    : near ? `Showing ${plural(nodes.length, 'item')} of ${num(S.data.entities.length)}. Click one to add what it connects to.`
      : `${plural(nodes.length, 'item')}, ${plural(sim.links.length, 'connection')}` + (hidden ? ` · ${num(hidden)} with nothing connected are hidden` : '');

  const small = nodes.length <= 120;
  if (fresh > nodes.length * 0.3) {
    sim.alpha = 1;
    for (let i = 0; i < (small ? 400 : 140); i++) tick();   // settle most of the way before the first paint
    if (!view.touched) needFit = true;
  }
  // A small picture that just changed is shown whole again once it settles.
  if (near && fresh) { view.touched = false; needFit = true; sim.refit = true; }
  kick(fresh ? 0.35 : 0.12);
}

function tick() {
  const ns = sim.nodes, n = ns.length, a = sim.alpha;
  for (let i = 0; i < n; i++) {
    const p = ns[i];
    for (let j = i + 1; j < n; j++) {
      const q = ns[j];
      let dx = q.x - p.x, dy = q.y - p.y, d2 = dx * dx + dy * dy;
      if (d2 > 160000 * sim.spread * sim.spread) continue;
      if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
      const f = (110 * sim.spread * sim.spread * a) / d2;
      p.vx -= dx * f; p.vy -= dy * f; q.vx += dx * f; q.vy += dy * f;
    }
  }
  for (const l of sim.links) {
    const s = l.s, t = l.t;
    const dx = t.x + t.vx - s.x - s.vx, dy = t.y + t.vy - s.y - s.vy;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    const k = ((d - 46 * sim.spread) / d) * a / Math.min(s.deg, t.deg);
    const bias = s.deg / (s.deg + t.deg);
    t.vx -= dx * k * bias; t.vy -= dy * k * bias;
    s.vx += dx * k * (1 - bias); s.vy += dy * k * (1 - bias);
  }
  for (const p of ns) {
    if (p.pin) { p.vx = p.vy = 0; continue; }
    p.vx = (p.vx - p.x * 0.03 * a) * 0.6;
    p.vy = (p.vy - p.y * 0.03 * a) * 0.6;
    p.x += p.vx; p.y += p.vy;
  }
  sim.alpha += (0 - a) * 0.022;
}

function kick(alpha) { sim.alpha = Math.max(sim.alpha, alpha); requestDraw(); }
function requestDraw() { if (!raf) raf = requestAnimationFrame(frame); }

function frame() {
  raf = 0;
  if (S.view !== 'graph' || !S.data) return;
  if (sim.alpha > 0.004) { tick(); tick(); requestDraw(); }
  else sim.refit = false;
  if (sim.refit && !view.touched) needFit = true;   // keep a small picture whole while it spreads out
  if (needFit && view.w) { needFit = false; fit(); }
  draw();
}

function resize() {
  const box = $('stage').getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (!box.width || !box.height) return;
  const first = !view.w;
  view.w = box.width; view.h = box.height;
  canvas.width = Math.round(box.width * dpr);
  canvas.height = Math.round(box.height * dpr);
  if (first) { view.x = view.w / 2; view.y = view.h / 2; if (sim.nodes.length && !view.touched) needFit = true; }
  requestDraw();
}

function fit() {
  if (!sim.nodes.length || !view.w) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of sim.nodes) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); }
  const k = Math.min(2, (view.w - 80) / Math.max(1, x1 - x0), (view.h - 80) / Math.max(1, y1 - y0));
  view.k = Math.max(0.05, k);
  view.x = view.w / 2 - ((x0 + x1) / 2) * view.k;
  view.y = view.h / 2 - ((y0 + y1) / 2) * view.k;
  requestDraw();
}

function centerOn(id) {
  const n = sim.index.get(id);
  if (!n || !view.w) return;
  if (S.graphMode === 'near') { requestDraw(); return; }   // the whole picture is already in view
  if (view.k < 0.7) view.k = 1;
  view.x = view.w / 2 - n.x * view.k;
  view.y = view.h / 2 - n.y * view.k;
  view.touched = true;
  needFit = false;
  requestDraw();
}

function zoomAt(sx, sy, factor) {
  const k = Math.max(0.05, Math.min(8, view.k * factor));
  view.x = sx - ((sx - view.x) / view.k) * k;
  view.y = sy - ((sy - view.y) / view.k) * k;
  view.k = k;
  view.touched = true;
  requestDraw();
}

const radius = n => Math.max(2.5, n.r * Math.min(1.8, Math.max(0.55, Math.sqrt(view.k))));

function draw() {
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, view.w, view.h);
  const { k, x: ox, y: oy } = view;
  const sel = S.selected && sim.index.has(S.selected) ? S.selected : null;
  const near = sel ? sim.adj.get(sel) || new Set() : null;
  const lone = !!sel && !near.size;   // nothing connects to it, so there is nothing to set apart
  const inFocus = id => !sel || lone || id === sel || near.has(id);
  const matched = id => !S.matches || S.matches.has(id);

  // links
  ctx.lineWidth = 1;
  ctx.strokeStyle = theme.axis;
  ctx.globalAlpha = (sel && !lone) || S.matches ? 0.16 : 0.6;
  ctx.beginPath();
  for (const l of sim.links) {
    if (sel && (l.s.id === sel || l.t.id === sel)) continue;
    ctx.moveTo(l.s.x * k + ox, l.s.y * k + oy); ctx.lineTo(l.t.x * k + ox, l.t.y * k + oy);
  }
  ctx.stroke();
  if (sel) {
    ctx.strokeStyle = theme.text; ctx.globalAlpha = 0.5; ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (const l of sim.links) {
      if (l.s.id !== sel && l.t.id !== sel) continue;
      ctx.moveTo(l.s.x * k + ox, l.s.y * k + oy); ctx.lineTo(l.t.x * k + ox, l.t.y * k + oy);
    }
    ctx.stroke();
  }

  // nodes, dimmed ones first so the focused ones sit on top
  const order = sim.nodes.slice().sort((a, b) => (inFocus(a.id) && matched(a.id) ? 1 : 0) - (inFocus(b.id) && matched(b.id) ? 1 : 0));
  for (const n of order) {
    const sx = n.x * k + ox, sy = n.y * k + oy, r = radius(n);
    if (sx < -20 || sy < -20 || sx > view.w + 20 || sy > view.h + 20) continue;
    const kind = kindOf(n.e.cls);
    ctx.globalAlpha = (inFocus(n.id) ? 1 : sim.nodes.length <= 120 ? 0.45 : 0.16) * (matched(n.id) ? 1 : 0.2);
    ctx.save();
    ctx.translate(sx, sy); ctx.scale(r, r);
    ctx.lineWidth = 4 / r; ctx.lineJoin = 'round'; ctx.strokeStyle = theme.surface;   // 2px ring in the surface color
    ctx.stroke(PATHS[kind.shape]);
    ctx.fillStyle = theme.kinds[kind.key];
    ctx.fill(PATHS[kind.shape]);
    ctx.restore();
    if (n.id === sel || n.id === hoverId) {
      ctx.globalAlpha = 1; ctx.lineWidth = n.id === sel ? 2 : 1.25; ctx.strokeStyle = theme.text;
      ctx.beginPath(); ctx.arc(sx, sy, r * 1.25 + 3.5, 0, Math.PI * 2); ctx.stroke();
    }
  }

  // labels: selected, hovered and neighbours first, then the best-connected nodes that fit
  ctx.globalAlpha = 1;
  ctx.font = '11px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.lineJoin = 'round';
  const rank = n => (n.id === sel ? 5 : n.id === hoverId ? 4 : sel && near.has(n.id) ? 3 : S.matches && S.matches.has(n.id) ? 2 : 1);
  const few = sim.nodes.length <= 60;    // a small picture has room to name everything
  const cands = S.private ? [] : sim.nodes.filter(n => {
    const rk = rank(n);
    if (rk > 1 || few) return true;
    if (sel || S.matches) return false;
    return n.deg >= 2 && (radius(n) >= 6 || k >= 1.5);
  }).sort((a, b) => rank(b) - rank(a) || b.deg - a.deg);
  const placed = [];
  for (const n of cands) {
    if (placed.length >= 90) break;
    const sx = n.x * k + ox, sy = n.y * k + oy, r = radius(n);
    if (sx < -60 || sy < -20 || sx > view.w + 60 || sy > view.h + 20) continue;
    const text = n.e.label.length > 30 ? `${n.e.label.slice(0, 29)}…` : n.e.label;
    const w = ctx.measureText(text).width + 6, top = sy + r * 1.25 + 3;
    const box = [sx - w / 2, top, sx + w / 2, top + 14];
    const rk = rank(n);
    if (rk < 4 && placed.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
    placed.push(box);
    ctx.lineWidth = 3; ctx.strokeStyle = theme.surface; ctx.strokeText(text, sx, top);
    ctx.fillStyle = rk >= 4 ? theme.text : theme.text2; ctx.fillText(text, sx, top);
  }
}

function nodeAt(sx, sy) {
  let best = null, bestD = Infinity;
  for (const n of sim.nodes) {
    const dx = n.x * view.k + view.x - sx, dy = n.y * view.k + view.y - sy;
    const d = Math.hypot(dx, dy), reach = radius(n) * 1.25 + 5;   // hit target larger than the mark
    if (d <= reach && d < bestD) { best = n; bestD = d; }
  }
  return best;
}

function showTip(n, sx, sy) {
  const tip = $('tooltip');
  if (!n) { tip.hidden = true; return; }
  const bits = [classLabel(n.e.cls), plural(n.deg, 'connection')];
  if (n.e.when) bits.unshift(fmtDate(n.e.when));
  tip.replaceChildren(h('b', null, n.e.label), h('span', null, bits.join(' · ')));
  tip.hidden = false;
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  tip.style.left = `${Math.max(6, Math.min(view.w - tw - 6, sx + 14))}px`;
  tip.style.top = `${sy + 16 + th > view.h ? sy - th - 10 : sy + 16}px`;
}

function initCanvas() {
  let drag = null;
  const local = ev => { const b = canvas.getBoundingClientRect(); return [ev.clientX - b.left, ev.clientY - b.top]; };

  canvas.addEventListener('pointerdown', ev => {
    if (ev.button !== 0) return;
    const [sx, sy] = local(ev);
    drag = { node: nodeAt(sx, sy), sx, sy, moved: false };
    canvas.setPointerCapture(ev.pointerId);
    showTip(null);
  });
  canvas.addEventListener('pointermove', ev => {
    const [sx, sy] = local(ev);
    if (!drag) {
      const n = nodeAt(sx, sy);
      const id = n ? n.id : null;
      if (id !== hoverId) { hoverId = id; requestDraw(); }
      showTip(n, sx, sy);
      return;
    }
    const dx = sx - drag.sx, dy = sy - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true; drag.sx = sx; drag.sy = sy;
    if (drag.node) {
      drag.node.pin = true;
      drag.node.x += dx / view.k; drag.node.y += dy / view.k;
      kick(0.25);
    } else {
      view.x += dx; view.y += dy; view.touched = true; requestDraw();
    }
  });
  const end = ev => {
    if (!drag) return;
    if (drag.node) drag.node.pin = false;
    if (!drag.moved && ev.type === 'pointerup') select(drag.node ? drag.node.id : null, false);
    drag = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => { if (!drag) { hoverId = null; showTip(null); requestDraw(); } });
  canvas.addEventListener('wheel', ev => {
    ev.preventDefault();
    const [sx, sy] = local(ev);
    zoomAt(sx, sy, Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.012 : 0.0018)));
    showTip(null);
  }, { passive: false });

  $('zoom-in').addEventListener('click', () => zoomAt(view.w / 2, view.h / 2, 1.4));
  $('zoom-out').addEventListener('click', () => zoomAt(view.w / 2, view.h / 2, 1 / 1.4));
  $('fit').addEventListener('click', () => { view.touched = false; fit(); });
  for (const b of $('graph-mode').children) b.addEventListener('click', () => setGraphMode(b.dataset.mode));
  new ResizeObserver(resize).observe($('stage'));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readTheme(); requestDraw(); });
}

/* ------------------------------------------------------------- tables ---- */

const T = { loaded: false, db: null, table: null, offset: 0, q: '', limit: 100 };

async function loadDatabases() {
  const side = $('db-list');
  if (!T.loaded) side.replaceChildren(h('p', { class: 'more' }, 'Reading databases…'));
  try {
    const res = await call('list_databases');
    T.loaded = true;
    $('db-title').textContent = `Databases · ${num(res.databases.length)}`;
    side.replaceChildren(...res.databases.map(db => {
      const rows = db.tables.reduce((a, t) => a + (t.rows || 0), 0);
      return h('details', { open: db.path === 'graph.db' || db.path === T.db },
        h('summary', { title: db.path }, h('span', { class: 'name' }, db.path), h('span', { class: 'n' }, db.error ? 'unreadable' : plural(rows, 'row'))),
        db.error ? h('p', { class: 'err' }, db.error) : null,
        db.tables.map(t => h('button', {
          class: 'tbl', 'data-key': `${db.path}\n${t.name}`, title: t.name,
          onclick: () => { T.db = db.path; T.table = t.name; T.offset = 0; T.q = ''; loadTable(true); },
        }, h('span', { class: 'name' }, t.name), h('span', { class: 'n' }, t.rows == null ? '?' : num(t.rows)))));
    }));
    markTable();
  } catch (err) {
    side.replaceChildren(h('p', { class: 'more' }, err.message));
    showError(err);
  }
}

function markTable() {
  for (const b of $('db-list').querySelectorAll('.tbl')) {
    if (b.dataset.key === `${T.db}\n${T.table}`) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  }
}

function cellNode(v) {
  if (v === null) return h('td', { class: 'null' }, 'NULL');
  if (typeof v === 'object') {
    const text = `‹${num(v.$blob)} bytes›${v.preview ? ` ${v.preview}` : ''}`;
    return h('td', { class: 'null', title: text }, text);
  }
  const text = String(v);
  return h('td', { title: text.length > 40 ? text : null }, text);
}

async function loadTable(freshHead) {
  const pane = $('table-pane');
  markTable();
  let res;
  try { res = await call('read_table', { db: T.db, table: T.table, offset: T.offset, limit: T.limit, q: T.q }); }
  catch (err) { pane.replaceChildren(h('p', { class: 'empty' }, h('b', null, err.message), ' ', err.hint || '')); return; }
  if (res.db !== T.db || res.table !== T.table) return;   // a newer request won

  if (freshHead || !pane.querySelector('.table-head')) {
    let timer = 0;
    const filter = h('input', { class: 'search', type: 'search', placeholder: 'Filter', spellcheck: 'false', value: T.q });
    filter.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { T.q = filter.value; T.offset = 0; loadTable(false); }, 250);
    });
    pane.replaceChildren(
      h('div', { class: 'table-head' }, h('h3', { title: `${T.db} › ${T.table}` }, `${T.db} › ${T.table}`), filter,
        h('span', { class: 'sub', id: 'range' }),
        h('button', { class: 'push', id: 'prev', onclick: () => { T.offset = Math.max(0, T.offset - T.limit); loadTable(false); } }, 'Previous'),
        h('button', { class: 'push', id: 'next', onclick: () => { T.offset += T.limit; loadTable(false); } }, 'Next')),
      h('div', { class: 'table-scroll', id: 'table-scroll' }));
  }
  const end = res.offset + res.rows.length;
  $('range').textContent = res.total ? `${num(res.offset + 1)}–${num(end)} of ${num(res.total)}` : 'No rows';
  $('prev').disabled = res.offset === 0;
  $('next').disabled = end >= res.total;
  const scroll = $('table-scroll');
  scroll.replaceChildren(h('table', null,
    h('thead', null, h('tr', null, res.columns.map(c => h('th', null, c)))),
    h('tbody', null, res.rows.map(r => h('tr', null, r.map(cellNode))))));
  scroll.scrollTop = 0;
}

/* --------------------------------------------------------------- boot ---- */

const VIEWS = ['overview', 'people', 'graph', 'tables'];

// The inspector sits beside the graph always, and beside the people table once someone is picked.
function showInspector() {
  const was = $('detail').hidden;
  $('detail').hidden = !(S.view === 'graph' || (S.view === 'people' && !!S.selected));
  markPeopleRow();
  if (was !== $('detail').hidden && S.view === 'graph') resize();
}

function setView(name) {
  closePop();
  S.view = name;
  for (const view of VIEWS) $(`view-${view}`).hidden = view !== name;
  showInspector();
  $('side-graph').hidden = name !== 'graph';
  $('side-tables').hidden = name !== 'tables';
  $('search').hidden = name === 'tables';
  for (const b of $('nav').children) {
    if (b.dataset.view === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  $('overlay').hidden = true;
  if (name === 'tables') { if (!T.loaded) loadDatabases(); }
  else if (!S.data) { $('overlay').hidden = false; $('overlay').replaceChildren(h('p', null, 'Reading the knowledge graph…')); load(); }
  else { resize(); renderStats(); }
}

// Blurs names and personal values everywhere, for screenshots or showing someone.
function setPrivate(on) {
  S.private = on;
  document.body.classList.toggle('private', on);
  $('private').setAttribute('aria-pressed', String(on));
  requestDraw();
}

function fromHash() {
  const m = /^#e=(-?\d+)$/.exec(location.hash);
  if (m && S.byId.has(m[1]) && m[1] !== S.selected) select(m[1], true);
}

readTheme();
initCanvas();
for (const b of $('nav').children) b.addEventListener('click', () => setView(b.dataset.view));
$('private').addEventListener('click', () => setPrivate(!S.private));
$('search').addEventListener('input', ev => { S.query = ev.target.value; if (S.data) applySearch(); });
$('search').addEventListener('focus', () => { if (S.data) showResults(); });
$('search').addEventListener('keydown', ev => {
  const first = $('pop').querySelector('.hit');
  if (!first || $('pop').hidden) return;
  if (ev.key === 'Enter') first.click();
  else if (ev.key === 'ArrowDown') { ev.preventDefault(); first.focus(); }
});
// A note or a results list goes away when you click elsewhere, scroll the page under it, or resize.
addEventListener('pointerdown', ev => {
  if (!popAnchor || $('pop').contains(ev.target) || popAnchor.contains(ev.target)) return;
  closePop();
}, true);
addEventListener('scroll', ev => { if (popAnchor && !$('pop').contains(ev.target)) closePop(); }, true);
addEventListener('resize', closePop);
$('hide-isolated').addEventListener('change', ev => { S.hideIsolated = ev.target.checked; rebuildGraph(); });
$('reload').addEventListener('click', async () => {
  if (S.view === 'tables') { await loadDatabases(); if (T.table) loadTable(false); } else await load();
});
addEventListener('hashchange', fromHash);
addEventListener('keydown', ev => {
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
  if (ev.metaKey && ev.shiftKey && !ev.altKey && !ev.ctrlKey && ev.key.toLowerCase() === 'h') { ev.preventDefault(); setPrivate(!S.private); return; }
  if (ev.key === 'Escape' && popAnchor) { closePop(); return; }
  if (ev.metaKey && !ev.shiftKey && !ev.altKey && !ev.ctrlKey) {
    const key = ev.key.toLowerCase();
    if (key === 'r') { ev.preventDefault(); $('reload').click(); }
    else if ('1234'.includes(key)) { ev.preventDefault(); setView(VIEWS[key - 1]); }
    else if (key === 'f') {
      ev.preventDefault();
      const field = S.view === 'tables' ? document.querySelector('.table-head .search') : $('search');
      if (field) { field.focus(); field.select(); }
    }
    return;
  }
  if (ev.key === 'Escape' && S.view !== 'tables') {
    if (typing) document.activeElement.blur(); else if (S.selected) select(null, false);
  }
});
load().then(fromHash);

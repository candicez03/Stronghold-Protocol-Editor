// 房客页：查看房主工程中的新内容，提交建议。所有内容都用 textContent 显示，不拼接 HTML。
const NAME_KEY = 'sp-guest-name';
const MINE_KEY = 'sp-guest-mine';
const STATUS = { pending: '等房主处理', accepted: '房主已采纳', rejected: '房主没有采用', unknown: '房主那边找不到这条建议（可能换了工程）' };

const main = document.getElementById('main');
let view = null;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

function load(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 无痕模式等情况下无法保存，不影响提交建议
  }
}

async function getJson(url) {
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

async function start() {
  try {
    const data = await getJson('api/view');
    if (!data.open) return closed('房主目前没有开放建议，可以直接回到游戏。');
    if (!data.project) return closed('房主目前没有打开工程，请稍后再来。');
    view = data;
    render();
  } catch (err) {
    closed(`读取失败：${err.message}`);
  }
}

function closed(message) {
  document.getElementById('title').textContent = '给房主提建议';
  main.replaceChildren(el('p', { class: 'notice', text: message }));
  renderMine();
}

function render() {
  const p = view.project;
  document.getElementById('title').textContent = p.name;
  document.getElementById('sub').textContent = `基于${p.version}。查看房主做的内容，觉得哪里不合适可以提建议。`;
  const nameInput = el('input', { id: 'guest-name', maxlength: view.limits.name, autocomplete: 'nickname', placeholder: '例如：小明', value: load(NAME_KEY, '') });
  nameInput.addEventListener('change', () => save(NAME_KEY, nameInput.value.trim()));
  const parts = [
    el('section', { class: 'card who' }, el('label', { for: 'guest-name', text: '称呼（房主看到的名字）' }), nameInput),
  ];
  if (p.bonds.length) parts.push(el('h2', { text: `${p.bonds.some((b) => b.official) ? '盟约' : '新盟约'}（${p.bonds.length}）` }), ...p.bonds.map(bondCard));
  if (p.summons.length) parts.push(el('h2', { text: `新召唤物（${p.summons.length}）` }), ...p.summons.map(summonCard));
  if (p.changes.length) parts.push(el('h2', { text: `改过的官方数值（${p.changes.length}）` }), el('section', { class: 'card' }, el('ul', { class: 'changes' }, p.changes.map(changeRow))));
  if (!p.bonds.length && !p.summons.length && !p.changes.length) parts.push(el('p', { class: 'muted', text: '这个工程还没有改动。' }));
  parts.push(el('h2', { text: '整体建议' }), el('section', { class: 'card' }, suggestBox({ kind: 'general', key: '' }, '整体建议', true)));
  parts.push(el('div', { id: 'mine' }));
  main.replaceChildren(...parts);
  renderMine();
}

function bondCard(b) {
  const members = [
    b.members.length ? `商店干员：${b.members.join('、')}` : null,
    b.diyMembers.length ? `自选干员：${b.diyMembers.join('、')}` : null,
  ].filter(Boolean);
  return el(
    'section',
    { class: 'card' },
    el('h3', {}, b.name, ' ', el('span', { class: 'chip', text: b.kind })),
    el('p', { class: 'muted small', text: `${b.thresholds.join(' / ') || '?'} 人` }),
    members.map((m) => el('p', { class: 'small', text: m })),
    b.desc ? el('pre', { class: 'desc', text: b.desc }) : el('p', { class: 'muted small', text: '还没有效果。' }),
    suggestToggle({ kind: 'bond', key: b.key }, b.official ? `官方盟约“${b.name}”的新效果` : `新盟约“${b.name}”`),
  );
}

function summonCard(s) {
  return el(
    'section',
    { class: 'card summon' },
    s.image ? el('img', { src: s.image.replace(/^\/editor\//, ''), alt: s.name, width: 72, height: 72 }) : null,
    el('div', {},
      el('h3', { text: s.name }),
      el('p', { class: 'muted small', text: s.style + (s.borrowed ? ' · 借用官方召唤物的外观' : '') }),
      s.desc ? el('p', { class: 'small', text: s.desc }) : null,
      el('dl', { class: 'stats' }, s.stats.flatMap((x) => [el('dt', { text: x.label }), el('dd', { text: x.value })])),
      suggestToggle({ kind: 'summon', key: s.key }, `新召唤物“${s.name}”`),
    ),
  );
}

function changeRow(c) {
  return el(
    'li',
    {},
    el('div', {}, el('span', { class: 'chip', text: c.kind }), ' ', el('strong', { text: c.name }), ' · ', c.label),
    el('div', { class: 'small' }, el('span', { class: 'muted', text: c.official }), ' → ', el('strong', { text: c.value })),
    suggestToggle({ kind: 'change', key: c.key }, `${c.name}的${c.label}`),
  );
}

function suggestToggle(target, label) {
  const holder = el('div', { class: 'suggest' });
  const button = el('button', { type: 'button', class: 'link', text: '提建议' });
  button.addEventListener('click', () => {
    holder.replaceChildren(suggestBox(target, label, false, () => holder.replaceChildren(button)));
    holder.querySelector('textarea')?.focus();
  });
  holder.append(button);
  return holder;
}

function suggestBox(target, label, always, onCancel) {
  const area = el('textarea', { rows: 3, maxlength: view.limits.text, placeholder: '例如：6 人档太难凑齐，建议改成 5 人；寒风太频繁' });
  const message = el('p', { class: 'small', role: 'status' });
  const send = el('button', { type: 'button', class: 'primary', text: '提交' });
  send.addEventListener('click', async () => {
    const name = document.getElementById('guest-name')?.value.trim() ?? '';
    const text = area.value.trim();
    if (!name) {
      message.textContent = '请先在顶部填写称呼。';
      document.getElementById('guest-name')?.focus();
      return;
    }
    if (!text) return void (message.textContent = '建议不能为空。');
    save(NAME_KEY, name);
    send.disabled = true;
    message.textContent = '正在提交…';
    try {
      const res = await fetch('api/suggest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: view.project.id, name, target, text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
      const mine = load(MINE_KEY, []);
      mine.unshift({ id: data.id, label, text, at: Date.now(), status: 'pending' });
      save(MINE_KEY, mine.slice(0, 30));
      area.value = '';
      message.textContent = '已提交给房主。';
      renderMine();
      if (!always && onCancel) setTimeout(onCancel, 1200);
    } catch (err) {
      message.textContent = err.message;
    } finally {
      send.disabled = false;
    }
  });
  const row = el('div', { class: 'row' }, send);
  if (!always && onCancel) row.append(el('button', { type: 'button', class: 'link', text: '取消', onclick: onCancel }));
  return el('div', { class: 'box' }, area, row, message);
}

function renderMine() {
  const holder = document.getElementById('mine') ?? main.appendChild(el('div', { id: 'mine' }));
  const mine = load(MINE_KEY, []);
  if (!mine.length) return holder.replaceChildren();
  holder.replaceChildren(
    el('h2', { text: '我提的建议' }),
    el('section', { class: 'card' }, el('ul', { class: 'mine' }, mine.map((m) =>
      el('li', {},
        el('div', {}, el('span', { class: `tag ${m.status}`, text: STATUS[m.status] ?? m.status }), ' ', el('span', { class: 'muted small', text: m.label })),
        el('div', { class: 'small', text: m.text }),
      )))),
  );
}

async function refreshMine() {
  const mine = load(MINE_KEY, []);
  const ids = mine.filter((m) => m.status === 'pending').map((m) => m.id);
  if (!ids.length) return;
  try {
    const { statuses } = await getJson(`api/status?ids=${ids.join(',')}`);
    let changed = false;
    for (const m of mine) {
      if (statuses[m.id] && statuses[m.id] !== m.status) {
        m.status = statuses[m.id];
        changed = true;
      }
    }
    if (changed) {
      save(MINE_KEY, mine);
      renderMine();
    }
  } catch {
    // 下次重试
  }
}

start();
refreshMine();
setInterval(refreshMine, 15000);

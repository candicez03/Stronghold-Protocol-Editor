// 开房：入口的说明、按房主和朋友的位置推荐入口、分享卡片的文字。浏览器和服务端共用，没有副作用。
// 推荐表来自 docs/DESIGN.md §7.2，都是经验判断，还没有逐个地区实测。

/** 房主在哪。 */
export const HOST_PLACES = Object.freeze({ cn: '中国大陆', abroad: '海外（含港澳台）' });
/** 朋友在哪（可多选）。 */
export const FRIEND_PLACES = Object.freeze({ lan: '和我连着同一个 Wi-Fi / 同一个局域网', cn: '在中国大陆', abroad: '在海外（含港澳台）' });

/**
 * 每种入口：要不要注册、实名、花钱，大致能服务哪些朋友。
 * reach 的值：good 一般没问题；maybe 能用但可能慢或不稳；no 基本不行。
 */
export const ENTRANCES = Object.freeze({
  lan: {
    label: '局域网直连',
    short: '同一个 Wi-Fi',
    account: false,
    realName: false,
    money: false,
    reach: { lan: 'good', cn: 'no', abroad: 'no' },
    about: '朋友和你连着同一个 Wi-Fi 时用。最快，不经过任何外部服务。电脑问「是否允许接入」时点允许。',
  },
  cloudflare: {
    label: 'Cloudflare 免注册隧道',
    short: 'Cloudflare',
    account: false,
    realName: false,
    money: false,
    reach: { lan: 'good', cn: 'maybe', abroad: 'good' },
    about: '不用注册、不用花钱，点一下就有一个 https 公网链接。每次开房链接都会变。海外朋友一般很顺；大陆朋友能连上，但晚高峰可能卡，而且大陆的房主自己连 Cloudflare 也不一定稳。第一次用要下载 cloudflared（约 20–55 MB，来自 Cloudflare 官方 GitHub 发布页，下载后校验）。',
  },
  frp: {
    label: '自己的 frp 服务器',
    short: 'frp',
    account: true,
    realName: false,
    money: true,
    reach: { lan: 'good', cn: 'good', abroad: 'good' },
    about: '你自己（或朋友）有一台跑着 frps 的服务器时用：填服务器地址、端口、令牌和一个对外端口。服务器放在香港、日本、新加坡时，大陆和海外的朋友一般都能稳定连上。第一次用要下载 frpc（约 14 MB，来自 frp 官方 GitHub 发布页，下载后校验）。',
  },
});

/** 大陆常用的时区。只看本机设置，不联网。 */
const CN_ZONES = new Set(['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Chungking', 'Asia/Harbin', 'Asia/Urumqi', 'Asia/Kashgar', 'PRC']);

/**
 * 按电脑的时区猜房主在哪（只是默认值，房主可以改）。
 * @param {string} [zone]
 * @returns {'cn'|'abroad'}
 */
export function guessHostPlace(zone) {
  return CN_ZONES.has(String(zone ?? '')) ? 'cn' : 'abroad';
}

/**
 * 推荐开哪些入口。
 * @param {'cn'|'abroad'} host
 * @param {Array<'lan'|'cn'|'abroad'>} friends
 * @returns {{ entrance: keyof typeof ENTRANCES, for: string[], reasons: { who: string, text: string }[], primary: boolean }[]}
 *   reasons：给每类朋友的理由（who 是 lan / cn / abroad）
 */
export function recommend(host, friends) {
  const want = new Set(friends);
  /** @type {Map<string, { entrance: any, for: string[], reasons: { who: string, text: string }[], primary: boolean }>} */
  const picks = new Map();
  const add = (entrance, who, why, primary = true) => {
    const p = picks.get(entrance) ?? { entrance, for: [], reasons: [], primary: false };
    if (!p.for.includes(who)) p.for.push(who);
    p.reasons.push({ who, text: why });
    p.primary ||= primary;
    picks.set(entrance, p);
  };
  if (want.has('lan')) add('lan', 'lan', '直接连你的电脑，最快。');
  if (want.has('abroad')) {
    if (host === 'abroad') add('cloudflare', 'abroad', '你们都在海外，Cloudflare 免注册隧道一般很顺。');
    else {
      add('cloudflare', 'abroad', '可以走 Cloudflare；不过从大陆连 Cloudflare 不一定稳，开好后看一下健康状态。');
      add('frp', 'abroad', '更稳：用一台香港、日本或新加坡的服务器跑 frp 中转（大陆朋友也能用同一台）。', false);
    }
  }
  if (want.has('cn')) {
    if (host === 'abroad') {
      add('cloudflare', 'cn', '免费、点一下就能开，能连上，但晚高峰可能卡。');
      add('frp', 'cn', '要更稳：在香港、日本或新加坡租一台服务器跑 frp 中转（要花钱）。', false);
    } else {
      add('frp', 'cn', '用大陆或香港的 frp 中转服务器最稳（自己租的服务器，或支持标准 frp 的穿透服务，大陆的通常要实名）。');
      add('cloudflare', 'cn', '不想租服务器可以先试 Cloudflare，但从大陆连出去不一定稳。', false);
    }
  }
  return [...picks.values()]
    .map((p) => ({ entrance: p.entrance, for: p.for, reasons: p.reasons, primary: p.primary }))
    .sort((a, b) => Number(b.primary) - Number(a.primary) || ORDER.indexOf(a.entrance) - ORDER.indexOf(b.entrance));
}
const ORDER = ['lan', 'cloudflare', 'frp'];

/** 朋友地区的短名字。 */
export const WHO = Object.freeze({ lan: '同一个 Wi-Fi', cn: '大陆', abroad: '海外' });

/**
 * 分享卡片：一段可以直接贴到微信、QQ、Discord 的文字。
 * @param {{ entrance: string, urls: string[], for?: string[] }[]} open 已经开好的入口和链接
 * @param {{ title?: string }} [o]
 */
/** 房客页（看工程、提建议）的地址：游戏链接后面加 /editor/。 */
export function guestUrl(url) {
  return `${String(url).replace(/\/+$/, '')}/editor/`;
}

/** guests：房主打开了「让朋友提建议」，分享文字里带上房客页的地址。 */
export function shareText(open, { title = '来打卫戍协议', guests = false } = {}) {
  const lines = [`${title}！用浏览器打开下面的链接就能进房间（不用装任何东西）：`];
  for (const e of open) {
    if (!e.urls.length) continue;
    const meta = ENTRANCES[e.entrance];
    const who = (e.for?.length ? e.for : Object.keys(WHO).filter((k) => meta?.reach[k] === 'good')).map((k) => WHO[k]).join('、');
    const name = meta?.short ?? e.entrance;
    lines.push(who ? `· ${who}的朋友${who === name ? '' : `（${name}）`}：` : `· ${name}：`);
    for (const u of e.urls) lines.push(`  ${u}`);
  }
  if (open.filter((e) => e.urls.length).length > 1) lines.push('一个链接打不开或很卡，就换另一个试试。');
  lines.push('第一次进房要下载美术和音频，可能要等一会儿，之后会快很多。');
  const first = open.find((e) => e.urls.length)?.urls[0];
  if (guests && first) lines.push(`想看我做的新内容、给我提建议：在链接后面加 /editor/，比如 ${guestUrl(first)}`);
  return lines.join('\n');
}

/** frp 设置的检查。返回出错的字段和说明，没问题时是空数组。 */
export function checkFrp(s) {
  const problems = [];
  const host = String(s?.serverAddr ?? '').trim();
  if (!host) problems.push({ field: 'serverAddr', message: '请填服务器地址。' });
  else if (!/^[A-Za-z0-9.-]{1,253}$/.test(host) && !/^\[?[0-9A-Fa-f:]+\]?$/.test(host)) problems.push({ field: 'serverAddr', message: '服务器地址只能是域名或 IP（不要带 http:// 和端口）。' });
  for (const [field, label] of [['serverPort', '服务器端口'], ['remotePort', '对外端口']]) {
    const n = Number(s?.[field]);
    if (!Number.isInteger(n) || n < 1 || n > 65535) problems.push({ field, message: `${label}要是 1–65535 之间的整数。` });
  }
  const url = String(s?.publicUrl ?? '').trim();
  if (url && !/^https?:\/\/[^\s/]+(\/\S*)?$/.test(url)) problems.push({ field: 'publicUrl', message: '分享链接要以 http:// 或 https:// 开头。' });
  return problems;
}

/** 字节数的白话写法。 */
export function fmtBytes(n) {
  if (!(n > 0)) return '0';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

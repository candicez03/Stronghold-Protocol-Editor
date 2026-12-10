// 开房：入口说明、按房主和朋友的位置推荐入口、分享卡片的文字。浏览器和服务端共用，没有副作用。
// 推荐表来自 docs/DESIGN.md §7.2，均为经验判断，尚未逐个地区实测。

/** 房主所在地区。 */
export const HOST_PLACES = Object.freeze({ cn: '中国大陆', abroad: '海外（含港澳台）' });
/** 朋友所在地区（可多选）。 */
export const FRIEND_PLACES = Object.freeze({ lan: '和我连着同一个 Wi-Fi / 同一个局域网', cn: '在中国大陆', abroad: '在海外（含港澳台）' });

/**
 * 每种入口：是否需要注册、实名、付费，大致适合哪些朋友。
 * reach 的值：good 一般没有问题；maybe 可用但可能较慢或不稳定；no 基本不可用。
 */
export const ENTRANCES = Object.freeze({
  lan: {
    label: '局域网直连',
    short: '同一个 Wi-Fi',
    account: false,
    realName: false,
    money: false,
    reach: { lan: 'good', cn: 'no', abroad: 'no' },
    about: '适用于朋友和房主连接同一个 Wi-Fi 的情况。速度最快，不经过任何外部服务。系统询问“是否允许接入”时，请点击允许。',
  },
  cloudflare: {
    label: 'Cloudflare 免注册隧道',
    short: 'Cloudflare',
    account: false,
    realName: false,
    money: false,
    reach: { lan: 'good', cn: 'maybe', abroad: 'good' },
    about: '无需注册，免费，一键生成 https 公网链接。每次开房的链接都不同。海外朋友通常连接顺畅；大陆朋友可以连接，但晚高峰可能卡顿，房主在大陆时连接 Cloudflare 也不一定稳定。首次使用需要下载 cloudflared（约 20–55 MB，来自 Cloudflare 官方 GitHub 发布页，下载后会校验）。',
  },
  frp: {
    label: '自己的 frp 服务器',
    short: 'frp',
    account: true,
    realName: false,
    money: true,
    reach: { lan: 'good', cn: 'good', abroad: 'good' },
    about: '适用于房主或朋友有一台运行 frps 的服务器的情况：填写服务器地址、端口、令牌和对外端口。服务器位于香港、日本或新加坡时，大陆和海外的朋友通常都能稳定连接。首次使用需要下载 frpc（约 14 MB，来自 frp 官方 GitHub 发布页，下载后会校验）。',
  },
});

/** 国内常用的时区。只读取本机设置，不联网。 */
const CN_ZONES = new Set(['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Chungking', 'Asia/Harbin', 'Asia/Urumqi', 'Asia/Kashgar', 'PRC']);

/**
 * 按电脑的时区推测房主所在地区（仅作为默认值，房主可以修改）。
 * @param {string} [zone]
 * @returns {'cn'|'abroad'}
 */
export function guessHostPlace(zone) {
  return CN_ZONES.has(String(zone ?? '')) ? 'cn' : 'abroad';
}

/**
 * 推荐开启的入口。
 * @param {'cn'|'abroad'} host
 * @param {Array<'lan'|'cn'|'abroad'>} friends
 * @returns {{ entrance: keyof typeof ENTRANCES, for: string[], reasons: { who: string, text: string }[], primary: boolean }[]}
 *   reasons：针对每类朋友的理由（who 为 lan / cn / abroad）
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
  if (want.has('lan')) add('lan', 'lan', '直接连接房主的电脑，速度最快。');
  if (want.has('abroad')) {
    if (host === 'abroad') add('cloudflare', 'abroad', '双方都在海外，Cloudflare 免注册隧道通常很顺畅。');
    else {
      add('cloudflare', 'abroad', '可以使用 Cloudflare，但从大陆连接 Cloudflare 不一定稳定，打开后请查看连接状态。');
      add('frp', 'abroad', '更稳定：用一台香港、日本或新加坡的服务器运行 frp 中转，大陆朋友也可以使用同一台。', false);
    }
  }
  if (want.has('cn')) {
    if (host === 'abroad') {
      add('cloudflare', 'cn', '免费，一键开启，可以连接，但晚高峰可能卡顿。');
      add('frp', 'cn', '更稳定：在香港、日本或新加坡租一台服务器运行 frp 中转（需要付费）。', false);
    } else {
      add('frp', 'cn', '使用大陆或香港的 frp 中转服务器最稳定，可以是自己租的服务器，也可以是支持标准 frp 的穿透服务（大陆的服务通常需要实名）。');
      add('cloudflare', 'cn', '不想租服务器可以先试试 Cloudflare，但从大陆连接不一定稳定。', false);
    }
  }
  return [...picks.values()]
    .map((p) => ({ entrance: p.entrance, for: p.for, reasons: p.reasons, primary: p.primary }))
    .sort((a, b) => Number(b.primary) - Number(a.primary) || ORDER.indexOf(a.entrance) - ORDER.indexOf(b.entrance));
}
const ORDER = ['lan', 'cloudflare', 'frp'];

/** 朋友地区的简称。 */
export const WHO = Object.freeze({ lan: '同一个 Wi-Fi', cn: '大陆', abroad: '海外' });

/**
 * 分享卡片：一段可以直接贴到微信、QQ、Discord 的文字。
 * @param {{ entrance: string, urls: string[], for?: string[] }[]} open 已开启的入口和链接
 * @param {{ title?: string }} [o]
 */
/** 房客页（查看工程、提交建议）的地址：游戏链接后加 /editor/。 */
export function guestUrl(url) {
  return `${String(url).replace(/\/+$/, '')}/editor/`;
}

/** guests：房主开启了“让朋友提建议”时，分享文字中带上房客页的地址。 */
export function shareText(open, { title = '来打卫戍协议', guests = false } = {}) {
  const lines = [`${title}！用浏览器打开下面的链接即可进入房间，无需安装任何软件：`];
  for (const e of open) {
    if (!e.urls.length) continue;
    const meta = ENTRANCES[e.entrance];
    const who = (e.for?.length ? e.for : Object.keys(WHO).filter((k) => meta?.reach[k] === 'good')).map((k) => WHO[k]).join('、');
    const name = meta?.short ?? e.entrance;
    lines.push(who ? `· ${who}的朋友${who === name ? '' : `（${name}）`}：` : `· ${name}：`);
    for (const u of e.urls) lines.push(`  ${u}`);
  }
  if (open.filter((e) => e.urls.length).length > 1) lines.push('如果一个链接无法打开或很卡，请换另一个。');
  lines.push('首次进入房间需要下载美术和音频，可能需要等待一段时间，之后会快很多。');
  const first = open.find((e) => e.urls.length)?.urls[0];
  if (guests && first) lines.push(`查看我做的新内容并提建议：在链接后加上 /editor/，例如 ${guestUrl(first)}`);
  return lines.join('\n');
}

/** 检查 frp 设置。返回出错的字段和说明，没有问题时为空数组。 */
export function checkFrp(s) {
  const problems = [];
  const host = String(s?.serverAddr ?? '').trim();
  if (!host) problems.push({ field: 'serverAddr', message: '请填写服务器地址。' });
  else if (!/^[A-Za-z0-9.-]{1,253}$/.test(host) && !/^\[?[0-9A-Fa-f:]+\]?$/.test(host)) problems.push({ field: 'serverAddr', message: '服务器地址只能是域名或 IP（不要带 http:// 和端口）。' });
  for (const [field, label] of [['serverPort', '服务器端口'], ['remotePort', '对外端口']]) {
    const n = Number(s?.[field]);
    if (!Number.isInteger(n) || n < 1 || n > 65535) problems.push({ field, message: `${label}必须是 1–65535 之间的整数。` });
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

// 和编辑器服务通信。出错时抛出带中文说明的 Error。

async function request(method, path, body) {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

export const api = {
  state: () => request('GET', 'state'),
  setInstall: (dir) => request('POST', 'install', { dir }),
  createProject: (name, gameVersion) => request('POST', 'projects', { name, gameVersion }),
  openProject: (id) => request('POST', 'projects/open', { id }),
  closeProject: () => request('POST', 'projects/close'),
  updateProject: (patch) => request('POST', 'project', patch),
  list: (kind, q) => request('GET', `list?kind=${encodeURIComponent(kind)}&q=${encodeURIComponent(q || '')}`),
  record: (kind, id) => request('GET', `record?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`),
  change: (change) => request('POST', 'change', change),
  changes: () => request('GET', 'changes'),
  exportPlugin: () => request('POST', 'export'),
  game: () => request('GET', 'game'),
  startGame: () => request('POST', 'game/start'),
  stopGame: () => request('POST', 'game/stop'),
  original: () => request('GET', 'original'),
  downloadOriginal: (kind, parentDir, mirror) => request('POST', 'original/download', { kind, parentDir, mirror }),
  cancelDownload: () => request('POST', 'original/cancel'),
  assets: () => request('GET', 'assets'),
  startAssets: (mirror) => request('POST', 'assets/start', { mirror }),
  cancelAssets: () => request('POST', 'assets/cancel'),
  bondOptions: () => request('GET', 'newbond/options'),
  bond: (key) => request('GET', `newbond?key=${encodeURIComponent(key)}`),
  newBond: (init) => request('POST', 'newbond', { init }),
  updateBond: (key, patch) => request('POST', 'newbond/update', { key, patch }),
  removeBond: (key) => request('POST', 'newbond/remove', { key }),
  summonOptions: () => request('GET', 'newsummon/options'),
  summon: (key) => request('GET', `newsummon?key=${encodeURIComponent(key)}`),
  newSummon: (init) => request('POST', 'newsummon', { init }),
  updateSummon: (key, patch) => request('POST', 'newsummon/update', { key, patch }),
  removeSummon: (key) => request('POST', 'newsummon/remove', { key }),
  aiSettings: () => request('GET', 'ai'),
  saveAiSettings: (s) => request('POST', 'ai/settings', s),
  aiTask: (key, text) => request('POST', 'ai/task', { key, text }),
  aiReply: (key, reply) => request('POST', 'ai/reply', { key, reply }),
  aiRun: (key, text) => request('POST', 'ai/run', { key, text }),
  proposals: () => request('GET', 'proposals'),
  acceptProposal: (id) => request('POST', 'proposals/accept', { id }),
  rejectProposal: (id) => request('POST', 'proposals/reject', { id }),
  proposalToAi: (id) => request('POST', 'proposals/to-ai', { id }),
  pendingCount: () => request('GET', 'proposals/count'),
  room: () => request('GET', 'room'),
  roomStart: (id) => request('POST', 'room/start', { id }),
  roomStop: (id) => request('POST', 'room/stop', { id }),
  roomFrp: (settings) => request('POST', 'room/frp', settings),
  roomMirror: (on) => request('POST', 'room/mirror', { on }),
  roomGuests: (on) => request('POST', 'room/guests', { on }),
};

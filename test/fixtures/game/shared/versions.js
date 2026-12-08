// 测试用的假原版：只提供编辑器读取的导出项，内容是编造的。
export const LOBBY_DEFAULT_VERSION = 'demo@B';
export const VERSIONS = [
  { id: 'demo', season: 'demo', family: 'covenant', label: '演示上半', roomModes: ['solo'], dir: '' },
  { id: 'demo@B', season: 'demo', family: 'covenant', label: '演示下半', roomModes: ['solo'], dir: 'versions/demo-b/' },
  { id: 'demo@C', season: 'demo', family: 'covenant', label: '没有数据的版本', roomModes: ['solo'], dir: 'versions/missing/' },
];

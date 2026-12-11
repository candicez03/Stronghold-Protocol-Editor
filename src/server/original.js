// 编辑器对应的原版版本。CI 的集成测试和“下载原版”都使用此处的固定版本。
// 下载的包用此处记录的 SHA-256 校验（取自原版 Release 页面），通过镜像下载时内容也不会被替换。
export const ORIGINAL = Object.freeze({
  repo: 'sganggs/Stronghold-Protocol',
  tag: 'v0.4.2',
  /** 压缩包中的顶层文件夹 */
  folder: 'Stronghold-Protocol',
  packages: Object.freeze({
    full: Object.freeze({
      file: 'Stronghold-Protocol-v0.4.2.zip',
      size: 1199194087,
      sha256: '05266fd656c7b1fe8f43faddf60480293d34e170576b3deb87faf447a4f4def3',
      label: '完整包',
      note: '包含美术、音频、战场场景和官方特效，下载后即可游玩。推荐。',
    }),
    lite: Object.freeze({
      file: 'Stronghold-Protocol-v0.4.2-lite.zip',
      size: 32221401,
      sha256: '48ff08a7af6be6863d56219e85ecf24d161bdaedff8b35fea549277f08716f15',
      label: '精简包',
      note: '首次启动游戏时再下载美术和音频。不含官方战场场景和特效，棋盘使用金属地块。',
    }),
  }),
});

/** GitHub 下载地址 */
export function packageUrl(kind) {
  const pkg = ORIGINAL.packages[kind];
  return `https://github.com/${ORIGINAL.repo}/releases/download/${ORIGINAL.tag}/${pkg.file}`;
}

/** 国内网络使用的 GitHub 下载加速前缀（与原版 tools/setup.mjs 的镜像选项一致）。内容仍按 SHA-256 校验。 */
export const GITHUB_MIRROR = 'https://gh-proxy.com/';

# 版权与使用声明（NOTICE）

**Stronghold-Protocol-Editor** 是网页同人复刻「卫戍协议：盟约」（[sganggs/Stronghold-Protocol](https://github.com/sganggs/Stronghold-Protocol)）的**非官方**内容编辑器，与原版作者、上海鹰角网络科技有限公司（Hypergryph）、Yostar 及其关联方**没有任何关联**，也未获得其授权或认可。

## 1. 代码许可证：GPL-3.0-or-later

Copyright (C) 2026 Stronghold-Protocol-Editor contributors

本项目自己编写的源代码与文档以 **GNU 通用公共许可证第 3 版或（由你选择）任何更新版本**（GPL-3.0-or-later）发布，全文见 [LICENSE](LICENSE)。

通过 npm 安装的第三方库各自保留原许可证。

编辑器运行时会调用用户电脑上原版安装里的模块（例如插件校验），原版同样以 GPL-3.0-or-later 发布。本仓库和发布包不包含原版的任何文件。

安装包里带了一份官方发布的 [Node.js](https://nodejs.org/)（MIT 许可证及其附带的第三方许可证，全文在安装包的 `resources/node/LICENSE`），用来运行原版游戏服务器。它不在本仓库里，打包时由 `scripts/fetch-node.mjs` 从 nodejs.org 下载，按固定的 SHA-256 校验。

### 附加许可（GPL-3.0 第 7 条）：导出的插件

用编辑器做的插件属于做插件的人，不受编辑器的 GPL 约束：

- 编辑器导出插件时写进插件文件夹的文件（`plugin.json`、`README.md`、`data/`、`dsl/`、`assets/`、`sim/index.js` 等），包括其中从编辑器源代码里复制过去的部分（例如 `sim/index.js` 的脚本框架），你都可以按自己选的条款使用、修改和发布。编辑器的「工程设置」里可以选许可证，默认 CC-BY-4.0。
- 这条附加许可只针对本项目作者对这些文件拥有的权利。它不授予游戏素材和数据的任何权利（见第 2 节），也不改变原版代码的许可证。
- 编辑器本身，以及拿这些生成代码当模板、再去生成插件的软件，不适用这条附加许可，仍然按 GPL-3.0-or-later。

> Additional permission under GNU GPL version 3 section 7: As a special exception, the files that
> Stronghold-Protocol-Editor writes into a plugin it exports — including any parts of them copied from the
> Program's own source code — may be used, modified and distributed under terms of your choice. This exception
> covers only the rights held by the licensors of this Program. It grants no rights in game assets or game data
> (see section 2) and does not change the license of the original game's code. It does not apply to the Program
> itself, nor to a program that uses those generated files, or modified versions of them, as templates for
> generating plugins.

## 2. 游戏素材与数据

《明日方舟》及「卫戍协议」的名称、角色、美术、模型、音频、文本和游戏数据的著作权归上海鹰角网络科技有限公司及其授权方所有，**不在本项目的 GPL 授权范围内**，本项目也无权就它们向任何人授予任何权利。

- 本仓库和发布包**不包含**任何游戏素材或游戏数据。编辑器只读取用户自己安装的原版里已有的数据。
- 编辑器导出的插件**不包含**官方文件；需要用到官方模型或图片时，插件只记录引用。
- 这些素材和数据的权利人没有授权任何商业使用，所以包含或依赖它们的东西都**仅限非商业用途**：用本软件制作的插件、开的房间、截图、录像和直播，都不得出售、付费分发、收费开房、植入广告，也不得开启创作激励、充电等盈利功能。
- GPL 本身允许商业使用本项目的**代码**；上面的限制针对的是不属于本项目的游戏素材与数据。

## 3. 运行时下载的第三方程序

下面这些程序不在本仓库和发布包里，只在用户用到对应功能时，由编辑器从它们官方的 GitHub 发布页下载，按固定的 SHA-256 校验后使用：

| 程序 | 用途 | 许可证 | 来源 |
|---|---|---|---|
| 原版「卫戍协议：盟约」网页复刻 | 没装原版时下载官方 Release | GPL-3.0-or-later（游戏素材另见原版 NOTICE） | [sganggs/Stronghold-Protocol](https://github.com/sganggs/Stronghold-Protocol/releases) |
| cloudflared | 开房的 Cloudflare 免注册隧道 | Apache-2.0 | [cloudflare/cloudflared](https://github.com/cloudflare/cloudflared/releases) |
| frpc | 开房时连接自己的 frp 服务器 | Apache-2.0 | [fatedier/frp](https://github.com/fatedier/frp/releases) |

使用 Cloudflare 隧道时，朋友的流量会经过 Cloudflare 的服务器，适用 Cloudflare 自己的服务条款。

## 4. 第三方资料

从社区资料站（例如 PRTS）导入的文字和数值会注明来源，并遵守该站点的许可条款。

## 5. 权利人通知与删除

如果你是相关权利人，认为本项目的任何内容不妥，请在本仓库提交 Issue，或通过 GitHub 联系维护者 [@candicez03](https://github.com/candicez03)，我们会尽快删除相关内容，必要时下架发布包乃至整个仓库。

## 6. 免责声明

- 本项目按「原样」提供，**不附带任何明示或暗示的担保**（见 LICENSE 第 15、16 条）。
- 开房、使用第三方隧道服务、把插件发给别人的风险，包括网络安全和当地法律法规，由使用者自行承担。

---

**English summary.** Unofficial, non-commercial content editor for the Stronghold Protocol fan remake; not
affiliated with or endorsed by the original author, Hypergryph or Yostar. The editor's own code is GPL-3.0-or-later,
with an additional permission (above) that lets plugin authors license the files the editor exports under terms of
their choice. All Arknights names, art, models, audio and data are © Hypergryph / Yostar and their licensors, are
**not** covered by the GPL and may be used for non-commercial purposes only. cloudflared and frpc (Apache-2.0) and
the original game release are downloaded at runtime from their official GitHub releases and are not distributed
with the editor. Maintainer: [@candicez03](https://github.com/candicez03). No warranty of any kind.

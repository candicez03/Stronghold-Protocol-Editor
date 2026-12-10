# 版权与使用声明

Stronghold-Protocol-Editor 是网页同人复刻“卫戍协议：盟约”（[sganggs/Stronghold-Protocol](https://github.com/sganggs/Stronghold-Protocol)）的非官方内容编辑器，与原版作者、上海鹰角网络科技有限公司（Hypergryph）、Yostar 及其关联方均无关联，也未获得其授权或认可。

## 1. 代码许可证：GPL-3.0-or-later

Copyright (C) 2026 Stronghold-Protocol-Editor contributors

本项目自行编写的源代码和文档以 GNU 通用公共许可证第 3 版或（由使用者选择）任何更新版本（GPL-3.0-or-later）发布，全文见 [LICENSE](LICENSE)。

通过 npm 安装的第三方库保留各自的许可证。

编辑器运行时会调用用户电脑上原版安装中的模块（例如插件校验）。原版同样以 GPL-3.0-or-later 发布。本仓库和发布包不包含原版的任何文件。

安装包内附带一份官方发布的 [Node.js](https://nodejs.org/)，用于运行原版游戏服务器。Node.js 采用 MIT 许可证，并附带其第三方许可证，全文见安装包中的 `resources/node/LICENSE`。Node.js 不在本仓库中，打包时由 `scripts/fetch-node.mjs` 从 nodejs.org 下载，并按固定的 SHA-256 校验。

### 附加许可（GPL-3.0 第 7 条）：导出的插件

用编辑器制作的插件归插件作者所有，不受编辑器的 GPL 约束：

- 编辑器导出插件时写入插件文件夹的文件（`plugin.json`、`README.md`、`data/`、`dsl/`、`assets/`、`sim/index.js` 等），包括其中从编辑器源代码复制的部分（例如 `sim/index.js` 的脚本框架），插件作者可以按自己选择的条款使用、修改和发布。编辑器的 **工程设置** 中可以选择许可证，默认为 CC-BY-4.0。
- 本附加许可仅涉及本项目作者对上述文件拥有的权利。本附加许可不授予游戏素材和数据的任何权利（见第 2 节），也不改变原版代码的许可证。
- 编辑器本身，以及以这些生成代码为模板再生成插件的软件，不适用本附加许可，仍按 GPL-3.0-or-later 发布。

> Additional permission under GNU GPL version 3 section 7: As a special exception, the files that
> Stronghold-Protocol-Editor writes into a plugin it exports — including any parts of them copied from the
> Program's own source code — may be used, modified and distributed under terms of your choice. This exception
> covers only the rights held by the licensors of this Program. It grants no rights in game assets or game data
> (see section 2) and does not change the license of the original game's code. It does not apply to the Program
> itself, nor to a program that uses those generated files, or modified versions of them, as templates for
> generating plugins.

## 2. 游戏素材与数据

《明日方舟》及“卫戍协议”的名称、角色、美术、模型、音频、文本和游戏数据，著作权归上海鹰角网络科技有限公司及其授权方所有，不在本项目的 GPL 授权范围内。本项目无权就这些内容向任何人授予任何权利。

- 本仓库和发布包不包含任何游戏素材或游戏数据。编辑器只读取用户自行安装的原版中已有的数据。
- 编辑器导出的插件不包含官方文件。需要使用官方模型或图片时，插件只记录引用。
- 权利人没有授权任何商业使用，因此包含或依赖这些素材和数据的内容仅限非商业用途。用本软件制作的插件、开设的房间、截图、录像和直播，均不得出售、付费分发、收费开房、植入广告，也不得开启创作激励、充电等盈利功能。
- GPL 本身允许商业使用本项目的代码。上述限制针对的是不属于本项目的游戏素材与数据。

## 3. 运行时下载的第三方程序

以下程序不在本仓库和发布包中。只有在用户使用对应功能时，编辑器才会从其官方 GitHub 发布页下载，并按固定的 SHA-256 校验后使用。

| 程序 | 用途 | 许可证 | 来源 |
|---|---|---|---|
| 原版“卫戍协议：盟约”网页复刻 | 未安装原版时下载官方 Release | GPL-3.0-or-later（游戏素材见原版 NOTICE） | [sganggs/Stronghold-Protocol](https://github.com/sganggs/Stronghold-Protocol/releases) |
| cloudflared | 开房时的 Cloudflare 免注册隧道 | Apache-2.0 | [cloudflare/cloudflared](https://github.com/cloudflare/cloudflared/releases) |
| frpc | 开房时连接自建的 frp 服务器 | Apache-2.0 | [fatedier/frp](https://github.com/fatedier/frp/releases) |

使用 Cloudflare 隧道时，朋友的流量会经过 Cloudflare 的服务器，适用 Cloudflare 的服务条款。

## 4. 第三方资料

从社区资料站（例如 PRTS）导入的文字和数值会注明来源，并遵守该站点的许可条款。

## 5. 权利人通知与删除

相关权利人如认为本项目的任何内容不妥，请在本仓库提交 Issue，或通过 GitHub 联系维护者 [@candicez03](https://github.com/candicez03)。我们会尽快删除相关内容，必要时下架发布包乃至整个仓库。

## 6. 免责声明

- 本项目按“原样”提供，不附带任何明示或暗示的担保，见 LICENSE 第 15、16 条。
- 开房、使用第三方隧道服务、向他人分发插件的风险，包括网络安全和当地法律法规方面的风险，由使用者自行承担。

---

**English summary.** Unofficial, non-commercial content editor for the Stronghold Protocol fan remake; not
affiliated with or endorsed by the original author, Hypergryph or Yostar. The editor's own code is GPL-3.0-or-later,
with an additional permission (above) that lets plugin authors license the files the editor exports under terms of
their choice. All Arknights names, art, models, audio and data are © Hypergryph / Yostar and their licensors, are
**not** covered by the GPL and may be used for non-commercial purposes only. cloudflared and frpc (Apache-2.0) and
the original game release are downloaded at runtime from their official GitHub releases and are not distributed
with the editor. Maintainer: [@candicez03](https://github.com/candicez03). No warranty of any kind.

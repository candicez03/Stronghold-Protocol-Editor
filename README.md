# Stronghold-Protocol-Editor

「卫戍协议：盟约」网页复刻（[sganggs/Stronghold-Protocol](https://github.com/sganggs/Stronghold-Protocol)）的非官方内容编辑器：可视化修改策略、盟约、敌人与召唤物，可选加入AI辅助，产出插件。

> **状态**：开发中，目标版本 1.0.0。进度见 [docs/ROADMAP.md](docs/ROADMAP.md)。

## 它是什么

- 一个独立软件，唯一的产物是原版插件系统能直接加载的插件。不修改原版代码。
- 面向懂游戏机制、但不写代码的玩家：界面上用游戏里的说法改数值，不出现 JSON。
- 房主一台电脑运行编辑器和游戏，朋友打开链接就能加入、一起提修改建议，由房主批准。
- 不附带原版代码，也不附带任何游戏素材：使用你电脑上已经装好的原版，或由编辑器下载原版的官方 Release。

本项目与原版作者、上海鹰角网络科技有限公司（Hypergryph）、Yostar 及其关联方**没有任何关联**，也未获得其授权或认可。

## 下载

正式版发布后，在 [Releases](https://github.com/candicez03/Stronghold-Protocol-Editor/releases) 下载：

- **macOS**（Intel 和 Apple 芯片通用）：`…-mac-universal.dmg`，打开后把应用拖进「应用程序」。
- **Windows**（64 位）：`…-win-x64.exe`，双击安装。

第一次打开编辑器时，选择电脑上已经装好的原版 0.4.x 所在的文件夹；还没有原版的话，编辑器可以替你下载原版作者发布的官方 Release（完整包约 1.1 GB，或精简包约 31 MB，下载后按官方校验码检查），国内网络可以勾选加速。用编辑器启动游戏不需要另装 Node.js。

安装包没有购买开发者证书签名，系统第一次会拦一下，放行一次以后就正常了：

- **macOS**：提示「无法验证开发者」时先点「完成」，再打开「系统设置 → 隐私与安全性」，在页面下方点「仍要打开」。
- **Windows**：出现「Windows 已保护你的电脑」时点「更多信息 → 仍要运行」。

## 从源码运行

需要 Node.js 22 或更新版本。

```sh
npm install
npm start                                   # 桌面应用
npm run serve -- --game /path/to/Stronghold-Protocol   # 或者只开网页版：http://127.0.0.1:3100/editor/
```

改完点「导出到游戏」，插件会出现在原版的 `plugins/` 里。顶栏的「启动游戏」会用沙箱模式启动原版，点「打开游戏」进去开房，在房间的「插件」面板里打开这个插件即可。

想让 AI 帮忙：在新盟约的「用自己的话写效果，让 AI 翻译」里写每档的效果，点「复制任务包」贴给任意网页 AI，再把回复粘回来（或者在设置里填 OpenAI 兼容接口直接发送）。方案会出现在顶栏的「待批准」，看过平衡说明再接受。

想和朋友一起玩：点顶栏的「开房」，回答「你在哪」「朋友在哪」，按推荐打开入口（同一个 Wi-Fi 的局域网链接、Cloudflare 免注册隧道，或者自己的 frp 服务器），把分享文字发给朋友，朋友用浏览器打开就能进你的房间。开房面板里打开「让朋友提建议」，朋友在链接后面加 `/editor/` 就能看你做的新内容、给你提建议，建议出现在「待批准」里。

## 问题反馈

编辑器和它产出的插件有问题，请在[本仓库提 Issue](https://github.com/candicez03/Stronghold-Protocol-Editor/issues)，不要报到原版仓库。

## 许可证

代码以 **GNU 通用公共许可证第 3 版或（由你选择）任何更新版本**（GPL-3.0-or-later）发布，全文见 [LICENSE](LICENSE)。

游戏的名称、美术、模型、音频、文本和数据不属于本项目，不在 GPL 授权范围内，仅限非商业用途，详见 [NOTICE.md](NOTICE.md)。

## 参与开发

分支、提交、版本号和发版流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，设计文档见 [docs/DESIGN.md](docs/DESIGN.md)。

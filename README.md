# Stronghold-Protocol-Editor

「卫戍协议：盟约」网页复刻（[sganggs/Stronghold-Protocol](https://github.com/sganggs/Stronghold-Protocol)）的非官方内容编辑器：可视化修改策略、盟约、敌人与召唤物，可选加入AI辅助，产出插件。

> **状态**：开发中，目标版本 1.0.0。进度见 [docs/ROADMAP.md](docs/ROADMAP.md)。

## 它是什么

- 一个独立软件，唯一的产物是原版插件系统能直接加载的插件。不修改原版代码。
- 面向懂游戏机制、但不写代码的玩家：界面上用游戏里的说法改数值，不出现 JSON。
- 房主一台电脑运行编辑器和游戏，朋友打开链接就能加入、一起提修改建议，由房主批准。
- 不附带原版代码，也不附带任何游戏素材：使用你电脑上已经装好的原版，或由编辑器下载原版的官方 Release。

本项目与原版作者、上海鹰角网络科技有限公司（Hypergryph）、Yostar 及其关联方**没有任何关联**，也未获得其授权或认可。

## 开发版试用

需要 Node.js 22 或更新版本，以及一份装好的原版 0.4.x（[原版的安装方法](https://github.com/sganggs/Stronghold-Protocol#readme)）。

```sh
npm install
npm run serve -- --game /path/to/Stronghold-Protocol
```

然后打开 http://127.0.0.1:3100/editor/ 。改完点「导出到游戏」，插件会出现在原版的 `plugins/` 里；原版游戏不用重启，房主在房间的「插件」面板里打开它即可。

## 问题反馈

编辑器和它产出的插件有问题，请在[本仓库提 Issue](https://github.com/candicez03/Stronghold-Protocol-Editor/issues)，不要报到原版仓库。

## 许可证

代码以 **GNU 通用公共许可证第 3 版或（由你选择）任何更新版本**（GPL-3.0-or-later）发布，全文见 [LICENSE](LICENSE)。

游戏的名称、美术、模型、音频、文本和数据不属于本项目，不在 GPL 授权范围内，仅限非商业用途，详见 [NOTICE.md](NOTICE.md)。

## 参与开发

分支、提交、版本号和发版流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，设计文档见 [docs/DESIGN.md](docs/DESIGN.md)。

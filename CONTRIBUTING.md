# 参与开发

本文介绍分支模型、提交规范、自动合并、版本号、发版流程、CI 和本地测试。

## 分支

```
feat/xxx ──squash──▶ dev ──merge commit──▶ main
fix/xxx  ──squash──▶  │                    │
                  测试开发版            正式发布 vX.Y.Z
```

| 分支 | 用途 | 合并方式 |
|---|---|---|
| `main` | 只存放正式发布的版本。每次合并自动打 tag 并发布 GitHub Release | 只接受来自 `dev` 的发版 PR，使用 merge commit |
| `dev` | 下一个版本的集成和测试分支。每次推送都会构建开发版安装包 | 只接受功能分支的 PR，使用 squash |
| `feat/…`、`fix/…`、`docs/…`、`chore/…` 等 | 每个改动一个分支，从 `dev` 切出 | 合并后自动删除 |

这种模型有以下特点：

- `dev` 上的每个提交都是一个完整的功能或修复，即 squash 后的 PR 标题。
- `main` 的历史由功能提交和发版合并组成。`git log --first-parent main` 只显示发版记录。
- 不需要 force push，也不需要把 `main` 合回 `dev`。发版合并只在 `main` 上增加一个合并提交，不影响 `dev`。

`dev → main` 不使用 squash 或 rebase，是因为这两种方式都会生成新的提交，导致 `main` 和 `dev` 分叉，之后每次发版都要强制重置 `dev`。merge commit 没有这个问题。

### 堆叠 PR

几个功能相互依赖、又需要分开审查时，可以堆叠 PR：第一个 PR 的目标分支是 `dev`，后一个 PR 的目标分支是前一个 PR 的分支。这样每个 PR 只显示自己的改动。CI 对堆叠的 PR 同样按进入 `dev` 的规则检查。

合并时按顺序进行。前一个 PR squash 进 `dev` 后，它的分支会被删除，GitHub 会把后一个 PR 的目标分支自动改为 `dev`。此时把后一个分支 rebase 到新的 `dev` 上，再 force push 这个功能分支：

```sh
git rebase --onto origin/dev <前一个分支原来的提交> <后一个分支>
```

完成后 PR 中只剩它自己的提交，再进行 squash。

## 提交和 PR 标题

PR 标题就是 squash 后 `dev` 上的提交信息，格式遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)：

```
类型(可选范围): 说明
```

| 类型 | 用途 | 需要写 CHANGELOG |
|---|---|---|
| `feat` | 新功能 | 是 |
| `fix` | 修复 bug | 是 |
| `docs` | 只修改文档 | |
| `refactor` | 不改变行为的代码调整 | |
| `perf` | 性能优化 | |
| `test` | 测试 | |
| `build` | 构建、打包、依赖 | |
| `ci` | CI 配置 | |
| `chore` | 其他杂项，包括发版准备 | |
| `style`、`revert` | 格式调整、回滚 | |

不兼容的改动在类型后加 `!`，例如 `feat(export)!: 插件改用新的目录结构`。

`feat` 和 `fix` 必须在 `CHANGELOG.md` 的 `[Unreleased]` 下添加一条记录。记录面向用户，写明用户能感知到的变化。CI 会检查标题格式和这条记录。

功能分支内的提交信息没有格式要求，合并时会压缩为一个提交。

## 自动合并

进入 `dev` 的 PR 在检查通过后自动合并，维护者不在时开发也不会中断。

- 维护者，以及替维护者工作的 AI，在创建 PR 后立即开启自动合并：

  ```sh
  gh pr create --base dev …
  gh pr merge <编号> --auto --squash --delete-branch
  ```

  也可以在 PR 页面点击 **Enable auto-merge**。暂时不想合并的 PR 可以开成草稿（draft），或者不开启自动合并。
- 只有对仓库有写权限的人能开启自动合并。外部贡献者的 PR 仍由维护者审查后合并。
- 合并前的检查就是 CI 的 `PR rules` 和 `Checks`，详见 [CI](#ci) 和[测试关卡](#测试关卡)。因此测试必须能拦住问题，新功能和 bug 修复都要附带测试。
- 不要求 PR 与 `dev` 保持同步。两个 PR 各自通过、合并后才出问题时，`dev` 上的 CI 会失败，`Dev health` 会创建一个带 `dev-red` 标签的 issue。问题修复、`dev` 重新通过后，该 issue 自动关闭。
- 自动合并必须用创建 PR 的人自己的账号开启，不能在 workflow 中用 `GITHUB_TOKEN` 开启。GitHub 不会为 `GITHUB_TOKEN` 完成的合并触发后续 workflow，`dev` 上的 CI、开发版安装包和 `Dev health` 都不会运行。

### 测试关卡

`scripts/test-guard.mjs` 负责检查测试本身，防止测试被悄悄放宽。

| 检查项 | 失败条件 |
|---|---|
| 全部测试（`node scripts/test-guard.mjs run`） | 任何测试失败；任何测试被跳过；存在 `todo`。CI 中未安装 Chrome、未下载到原版、未开启联网测试都算失败，只有 Cloudflare 未分配隧道这类外部原因允许跳过 |
| 覆盖率（Linux 上的 `run --coverage`） | 行、分支或函数覆盖率低于 `COVERAGE` 中的下限。只统计在 Node 中运行的代码（服务端和 core），界面代码由界面测试和 ESLint 负责。下限只升不降 |
| 改动检查（PR 上的 `diff`） | 删除测试或修改测试标题；新增 `.only`（任何情况都不允许）；新增写死的 `skip`、`todo` 或 `t.skip()`；修改测试规则本身，包括 workflow、`CODEOWNERS`、关卡脚本、`release.mjs`、`github-settings.mjs`、ESLint 配置和 `package.json` 的 `scripts` |
| ESLint（`npx eslint .`） | 未定义的变量、未使用的变量等几乎必然出错的写法。不检查代码风格 |

确实需要删除测试、跳过测试或修改测试规则时，由**维护者本人**在 PR 上添加 `允许删测试` 或 `允许改测试规则` 标签。关卡会检查添加标签的人，其他人添加的无效。这类 PR 修改的是关卡本身，需要维护者审查后合并。

> [!TIP]
> 替维护者自动工作的 AI（例如将来根据 issue 自动修复 bug）建议使用单独的 GitHub 账号，这样它添加的标签不会被当作维护者的同意。

## 版本号

版本号格式为 `X.Y.Z`，遵循[语义化版本](https://semver.org/lang/zh-CN/)：

- `X`：不兼容的改动，例如旧的工程文件无法打开，或者导出的插件格式改变。
- `Y`：新功能。
- `Z`：只包含修复。

`package.json` 中的版本号只在发版准备时修改，平时保持上一次发布的版本（首次发布前为 `0.0.0`）。开发版安装包的版本号为 `x.y.z-dev.N`，N 是 Build workflow 的运行编号。

## 发版流程

1. 在 `dev` 上测试开发版安装包（Actions → Build → 最新一次运行 → Artifacts），确认可以发布。

   > [!NOTE]
   > 开发版安装包没有签名，Chrome 下载 Artifacts 时可能提示“有危险”并阻止。可以在 `chrome://downloads` 中保留文件，或者用 GitHub CLI 下载，不经过浏览器：
   >
   > ```sh
   > gh run download <运行编号> -R candicez03/Stronghold-Protocol-Editor
   > ```
   >
   > 运行编号是该次运行网址中 `runs/` 后面的数字。安装和放行方法见[使用指南](docs/GUIDE.md#安装)。
2. 从 `dev` 切出 `chore/release-X.Y.Z`，运行：

   ```sh
   npm run release:prepare -- X.Y.Z
   ```

   该命令把 `package.json` 的版本改为 `X.Y.Z`，并把 `CHANGELOG.md` 的 `[Unreleased]` 归入 `[X.Y.Z] - 日期`。PR 标题为 `chore(release): vX.Y.Z`，squash 进 `dev`。
3. 创建 `dev → main` 的 PR，标题为 `Release vX.Y.Z`，使用 merge commit 合并。CI 会检查版本号大于 `main` 上的版本、CHANGELOG 有对应章节、tag 尚不存在。
4. 合并后，Release workflow 自动打 tag `vX.Y.Z`，构建安装包并发布 GitHub Release，说明取自 CHANGELOG。

## CI

| Workflow | 触发条件 | 内容 |
|---|---|---|
| `CI` | 进入 `dev` 或 `main` 的 PR；推送到 `dev` 或 `main` | PR 规则；静态检查，包括 ESLint、素材检查和测试关卡的改动检查；在 Linux、macOS、Windows 上分别通过测试关卡运行全部测试，包括界面测试、真实网络测试和基于真实原版的集成测试，不允许失败或跳过，Linux 上同时检查覆盖率；修改了打包相关文件时还会构建安装包并进行冒烟测试。分支规则要求的是 `PR rules` 和汇总结果 `Checks` |
| `Build` | 推送到 `dev`（PR 合并时）；也可以手动运行，并选择任意分支 | 构建 macOS 和 Windows 测试安装包（版本号 `x.y.z-dev.N`），然后安装、启动、新建工程、导出、启动游戏，完成冒烟测试。安装包在该次运行的 Artifacts 中下载 |
| `Release` | 推送到 `main` | 新版本号尚无 tag 时，构建正式安装包、打 tag 并发布，安装包附在 Release 上 |
| `Dev health` | `dev` 上的 CI 运行结束 | 未通过时创建或更新一个 `dev-red` issue，通过后关闭 |

workflow 中的 action 都固定到具体提交。Dependabot 每月合并为一个 PR 进行升级。

## 本地检查

```sh
npm ci
npm run check   # 确认仓库中没有游戏素材
npm run lint    # ESLint
npm test        # 单元测试和界面测试
```

运行和 CI 相同的全部测试（需要一份原版，并且可以联网）：

```sh
SP_GAME_DIR=<原版目录> SP_NET_TESTS=1 node scripts/test-guard.mjs run --coverage
```

测试分为以下几层，越往下越接近真实使用，耗时也越长：

| 命令 | 测试内容 | 前提条件 |
|---|---|---|
| `npm test` | 单元测试和边界情况：损坏的工程文件、原版被移走、导出写入失败、特殊名称、并发修改、游戏服务器崩溃；开房隧道（用模拟的 cloudflared 和 frpc 测试断线、限流、密钥错误） | 无 |
| `npm test`（界面部分） | 用 Playwright 驱动本机的 Chrome 模拟用户操作：修改数值、工程设置、新建召唤物和盟约、插件管理、朋友建议页。页面不能出现脚本错误 | 已安装 Chrome，否则跳过 |
| `SP_NET_TESTS=1 npm test` | 真实下载 cloudflared、frpc、frps 并校验；在本机启动 frps，让 frpc 真实连接；开启一条真实的 Cloudflare 隧道 | 可以联网 |
| `SP_GAME_DIR=<原版目录> npm run test:integration` | 导出的插件通过原版检查器；在界面上完成从新建到导出的完整流程。测试生成的插件会被删除 | 一份原版 |
| `npm run preflight -- --game <原版目录>` | 开房预检：在本机开启一条真实的 Cloudflare 隧道，从公网链接访问首页、素材（测速）、WebSocket 和朋友建议页，确认插件工作室和写操作被拦截，关闭后链接失效 | 一份原版，可以联网 |
| `npm run smoke -- --app <打包后的程序> --game <原版目录>` | 打包后的桌面应用：启动、新建工程、导出、启动游戏 | 先运行 `npm run dist` 打包 |

## 禁止提交的内容

- 游戏素材和游戏数据，包括美术、模型、音频和原版的 `data/` 文件。测试数据必须自行编写，不能从原版复制。
- 原版的代码。
- 密钥、`.env` 文件和本机路径。

详见 [NOTICE.md](NOTICE.md)。

## 仓库设置

分支保护和合并方式由 `scripts/github-settings.mjs` 配置，运行前需要先执行 `gh auth login`：

```sh
node scripts/github-settings.mjs          # 预览将要应用的设置
node scripts/github-settings.mjs --apply  # 应用设置
```

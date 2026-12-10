# 参与开发

## 分支

```
feat/xxx ──squash──▶ dev ──merge commit──▶ main
fix/xxx  ──squash──▶  │                    │
                  测试开发版            正式发布 vX.Y.Z
```

| 分支 | 作用 | 怎么进来 |
|---|---|---|
| `main` | 只放正式发布的版本。每次合并都会自动打 tag、发布 GitHub Release | 只接受 `dev` 发来的发版 PR，用 **merge commit** 合并 |
| `dev` | 下一个版本的集成和测试区。每次推送都会构建开发版安装包 | 只接受功能分支的 PR，用 **squash** 合并 |
| `feat/…`、`fix/…`、`docs/…`、`chore/…` 等 | 一个改动一个分支，从 `dev` 切出 | 合并后自动删除 |

这样做的结果：

- `dev` 上每个提交都是一个完整的功能或修复（squash 后的 PR 标题）。
- `main` 的历史由这些功能提交和发版合并组成；`git log --first-parent main` 只显示发版记录。
- 不需要 force push，也不需要把 `main` 合回 `dev`：发版合并只是在 `main` 上加一个合并提交，`dev` 不受影响。

### 叠起来的 PR

几个功能互相依赖、又想分开审时，可以把 PR 叠起来：第一个 PR 的目标是 `dev`，后一个 PR 的目标是前一个 PR 的分支，这样每个 PR 只显示自己的改动。CI 对叠起来的 PR 一样按进 `dev` 的规则检查。

按顺序合并：前一个 squash 进 `dev` 后，它的分支被删掉，GitHub 会把后一个 PR 的目标自动改成 `dev`。这时把后一个分支 rebase 到新的 `dev` 上（`git rebase --onto origin/dev <前一个分支原来的提交> <后一个分支>`，再 force push 这个功能分支），PR 里就只剩它自己的提交，再 squash。

为什么 `dev → main` 不用 squash 或 rebase：GitHub 的这两种合并都会生成新的提交，`main` 和 `dev` 会分叉，之后每次发版都要把 `dev` 强制重置一次。merge commit 没有这个问题。

## 提交和 PR 标题

PR 标题就是 squash 后 `dev` 上的提交信息，格式遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)：

```
类型(可选范围): 说明
```

| 类型 | 用于 | 要写 CHANGELOG |
|---|---|---|
| `feat` | 新功能 | 是 |
| `fix` | 修复 bug | 是 |
| `docs` | 只改文档 | |
| `refactor` | 不改变行为的代码调整 | |
| `perf` | 性能 | |
| `test` | 测试 | |
| `build` | 构建、打包、依赖 | |
| `ci` | CI 配置 | |
| `chore` | 其他杂项，包括发版准备 | |
| `style`、`revert` | 格式调整、回滚 | |

不兼容的改动在类型后加 `!`，例如 `feat(export)!: 插件改用新的目录结构`。

`feat` 和 `fix` 必须在 `CHANGELOG.md` 的 `[Unreleased]` 下写一条，写给用户看，说清楚用户能感知到什么变化。CI 会检查标题格式和这一条。

功能分支里的提交怎么写都可以，合并时会压成一个。

## 自动合并

进 `dev` 的 PR 检查一通过就自动合并，维护者不在的时候开发也不用停：

- 维护者（和替维护者干活的 AI）开 PR 后马上打开自动合并：

  ```sh
  gh pr create --base dev …
  gh pr merge <编号> --auto --squash --delete-branch
  ```

  也可以在 PR 页面点「Enable auto-merge」。还不想合并的 PR 开成草稿（draft），或者不打开自动合并。
- 只有对仓库有写权限的人能打开自动合并：别人发来的 PR 照常由维护者看过再合并。
- 合并前的关卡就是 CI 的 `PR rules` 和 `Checks`（见下面的 [CI](#ci) 和[测试关卡](#测试关卡)），所以测试必须拦得住问题：新功能、修 bug 都要带测试。
- 不要求 PR「和 dev 同步」：两个 PR 各自通过、合在一起才出问题时，合并后 dev 上的 CI 会挂，`Dev health` 会开一个带 `dev-red` 标签的 issue；修好、dev 又通过以后自动关掉。
- 自动合并用开 PR 的人自己的账号打开（不是在 workflow 里用 `GITHUB_TOKEN` 打开）：GitHub 不会为 `GITHUB_TOKEN` 做的合并触发后续 workflow，那样 dev 上的 CI、开发版安装包和 `Dev health` 都不会跑。

### 测试关卡

`scripts/test-guard.mjs` 管着测试本身，防止测试被悄悄放宽：

| 关卡 | 什么时候算没通过 |
|---|---|
| 全部测试（`node scripts/test-guard.mjs run`） | 任何一个测试失败；任何一个测试被跳过（CI 里没装 Chrome、没下到原版、没开联网测试都算失败；只有 Cloudflare 这次没给隧道这种外部原因可以跳过）；有 `todo` |
| 覆盖率（Linux 上 `run --coverage`） | 行 / 分支 / 函数覆盖率低于 `COVERAGE` 里的下限。只算在 Node 里跑的代码（服务端、core）；界面代码由界面测试和 ESLint 管。下限只往上调 |
| 改动检查（PR 上 `diff`） | 删掉或改了标题的测试；新加 `.only`（永远不行）、写死的 `skip` / `todo` / `t.skip()`；改到测试规则本身（workflow、`CODEOWNERS`、关卡脚本、`release.mjs`、`github-settings.mjs`、ESLint 配置、`package.json` 的 `scripts`） |
| ESLint（`npx eslint .`） | 没定义的变量、没用到的变量这类几乎一定是错的写法（不管代码风格） |

确实要删测试、跳过测试或者改测试规则时，**维护者本人**在 PR 上加标签：`允许删测试` 或 `允许改测试规则`。关卡会查是谁加的标签，别人加的不算。这类 PR 改的是关卡本身，维护者看过再合并。

替维护者自动干活的 AI（例如以后从 issue 自动修 bug）最好用单独的 GitHub 账号：它加的标签不会被当成维护者同意。


`X.Y.Z`，遵循[语义化版本](https://semver.org/lang/zh-CN/)：

- `X`：不兼容的改动，例如旧的工程文件打不开、导出的插件格式变了。
- `Y`：新功能。
- `Z`：只有修复。

`package.json` 里的版本号只在发版准备时修改，平时保持上一次发布的版本（第一次发布前是 `0.0.0`）。开发版安装包的版本号是 `x.y.z-dev.N`，N 是 Build 的运行编号。

## 发版流程

1. 在 `dev` 上测试开发版（Actions → Build → 最新一次运行 → Artifacts），确认可以发布。
2. 发版准备：从 `dev` 切出 `chore/release-X.Y.Z`，运行

   ```sh
   npm run release:prepare -- X.Y.Z
   ```

   它会把 `package.json` 改成 `X.Y.Z`，把 `CHANGELOG.md` 的 `[Unreleased]` 归入 `[X.Y.Z] - 日期`。PR 标题 `chore(release): vX.Y.Z`，squash 进 `dev`。
3. 开 `dev → main` 的 PR，标题 `Release vX.Y.Z`，用 **merge commit** 合并。CI 会检查版本号比 `main` 上的大、CHANGELOG 有这一节、tag 还不存在。
4. 合并后 Release workflow 自动打 tag `vX.Y.Z`，构建安装包，发布 GitHub Release，说明取自 CHANGELOG。

## CI

| Workflow | 触发 | 内容 |
|---|---|---|
| `CI` | 进 `dev` / `main` 的 PR，推送到 `dev` / `main` | PR 规则；静态检查（ESLint、素材检查、测试关卡的改动检查）；Linux、macOS、Windows 上各用测试关卡跑一遍全部测试（含界面测试、真实网络测试、用真的原版跑的集成测试；不许失败、不许跳过，Linux 上查覆盖率）；改到打包相关的文件时也打安装包、冒烟测试。分支规则要求的是 `PR rules` 和汇总结果 `Checks` |
| `Build` | 推送到 `dev`（PR 合并进来时），或手动运行（可以选任意分支，PR 想先试安装包时用） | 打 macOS / Windows 测试安装包（版本号 `x.y.z-dev.N`），然后装上、启动、建工程、导出、启动游戏走一遍（冒烟测试），在这次运行的 Artifacts 里下载 |
| `Release` | 推送到 `main` | 新版本号还没有 tag 时打正式安装包、打 tag 并发布，安装包挂在 Release 上 |
| `Dev health` | `dev` 上的 CI 跑完 | 没通过时开（或更新）一个 `dev-red` issue，通过了就关掉 |

workflow 里的 action 都钉在具体提交上，Dependabot 每月合成一个 PR 来升级。

## 本地检查

```sh
npm ci
npm run check   # 仓库里没有游戏素材
npm run lint    # ESLint
npm test        # 单元测试 + 界面测试
```

和 CI 一样的全部测试（需要一份原版、能上网）：

```sh
SP_GAME_DIR=<原版目录> SP_NET_TESTS=1 node scripts/test-guard.mjs run --coverage
```

测试分几层，越往下越接近真实使用，也越慢：

| 命令 | 测什么 | 需要 |
|---|---|---|
| `npm test` | 单元测试，边界情况（坏的工程文件、原版被移走、导出写失败、奇怪的名字、并发修改、游戏服务器崩溃），开房的隧道（用假的 cloudflared / frpc 模拟断线、限流、密钥错误） | 无 |
| `npm test`（界面部分） | 用 Playwright 驱动机器上的 Chrome 像用户一样点：改数值、工程设置、新召唤物和新盟约、插件管理、朋友建议页。页面不能有脚本错误 | 装了 Chrome，没有就跳过 |
| `SP_NET_TESTS=1 npm test` | 真的下载 cloudflared、frpc、frps 并校验；本机起 frps 让 frpc 真的连上去；开一条真的 Cloudflare 隧道 | 能上网 |
| `SP_GAME_DIR=<原版目录> npm run test:integration` | 导出的插件要通过原版自己的检查器；界面上从新建到导出走完整流程（测试导出的插件会删掉） | 一份原版 |
| `npm run preflight -- --game <原版目录>` | 开房预检：在自己电脑上开一条真的 Cloudflare 隧道，从公网链接访问首页、素材（测速度）、WebSocket、朋友建议页，确认工作室和写操作被挡住、关掉后链接失效 | 一份原版，能上网 |
| `npm run smoke -- --app <打包好的程序> --game <原版目录>` | 打包后的桌面应用：启动、建工程、导出、启动游戏 | 先打包（`npm run dist`） |

## 不能提交的东西

- 游戏素材和游戏数据（美术、模型、音频、原版的 `data/` 文件）。测试用的数据要自己编，不能从原版复制。
- 原版的代码。
- 密钥、`.env`、本机路径。

详见 [NOTICE.md](NOTICE.md)。

## 仓库设置

分支保护和合并方式用 `scripts/github-settings.mjs` 配置（需要先 `gh auth login`）：

```sh
node scripts/github-settings.mjs          # 查看将要应用的设置
node scripts/github-settings.mjs --apply  # 应用
```

<p align="center">
<picture>
<source srcset="assets/phronia.png" media="(prefers-color-scheme: dark)">
<source srcset="assets/phronia.png" media="(prefers-color-scheme: light)">
<img src="assets/phronia.png" alt="Phronia Logo" width="500" style="image-rendering: -webkit-optimize-contrast; image-rendering: crisp-edges;">
</picture>
</p>

<p align="center">
<strong>开箱即用的 AI 编码工程化框架</strong><br/>
<sub>AI 写代码很快，但它每次会话都从零开始理解项目，记不住你的规范，也记不住团队级别的需求。Phronia 会把规范、任务、记忆沉淀进仓库，让任意 Coding Agent 都按你的工程标准来实践。</sub>
</p>

<p align="center">
<a href="./README.md">English</a> •
<a href="https://github.com/phronia/docs">文档</a> •
<a href="#快速开始">快速开始</a> •
<a href="./docs/platform-matrix.md">支持平台</a> •
<a href="#zcode-4x">ZCode 4.x</a>
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@phronia/cli"><img src="https://img.shields.io/npm/v/@phronia/cli.svg?style=flat-square&color=2563eb" alt="npm version" /></a>
<a href="https://www.npmjs.com/package/@phronia/cli"><img src="https://img.shields.io/npm/dw/@phronia/cli?style=flat-square&color=cb3837&label=downloads" alt="npm downloads" /></a>
<a href="https://github.com/phronia/phronia/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-16a34a.svg?style=flat-square" alt="license" /></a>
<a href="https://github.com/phronia/phronia/stargazers"><img src="https://img.shields.io/github/stars/phronia/phronia?style=flat-square&color=eab308" alt="stars" /></a>
<a href="https://github.com/phronia/phronia/issues"><img src="https://img.shields.io/github/issues/phronia/phronia?style=flat-square&color=e67e22" alt="open issues" /></a>
</p>

<p align="center">
<img src="assets/phronia-demo-zh.gif" alt="Phronia 工作流演示" width="100%">
</p>

## 为什么用 Phronia？

| 能力 | 带来的改变 |
| --- | --- |
| **自动注入规范** | 将规范沉淀到 `.phronia/spec/` 之后，Phronia 会在每次会话中按当前任务自动按需注入相关上下文，无需反复说明。 |
| **任务驱动工作流** | PRD、实现上下文、审查上下文与任务状态统一存放于 `.phronia/tasks/`，AI 开发过程保持结构化、可追溯。 |
| **项目记忆** | `.phronia/workspace/` 中的工作日志（journal）会保留上一次会话的脉络，因此每次新会话都能基于真实上下文开始。 |
| **团队共享标准** | Spec 随仓库一同版本化，个人总结出的规则与流程可以直接成为整个团队的基础设施。 |
| **多平台复用** | 同一套 Phronia 结构覆盖 22 个 AI coding 平台，无需为每个工具单独搭建工作流。 |

## 前置要求

- **Node.js** >= 18
- **Python** >= 3.9

Phronia 的 hook shim 会自行固定 UTF-8 I/O，不需要修改系统 locale，也不需要为 hook 设置 `PYTHONUTF8`。

## 快速开始

```bash
# 1. 安装 Phronia
npm install -g @phronia/cli@latest

# 2. 在仓库中初始化
phronia init -u your-name

# 3. 或仅初始化你实际使用的平台
phronia init --cursor --opencode --codex -u your-name
```

已有 `.trellis/` 项目？无需卸载上游 CLI，直接迁移：

```bash
phronia adopt --dry-run
phronia adopt
```

## ZCode 4.x

ZCode 3.17.1–3.18.x 会静默忽略项目级插件目录；3.19.0 恢复了该能力，但要求用户先为当前工作区信任插件。ZCode 3.16.3 及更早版本会自动加载。

这些生成文件是**每台 checkout 独立、且被 gitignore 的**。全新 clone 没有 `.zcode/config.json`、`.zcode/hooks/`、`.zcode/plugins/`，所以在该机器上运行 Phronia 之前，ZCode 没有插件可列。

1. 初始化或修复当前 checkout：

   ```bash
   # 新项目
   phronia init -u your-name

   # 已有项目或全新 clone
   phronia update

   # 只修复 ZCode 相关生成物
   phronia doctor --platform zcode
   ```

2. 在 ZCode 中打开 **设置 → 插件 → 项目/工作区视图**，信任 **phronia**。信任记录存放在仓库之外，只对新会话生效，不会影响当前已打开的会话。

3. 新开一个会话。首次 prompt 后，Phronia 会写入
   `.phronia/.runtime/harness/zcode.json`；此时 `phronia doctor --platform zcode`
   应显示插件路径已确认。

4. 如果使用 ZCode 3.17.1–3.18.x，项目级插件会被宿主忽略。请升级到
   3.19.0 或更新版本，或固定使用 3.16.3。

不要提交 `.zcode/config.json`、`.zcode/hooks/`、`.zcode/plugins/`；它们包含
机器本地路径，需要按 checkout 重新生成。

## 如何使用

使用流程非常简单：

1. **用自然语言描述你的需求。**
2. **与 AI 一起头脑风暴**，一次只回答一个问题，直到 PRD 足够清晰，然后开始实现。
3. **交由 AI 自主推进** —— AI 会调用 `phronia-implement` 编写代码，并自动依据 Spec、lint、type-check 与测试进行校验。
4. **当工作完成或会话上下文接近上限时，输入 `/phronia:finish-work`**。Phronia 会归档任务并更新工作日志。

## 工作原理

Phronia 内部运行一个 4 阶段循环，skill 与子代理均由系统自动调用：

1. **Plan（规划）** —— `phronia-brainstorm` 逐题梳理需求并写入 `prd.md`；涉及资料调研的部分派发给 `phronia-research` 子代理处理。阶段产出为一组精选的 Spec 与研究文件，由 `implement.jsonl` / `check.jsonl` 编排。
2. **Implement（实现）** —— `phronia-implement` 子代理依据 PRD 编写代码，所需上下文已按 `implement.jsonl` 自动注入，不会执行 git commit。
3. **Verify（验证）** —— `phronia-check` 子代理基于 diff 对照 Spec 逐项核查，并运行 lint、type-check 与测试，在能力范围内自动修复。
4. **Finish（收尾）** —— 执行最终检查后，`phronia-update-spec` 将本轮新增的认知沉淀回 `.phronia/spec/`，为下一次会话积累上下文。

## 并行任务与 Coordinator 模式

Phronia 可以并行推进多个独立任务，再串行落地。该模式是可选的，复用的是同一套
task、PRD、worktree 与归档流程。

```bash
# 在 task.json 中声明任务边界：meta.parallel.touches / depends_on
phronia task parallel plan --explain     # 哪些任务可以同波次，以及原因
phronia task workspace ensure <ref>      # reuse-current | attach | create | refuse
phronia task commit <ref>                # 在任务 worktree 内提交
phronia task integrate <ref>             # 本地 rebase/verify/ff，或 push + PR/MR
phronia task integrate --drain           # 按 FIFO 落地一批任务
```

注意事项：

- **一个任务一个分支，最多一个 worktree。** 会话附着在任务的工作区上，不会创建第二个。Phronia 无法移动正在运行的会话，因此 `workspace ensure` 返回 `create` 时，需要在打印出的目录中新开会话。
- **未声明边界 = 串行。** 没有 `touches` / `relatedFiles` 的任务不会被猜测进批次，而是单独调度。
- **Integrate 不等于 archive。** Integrate 记录 `meta.integration.outcome`（`landed` / `pushed` 等）；`finish-work` 之后才归档。归档会拒绝脏 worktree 或未落地的干净 worktree，并自动清理已落地的工作区。
- **锁是仓库本地锁。** 集成锁与 workspace claim 由同一仓库的 worktree 共享（同一个 object database），不是跨机器锁。团队项目应使用 remote 模式与 forge 的 merge queue；Phronia 不会远程合并。
- **Coordinator 模式有门槛。** `phronia task parallel dispatch --batch <id>` 只输出 manifest，由宿主派发子代理。它要求并行子代理与每任务独立工作区——目前只有 Claude Code 是已验证候选。Codex 与 ZCode 退化为多会话（每个任务一个窗口/worktree）或串行；未验证平台不支持。用 `phronia task parallel status --json` 查看门槛。

## 支持平台

Phronia 会为每个平台安装对应的 skill、command、agent 与 hook。22 个已配置平台的
能力矩阵见 [`docs/platform-matrix.md`](./docs/platform-matrix.md)。

## 常见问题

<details>
<summary><strong>Phronia 与 <code>CLAUDE.md</code>、<code>AGENTS.md</code>、<code>.cursorrules</code> 有何区别？</strong></summary>

这些文件本身是有用的入口，但容易在长期使用中变得冗长臃肿。Phronia 在此之上补充了：作用域明确的 Spec、按任务划分的 PRD、工作流关卡、工作区记忆，以及按平台自动生成的适配文件。

</details>

<details>
<summary><strong>Phronia 是否仅支持 Claude Code？</strong></summary>

并非如此。Phronia 是项目层基础设施，可在多种 coding agent 与 IDE 中使用。

</details>

<details>
<summary><strong>Phronia 适合个人开发者还是团队？</strong></summary>

两者皆可。个人开发者主要受益于记忆机制与可复用的工作流；团队使用收益更大——标准统一、任务边界清晰、上下文可审查，且具备跨平台可移植性。

</details>

<details>
<summary><strong>是否需要手动编写每一个 Spec 文件？</strong></summary>

并不需要。多数团队的做法是先由 AI 基于现有代码生成初稿，再人工收紧关键规则。Phronia 的效果取决于是否将高价值规则显式化并纳入版本管理。

</details>

<details>
<summary><strong>为什么 clone 仓库后 ZCode hook 不运行？</strong></summary>

`.zcode` 是每台 checkout 生成的，并且被 gitignore。运行 `phronia update` 或
`phronia doctor --platform zcode`，在 ZCode 设置里信任插件，然后新开会话。
详见 [ZCode 4.x](#zcode-4x)。

</details>

<details>
<summary><strong>可以临时对比启用与关闭 Phronia 的项目表现吗？</strong></summary>

可以。`phronia ablate` 会先在项目外创建并验证恢复事务，然后临时移除
Phronia 管理的全部项目级表面。请新开一个 agent 会话进行对比；完成后运行
`phronia restore`，即可精确恢复到消融前的状态。两个命令都支持
`--dry-run` 预览。
私有恢复事务会包含 `.phronia` 中 task、spec 和 workspace 的精确字节，
其中可能有用户编写的敏感文本；事务会保留到恢复完成验证为止。

它不同于永久删除的 `phronia uninstall`，也不同于只关闭 hooks 的
`PHRONIA_HOOKS=0`。消融不会启动 agent、管理 worktree、隐藏 Git 变更，
也不会删除全局 CLI、channel 日志或宿主会话记录。如果消融期间某个受管理
路径被修改，恢复会拒绝全部写入，直到冲突被处理。

</details>

## 许可证与来源

Phronia 基于 [AGPL-3.0 许可证](./LICENSE) 发布。

Phronia 是 [Mindfold Trellis](https://github.com/mindfold-ai/Trellis) 的 fork。
上游归属保留在 [NOTICE.md](./NOTICE.md)；修改记录见
[docs/legal/modification-log.md](./docs/legal/modification-log.md)。

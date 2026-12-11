# 大肥鱼细分气泡补丁

本机 `agent-dafeiyu@0.3.1` 的文案场景扩展。包含 23 类、199 条台词。原始来源为本目录 `LICENSE` 对应的 DSH Bigfish MIT 文案，部分内容为本地原创适配。

## 已启用的分类

- 通用：思考、工作兜底、等待确认、本轮结束、整轮出错、碎碎念。
- 细分：收到任务、读文件、项目搜索、网络搜索、读取网页、修改文件、执行命令、测试、构建、代码检查、委派协作、整理结果、等你回答、权限审批、单次工具失败、停止、待命。

设置页自动显示全部分类，可逐类编辑。缺少细分类台词时，仍可退回原六类台词；旧版六类配置保持兼容。

## 匹配边界

- 本机 Claude hook 依据工具名分类，Bash 等 shell 工具会在本地额外识别字面命令形式的测试、构建、检查。
- 只增加 `testing` / `building` / `checking` 分类标签；不向桌宠新增传送命令正文、文件名、文件内容或提示词。
- 不解释 shell 脚本、命令替换、管道、重定向或混合类型命令；无法明确判断时显示通用执行命令。
- 不凭空判断正在生成图片、导出文件、后台执行或当前并行数量，因此没有启用这些场景的专用台词。
- 不把单次工具错误说成整轮失败，不把回合结束说成全部测试通过。
- 保留 API 限流、凭证失效、账户额度、服务繁忙等原始明确错误提示。
- 主气泡、错误/完成动画结束后的恢复气泡、多会话任务列表均使用同一匹配规则。

## 没有改动的内容

角色、大小、动作/碎碎念频率、提示音、微信程序、Claude Code 设置、hooks 配置和模型设置均未修改。只重启了桌宠后台以加载本地 JS 改动。

## 文件

- `original/`：修改前的三个程序文件。
- `baseline.json`：修改前源码 SHA-256。
- `config.before.json` / `config.before-apply.json`：文案修改前配置备份。
- `bubble-text.json`：23 类文案。
- `manifest.json`：来源、分类、数量、隐私说明。
- `scenes.test.mjs` / `api.test.mjs`：分类、过滤、并发、多会话和守护进程 API 回归测试。
- `applied.json`：首次安装时的记录；后续多会话修正以 `verified.json` 和 `final/` 为准。
- `final/`：最终生效的源码副本，用于核查。

本补丁修改的是全局安装包下的四个源码文件（其中一个为新增分类模块）。升级或重装 `agent-dafeiyu` 可能覆盖这些本地改动；升级后应对新源码重新适配，不应不经检查直接覆盖新版。

恢复时需同时恢复本目录 `original/` 中的原始程序文件和所需旧文案配置，再重启桌宠；不要只恢复配置或不经核对覆盖当前用户设置。

## 验证

```sh
SCENE_PACK="$HOME/.dafeiyu/dialogue-packs/fine-scenes.dqvN9D/bubble-text.json" node --test "$HOME/.dafeiyu/dialogue-packs/fine-scenes.dqvN9D/scenes.test.mjs" "$HOME/.dafeiyu/dialogue-packs/fine-scenes.dqvN9D/api.test.mjs"
```

测试不调用模型、不发送微信；API 测试启动的是隔离临时目录里的桌宠 daemon，用假渲染器收集实际输出。另已查看真实桌面窗口，确认多会话列表显示新权限审批台词；显示测试会话已清理。

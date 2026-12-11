# 大肥鱼桌宠本机定制归档（agent-dafeiyu 0.3.1 + 屏幕陪伴扩展 + 性能优化）

本仓库归档了基于上游 [seawhilt/dafeiyu](https://github.com/seawhilt/dafeiyu)（`agent-dafeiyu@0.3.1` / macOS arm64）进行的全部本地定制、性能优化、屏幕陪伴扩展及个人台词/人设/角色配置备份。

> 原包内 577 MB 的 `assets/pet/`（25,616 张 WebP 动画帧）、`node_modules/`、各平台预编译二进制 `runtime/bin/`、本地运行时令牌/日志/测试截图均未上传；后续如需恢复，安装原版 `agent-dafeiyu@0.3.1` 即可补齐动画素材。

## 目录结构

- `agent-dafeiyu/`：已整合全部本地改造的 `agent-dafeiyu@0.3.1` 源码
  - **macOS 原生渲染与功耗优化**（`native/macos/Sources/`）：
    - 8-bit sRGB 窗口 + GPU `CALayer` 合成 + 独立 `BubbleView`（动画播放不再每帧重绘气泡阴影）
    - 新增 `PetFrameCache.swift` 后台串行预解码与 16 MB 压缩缓存，初始化后释放 1 MB `manifest`
    - 按下一帧对齐调度 + 单调时钟 `CACurrentMediaTime()`；静止、边缘停靠、息屏、锁屏与「本次隐藏」均自动停表
    - 点击穿透与置顶改为事件驱动 + 低频兜底；隐藏时同步上报 `hidden: true`
    - 实测 `dafeiyu-helper` 物理内存由 106 MB 降至 ~26 MB（-76%），主线程 CPU 由 30.1% 降至 0.39%
  - **多行气泡与通知定制**：
    - 支持最长 80 字中英文自动换行与动态增高，屏幕上缘自动避让不裁切
    - 保留 Claude 专用通知路由与失败回退
    - `shouldNotifyPulse` 过滤单次工具调用失败（`PostToolUseFailure`）的系统弹窗，仅在整轮失败/完成/等待确认时提醒
  - **守护进程与 CLI 优化**：
    - 心跳休眠/唤醒跳变容错、Claude 额度查询退避与持久化开关 `claudeUsageEnabled`、`daemon.log` 自动轮转
    - `sayTtlMs` 按文本长度动态调整气泡停留时间（6–14 秒）
    - `json-hooks.js` 按文件 `stat` 元数据缓存 `status()`，消除每 10 秒重复读盘解析
    - `bin/dafeiyu-hook.mjs` 热路径直连 `daemon.json` 并按需动态导入对应 provider
- `companion/`：外置屏幕陪伴扩展（原安装于 `~/.local/share/dafeiyu-companion`）
  - `src/`：屏幕观察状态机、ScreenCaptureKit 采集客户端、Anthropic SDK 延迟按需加载与密钥过滤、`docked`/`hidden` 门控
  - `native/main.swift`：独立 macOS 14+ ScreenCaptureKit 前台窗口采集工具源码
  - `ui/`：设置页「屏幕陪伴」面板与后台标签页暂停轮询逻辑
  - `scripts/`：带 SHA-256 校验的接入生成器 `patch.js`、安装/回滚/采集器构建脚本
  - `tests/` & `native-bubbles/`：86 项 Node 自动化测试 + 318 项原生 AppKit 多行气泡回归测试
  - `baselines/` & `patches/`：上游 3 文件原始基线与各批次优化 unified diff
- `profile-backup/`：个人配置与内容备份（已剥离 `daemon.json` 令牌、锁文件、日志与使用计数）
  - `config.json`：自定义气泡文案、来源排序与 `claudeUsageEnabled: false`
  - `companion.json`：屏幕陪伴频率、排除名单与自定义人设
  - `dialogue-packs/`：自定义台词包（`dsh-bigfish`、`fine-scenes`）
  - `characters/codex-fujita-kotone/`：附加角色精灵表与配置

## 如需在本机重新还原（macOS arm64）

1. **安装上游底包以获取原始动画素材**：
   ```bash
   npm install -g agent-dafeiyu@0.3.1
   ```
2. **覆写定制源码**：将本仓库 `agent-dafeiyu/` 下的 `bin/`、`src/`、`native/`、`runtime/`、`CLAUDE.md` 同步到全局 `agent-dafeiyu` 安装目录（保留底包的 `assets/pet/` 和 `node_modules/`）。
3. **编译原生 macOS Helper（arm64）**：
   不要运行上游会清空 app 目录的 `native/macos/build.sh`；在独立暂存目录编译并自签名后替换 `runtime/bin/darwin/dafeiyu-helper.app/Contents/MacOS/dafeiyu-helper`：
   ```bash
   swiftc -O -swift-version 5 -target arm64-apple-macosx12.0 \
     agent-dafeiyu/native/macos/Sources/*.swift \
     -framework AppKit -framework UserNotifications -framework ApplicationServices -framework QuartzCore \
     -o dafeiyu-helper
   codesign --force --sign - --identifier io.github.seawhilt.agent-dafeiyu.helper dafeiyu-helper.app
   ```
4. **还原屏幕陪伴扩展（可选）**：
   - 将 `companion/` 复制至 `~/.local/share/dafeiyu-companion`（将 `baselines/` 放回 `backups/`），执行 `npm --prefix ~/.local/share/dafeiyu-companion ci`
   - 运行 `bash ~/.local/share/dafeiyu-companion/scripts/build-capture.sh` 构建并签名 `Dafeiyu Screen Awareness.app`
   - 如用户名路径不同，先将 `scripts/patch.js` 与 `native-bubbles/` 中的路径调整为当前 `$HOME`
5. **还原个人配置与角色（可选）**：
   - 将 `profile-backup/config.json`、`companion.json`、`dialogue-packs/`、`characters/` 复制回 `~/.dafeiyu/`
   - 如需接入工具：`dafeiyu install claude` / `dafeiyu install codex`，再执行 `dafeiyu start`

## 许可与致谢

- 源码遵循原项目 **MIT License**（见 [LICENSE](./LICENSE)），上游源自 [seawhilt/dafeiyu](https://github.com/seawhilt/dafeiyu) 与 [QCYTSN/dsh-dafeiyu](https://github.com/QCYTSN/dsh-dafeiyu)。
- 角色动画与光标素材署名及非商用限制完整保留在 [ASSET_LICENSE.md](./ASSET_LICENSE.md) 中。

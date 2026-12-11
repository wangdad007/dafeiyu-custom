# 大肥鱼：本机定制安装

## 工作范围
- 当前目录是 agent-dafeiyu 0.3.1 的 npm 安装目录，不是 Git 仓库。
- 环境为 macOS arm64、Node ESM；Node 要求 >=22.19。
- 本机已有陪伴扩展、原生多行气泡和 Claude 专用通知定制。
  未经明确要求，不重装/升级全局包，以免覆盖这些修改。
- 外置扩展工作区：~/.local/share/dafeiyu-companion/。
  详细维护说明见该目录 README.md。

## 常用命令
```sh
dafeiyu status
npm --prefix "$HOME/.local/share/dafeiyu-companion" test
bash "$HOME/.local/share/dafeiyu-companion/native-bubbles/test-native.sh"
```
- 第二条使用假采集器/假模型，不产生真实模型费用。
- 第三条编译并测试实际 AppKit 控制器，使用独立布局文件，
  会创建原生测试窗口，但不启动屏幕观察。
- 当前安装包缺少上游 test/、runtime/tests/ 和 Package.swift；
  不把根目录 npm test 或 swift test 当作可用的完整上游测试。
- 必要时通过 dafeiyu stop / dafeiyu start 重启；
  重启后屏幕陪伴保持停止，不替用户自动开始观察。

## 架构与修改入口
- bin/dafeiyu.mjs：CLI 与守护进程入口。
- src/daemon/daemon.js：来源事件、陪伴接入及统一 toPet()。
- src/providers/、src/core/companion-reducer.js、
  src/hub/provider-hub.js：来源适配、状态归约与显示仲裁。
- src/pet/pet-director.js：动画调度；
  src/pet/helper-process.js：原生 helper 生命周期。
- native/macos/Sources/PetController.swift：原生窗口、气泡、
  交互与通知；main.swift：逐行 JSON 协议入口。
- 外置扩展 src/：观察控制、采集客户端、模型请求及配置；
  native/main.swift 是独立采集工具，不是桌宠渲染器。

## 接入补丁与配置
- daemon.js、settings.html、settings.js 的陪伴接入由外置
  scripts/patch.js 生成。修改接入时同步维护生成器，
  使用 --stage / --install 校验流程，不绕过版本或哈希检查。
- ~/.dafeiyu/companion.json 保存陪伴配置；运行中通过已认证的
  /companion/config 更新，避免磁盘内容与内存配置不一致。
- 保存陪伴配置会停止观察；人设最多 2000 字符。
- 模型路由以外置 src/vision-client.js 为准：
  Haiku 入口映射 gpt-6-luna、effort=low，不随编程会话切换。
- 保留有效观察必须发言、忙碌避让、冷却及调用上限；
  不为测试绕过普通 SAY 的闲时门控或 80 字上限。

## 原生构建与回滚
- 不运行 native/macos/build.sh 或 npm run build:helper:darwin：
  它会先删除现有 app，本机还曾发生 x86_64 链接失败。
- 修改前备份当前源码与完整 helper app；从当前源码构建，
  不用缺少后续通知定制的旧源码快照覆盖。
- 原生构建使用独立暂存 app、arm64、macOS 12 target；
  链接 AppKit、UserNotifications、ApplicationServices、QuartzCore。
  保留 bundle 元数据，签名及架构验证、原生可视检查通过后再安装。
- PetController.swift 中 Claude 专用通知及失败回退必须保留；
  其他来源通知身份不变，不修改独立 Claude Notifications.app。
- 外置 scripts/restore.sh 只撤销陪伴接入；
  native-bubbles/restore.sh 只撤销多行气泡修复。
  回滚前核对当前文件及备份，不覆盖未知后续修改。

## 验证与隐私
- 不擅自开始真实观察，不为布局或设置测试调用模型。
- 气泡验证使用固定示例、独立布局文件和真实原生窗口；
  --headless 绕过渲染器，不能证明文字实际显示。
- 只截取测试桌宠窗口，不记录用户窗口截图、提示词、
  模型原文或密钥；不整份输出含凭据的 Claude settings.json。
- 不把 JS 发送计数等同于原生显示成功；可视变更须实际看图。

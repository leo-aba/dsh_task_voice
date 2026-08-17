# dsh-task-voice

> ⚡ **本项目全部代码与文档均由 AI 编写完成。**（README 亦由 AI 撰写）

DeepSeek Harness（DSH）语音提示插件：**任务执行完成**和**需要授权**时，通过 Windows 系统语音（TTS）在主机上播报；并提供**设置页可视化面板**调整语速、声音、开关，支持**上传自定义音频**代替朗读。

## 功能描述

### 语音播报

- **任务完成播报**：每个回合（任务）结束时，按结束原因播报对应文案：
  - 正常完成 → "任务完成"
  - 执行出错 → "任务执行出错"
  - 中断 / 中止 → "任务被中断 / 任务已中止"
  - 被阻塞 → "任务被阻塞，请查看"
  - 超出令牌上限 → "任务因令牌上限而停止"
- **授权请求播报**：工具请求越权执行、等待你批准时 → "需要你的授权：\<tool\> 请求执行操作"
- **提示音**：播报前可播放一声短促双响提示音（可关）
- **节流防刷屏**：多条通知排队播放，默认每 2 秒最多一条（子代理回合爆发时不会轰炸）

### 设置页可视化面板（设置 → 语音提示）

- 总开关 / 任务完成播报 / 授权播报 / 提示音 四个开关
- **语速滑块**（-10 ~ 10）
- **声音下拉**（自动枚举系统已装 SAPI 语音，含"跟随系统"自动选中文）
- **播报方式**：系统语音朗读 / 自定义音频
- **自定义音频**：上传 wav / mp3 / m4a / wma（≤2MB），页内试听预览、一键删除；播放失败自动回退系统语音朗读
- **试听按钮**：立即用当前设置播报一句
- 所有修改**即时生效**，无需重启

### 实现原理（简述）

- 宿主半区（`lib/index.js`）挂在 DSH 的 `session/event` 事件流上，订阅 `turn/end` 与 `approval/asked` 两个事件（与 `dsh-deepseek-quota` 同一接入点）
- 播报走 `powershell.exe` + `System.Speech`（TTS）或 WinRT `MediaPlayer`（自定义音频，不依赖 Windows Media Player 解码器）
- 设置通过自建 HTTP 路由读写，持久化在 `$DSH_HOME/storages/dsh-task-voice.json`，自定义音频存于 `$DSH_HOME/storages/dsh-task-voice-audio/`
- 浏览器半区（`src/factory.js` → 构建为 `lib/client.js`）在设置页注册 `settings.section` 槽位（与皮肤插件同一机制）

## 环境要求

- Windows（需要 `powershell.exe`，Windows 自带）
- DSH（DeepSeek Harness）web profile

## 安装方式

### 方式一：`dsh plugin` 命令（推荐）

在插件仓库目录（含 `package.json` 的根目录）执行：

```sh
dsh plugin --profile web add link:<本仓库绝对路径>
```

例如：

```sh
dsh plugin --profile web add link:E:/IDEA/harness_plugins/dsh_task_voice
```

`dsh plugin` 会通过 pnpm 安装依赖，并自动把声明了 `dsh.bundle` 的插件同步进 `dsh.profile.bundles`。

### 方式二：手动编辑 profile

编辑 `$DSH_HOME/profiles/web/package.json`：

```json
{
  "dependencies": {
    "dsh-task-voice": "link:<本仓库绝对路径>"
  },
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-task-voice"]
    }
  }
}
```

然后在 profile 目录执行 `dsh plugin --profile web install`（或 `pnpm install`）。

### 安装后

**重启 `dsh web`** 生效（bundle 列表在启动时组合；浏览器端插件随页面加载）。

## 卸载方式

### 方式一：`dsh plugin` 命令

```sh
dsh plugin --profile web remove dsh-task-voice
```

`dsh plugin` 会在 pnpm 移除依赖后自动把该插件从 `dsh.profile.bundles` 中移除。

### 方式二：手动编辑 profile

1. 从 `$DSH_HOME/profiles/web/package.json` 的 `dependencies` 删除 `dsh-task-voice` 条目
2. 从 `dsh.profile.bundles` 数组删除 `"dsh-task-voice"`
3. 在 profile 目录执行 `dsh plugin --profile web install`（或 `pnpm install`）

### 卸载后

- **重启 `dsh web`** 完全生效
- 残留数据（如需彻底清理）：删除 `$DSH_HOME/storages/dsh-task-voice.json`（设置）和 `$DSH_HOME/storages/dsh-task-voice-audio/`（自定义音频）

## 配置

默认配置见 `lib/index.js` 的 `DEFAULT_CONFIG`，日常在设置页可视化调整即可。如需在 profile 的 `cordis.patch.yml` 中覆盖默认值：

```yaml
- id: task-voice
  config:
    enabled: true
    onTurnEnd: true
    onApproval: true
    beep: true
    rate: 0            # -10 .. 10，语速
    voice: "Microsoft Huihui Desktop"   # "" = 跟随系统
    audioSource: "tts" # "tts" 系统语音朗读 | "custom" 自定义音频（缺失时回退 tts）
    minIntervalMs: 2000
    turnEndPhrases:
      completed: "任务完成"
      error: "任务执行出错"
    approvalTemplate: "需要你的授权：{tool} 请求执行操作"
    approvalFallback: "需要你的授权，请在页面确认"
```

> 注意：`config` 是默认层；设置页的修改会持久化并覆盖它。

## 开发

修改客户端代码后重建：

```sh
npm run build     # src/factory.js → lib/client.js
```

手动验证：

- `node smoke-test.mjs` — 模拟 `turn/end` 与 `approval/asked` 两个事件，应听到两句播报
- `node verify-tts.mjs` — 单独验证 TTS 通路（不吞 Speak 报错）
- `node verify-audio.mjs <音频路径>` — 单独验证自定义音频播放通路（确认"真正开始播放"才返回成功）

## License

MIT

---

*本项目（含全部代码、文档、测试工具）由 AI 全程编写完成。*

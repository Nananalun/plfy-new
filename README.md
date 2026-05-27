# GPT Image Batch

一个用于批量图生图翻译的 Electron 桌面工具，默认使用 `gpt-image-2`。

## 运行

```bash
npm.cmd start
```

如果只是预览网页界面：

```bash
npm.cmd run dev
```

## 使用

1. 在左侧填写 OpenAI API Key，或提前设置环境变量 `OPENAI_API_KEY`。
2. 选择一个或多个文件夹，每个文件夹会创建一个 job。
3. 点击“创建并运行”。
4. 输出图片会保存在所选文件夹下的 `translated` 子文件夹中，命名为 `原图名-translated.png`。输出格式可在设置里改成 `jpeg` 或 `webp`，输出文件夹名也可以在设置里改。

如果扫描子文件夹，输出目录会保留原来的层级。例如：

```text
D:\images\poster\a.png
D:\images\translated\poster\a-translated.png
```

## CPA 上游

如果填写了 CPA 上游地址，应用会把它当作 OpenAI-compatible API Base URL。CLIProxyAPI 默认端口是 `8317`，所以通常填写：

```text
http://localhost:8317
```

应用会自动拼成：

```text
http://localhost:8317/v1/images/edits
```

如果你的 CPA 已经配置了鉴权，就在 `CPA Key` 中填写对应 key；没有鉴权可以留空。

## 行为

- 支持多个 job 并发，左侧“并发 Job”可调整。
- job 状态会保存到本机应用数据目录，应用重开后会继续未完成任务。
- 单张图片遇到临时错误时会自动等待并重试；默认最多尝试 6 次，401/403/404/参数错误等不会反复重试。
- 前端图片预览分批渲染，避免大批量图片时卡顿。
- 生成后会把输出图规整回原图的像素宽高，避免生成文件尺寸变化。

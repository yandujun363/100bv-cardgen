# 100B 卡面工坊

纯前端的 **100B VTubers 真卡卡面生成器**：拼真卡、看翻牌、导出 PNG / 视频。
没有后端，卡片数据存在浏览器 IndexedDB，跨域能力由一个小油猴脚本补上。

> 对 `laplace.live/100bv` 卡面逻辑的静态分析复刻，不是官方工具。
> 生成的卡面和礼物码仅供本地收藏、截图、分享给群友。

## 功能

- **真卡卡面**：输入 B 站 mid，按粉丝阈值自动算档位 / 等级 / 排名；可手填昵称、头像、粉丝、舰长、投稿、团体、直播间。
- **翻牌动画**：卡背横向翻到卡面，时长按档位 0.82~1.34 秒；带 WebAudio 实时合成音效。
- **导出 PNG**：600 / 1200 / 1800 宽，圆角外透明，带完整流光与档位辉光。
- **导出视频**：实时录制翻牌，1080×1920 起步，支持 30/60 fps，可带音轨。**录制期间必须保持页面在前台**。
- **卡库**：IndexedDB 保存 / 搜索 / 载入 / 删除；可导入游戏存档或 JSON（只收真卡）。
- **油猴桥接**：未安装时自动隐藏「从 B 站填充 / 从游戏同步」。

## 运行与部署

ES Module 不能直接 `file://` 打开，起个静态服务：

```bash
cd 100bv-cardgen
python3 -m http.server 8080   # 打开 http://localhost:8080
```

部署把整个目录丢到任意静态托管即可，没有构建步骤、没有 Node 依赖。

## 油猴桥接

1. 安装 Tampermonkey / Violentmonkey，新建脚本贴入 `userscript/cardgen-bridge.user.js`（或直接拖进浏览器）。
2. 刷新本页，右上角显示「油猴已连接」，两个一键按钮出现。
3. 想从游戏同步：先在装好脚本的浏览器打开 `laplace.live/100bv`，脚本会把存档镜像到 GM 存储；再回本页点「从游戏同步」。

脚本只在带 `data-cardgen-app` 的页面启用，`@match` 可以收窄到自己的域名。
没有脚本时可以在 URL 加 `?mockBridge=1` 看界面和导出流程（假数据，不会被导入卡库）。

脚本用 `GM_xmlhttpRequest` 请求三个 B 站公开接口（不需要 Cookie）：
`x/web-interface/card`（昵称/头像/粉丝/投稿）、`Room/getRoomInfoOld`（直播间）、
`guardTab/topListNew`（大航海人数）。所属团体接口拿不到，留空即「个人势」。

## 导出

**PNG**：定妆照状态，带流光、辉光、盖章，圆角外透明。

**视频**：`canvas.captureStream` + `MediaRecorder` 实时录制「卡背停留 → 翻牌 → 定妆照停留」，
时长自动约 2.6~3.2 秒，也可选 4 / 5 秒。音效开启时音轨来自同一套 WebAudio 合成器。

## 限制

- **视频导出必须保持页面在前台。** 录制的是浏览器真实绘制出来的帧：标签页被切走、窗口最小化、
  锁屏时，浏览器会暂停页面绘制，`requestAnimationFrame` 也停摆，结果只能是静止画面或中途截断。
  代码里有三重拦截：页面在后台时按钮禁用、点导出前二次确认、录制中掉到后台直接中止并丢弃结果。
- **视频是实时录制，不是逐帧渲染。** 低端机、开了预览光效、窗口被大块遮挡或系统繁忙时会掉帧；
  导出后如果实际帧数明显偏少（低于预期 60%），会给出提示。要稳定成片请关掉预览光效并用 Chrome / Edge。
- **容器和编码由浏览器决定**：支持 MP4 的浏览器导出 MP4，其余导出 WebM（VP9/VP8 + Opus）。
  Safari 对 `MediaRecorder` 支持较晚，移动端浏览器还可能因为切后台或省电策略直接失败。
- **本地用 http 打开时，Chrome 会对下载的 blob 报一句「insecure connection」警告**（控制台里能看到），
  下载本身照常完成；部署到 HTTPS 就不会出现。
- **音效需要用户手势**：页面加载时不会自动出声；首次点击后 AudioContext 才可用。
  音效关闭时导出的视频没有音轨，且不会事后补。
- **头像受 B 站 CORS 约束**：头像走 `hdslb.com`（带 `Access-Control-Allow-Origin: *`）。
  如果哪天 B 站改了响应头，Canvas 会被污染，PNG / 视频导出会失败，只能改用油猴的 `image.dataUrl` 兜底。
- **排名是静态名单快照**（`data/roster.json`，`updatedAt` 2026-12-02），不随 B 站实时粉丝变化，可能差 1~10 名。
- **只做真卡**：虚构卡功能已移除，导入时只保留 `kind === "real"` 的卡。
- **没有后端也没有账号**：卡片和设置只在本机 IndexedDB，清站点数据或换浏览器就没了，不会同步。
- **预览默认关闭光效**：完整特效（多层径向渐变 + 实时重绘）在低端机上会明显掉帧，导出时自动开启。
- **档位 / 等级 / 礼物码是复刻算法**：和游戏某一版本的实现一致，游戏改版后可能需要跟着改。

## 数据与算法

- 档位阈值：`N 0 / UC 100 / R 1e3 / SR 1e4 / SSR 1e5 / UR 5e5 / SP 1e6 / SSP 2e6`；
  `SEC` 只属于特殊 uid `3493260125276695`。
- 等级：`floor(40 + 20 * log10(followers + 1))`。
- 排名：`1 + oR(oP(粉丝)) + 名单上方人数`，再减去名单里重复的同一 uid。
- 礼物码：`V1.<base64url(xor(payload))>.<fnv1a-base36>`。

细节在 `js/card.js` 头部注释里。

## 目录结构

```
100bv-cardgen/
├── index.html                 页面
├── css/app.css                界面样式
├── js/
│   ├── app.js                 表单 / 卡库 / 桥 / 导出
│   ├── card.js                档位、等级、排名、礼物码
│   ├── renderer.js            卡面 Canvas 渲染器 + 翻牌 / 视频时间轴
│   ├── flip.js                翻牌时长与档位配色
│   ├── audio.js               WebAudio 音效合成
│   ├── export.js              PNG / 视频导出
│   ├── db.js                  IndexedDB
│   └── bridge.js              页面 ↔ 油猴脚本桥
├── fonts/                     Barlow Condensed（OFL-1.1）
├── data/roster.json           游戏名单快照（算排名用）
└── userscript/cardgen-bridge.user.js
```

## 隐私

没有后端、没有埋点、没有上传。卡片与设置只在本机 IndexedDB；
油猴脚本只读 B 站公开接口和游戏存档的 `localStorage`，不读 Cookie、不写游戏数据。

## 许可

代码 MIT（见 `LICENSE`）。`fonts/` 下的 Barlow Condensed 为 SIL Open Font License 1.1。

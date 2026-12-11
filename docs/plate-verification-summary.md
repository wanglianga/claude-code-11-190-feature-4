# 铭牌特写专项验收记录（随视角对应 · 瓦片预算 · 翻面防旧图）

- 日期：2026-12-11（最终脚本复跑报告时间 `2026-12-11T03:06:08Z`）
- 验收脚本：`node tests/verify-plates.mjs`（`npm run verify:plates`）
- 报告：`docs/plate-verification.json`（机器可读，含全部 41 项检查、逐次请求、读清记录、场景快照与单处/往返对比）
- 画面证据：`docs/shots/plate-01..14-*.png`（均为真实 Chromium 画面截图，最终一轮重新生成）
- 被测产物：`release/`（Vite 构建，bundle `assets/index-CNHhXyBB.js`），由 `node tools/serve.mjs --port 8765 --dir release` 托管
- 网络条件：每个场景一个**全新 BrowserContext**，CDP `Network.setCacheDisabled` 空缓存 + `Network.emulateNetworkConditions`（下行 5 Mbps、上行 1 Mbps、RTT 100 ms）；Chromium 用 SwiftShader 软件渲染（与仓库既有 `tests/verify.mjs` 同一套启动参数）
- 结果：**41 / 41 项检查通过，0 失败，进程退出码 0**；定稿脚本在最终构建上连续两轮（含平板适配等待逻辑微调后）均 41/41。

同一最终产物上，既有拆装/叶轮套件 `node tests/verify.mjs` 复跑通过 **29 / 29**（首帧 817 ms，`docs/verification.json` 已刷新为 `2026-12-11T02:55Z`），铭牌功能未回归原有讲解台流程。

## 验收协议与结论

### A. 题目主流程：5 Mbps 新会话，正面远看 → 转到背面并放大 → 换版 → 回正面（`?case=4`，保留复现样本的 `#front/#back/#zoom/#zoom-out/#issue-2/#plate` id 与动词流）

| 检查 | 结果 | 最终轮实测 |
| --- | --- | --- |
| A0 启动停在正面 | ✅ | angle=0.000 |
| A1 未打开特写时无铭牌高精图 | ✅ | 铭牌图像响应 0、会话图像请求 0；仅预热约 9 KiB 的 `plates.json` 元数据（不含像素） |
| A2 转到背面朝向≈180° | ✅ | norm≈3.13–3.14 rad（Controller 680 ms 最短路径补间） |
| A3 **放大后 1 s 内背面 R1 编号读清** | ✅ | 点击 `#zoom` 到画布画出 `sample-back-R1`（**P71**，酒红底）读清 **371 ms**（轮询墙钟 233 ms）；本任务执行中四轮运行该值为 192/310/312/371/496 ms，全部 < 1 s |
| A4 身份正确（当前部件/面/图版/编号） | ✅ | `sample-back-R1 · 叶轮护罩铭牌 · R1 · P71`，部件 partId=7（铭牌） |
| A5 本次只取得背面 R1 图像 | ✅ | 仅 `R1-back.png 3803 B` 一个图像响应，无正面/他版 |
| A6 切 R2 后背面末位读清（P79，≤1 s） | ✅ | 423 ms；`sample-back-R2` 编号 **P79**、末位 `9`；`R2-back.png` 带样本语义的 250 ms 服务端额外等待仍满足 |
| A7 R2 背面字形身份 | ✅ | code=P79, lastGlyph=9（`plate-04-back-R2-P79.png`） |
| A8 切正面 R2 读清（P19）且整机转回 0° | ✅ | 215 ms；angleNorm=0.021；`plate-05-front-R2-P19.png` 实际画面为青底 **P19** |
| A9 正面 R2 字形身份 | ✅ | code=P19, lastGlyph=9 |
| A10 返回整机后朝向为正面 0° | ✅ | `#zoom-out` 后 angle=0.000；返回记录 `{face:"front", docKey:"sample-front-R2"}`；界面“最近返回整机朝向 0°（front）”（`plate-06-return-front.png`） |
| A11 无页面错误 | ✅ | pageerror=0 |

实际字形经截图人工复核：`plate-03` 背面 R1 **P71**、`plate-04` 背面 R2 **P79**、`plate-05` 正面 R2 **P19**、`plate-07` 主弹窗正面 R1 **P17**；画面上的读清条同时打印文档 key、等待毫秒与已收字节。

### B. 只放大一面（主界面弹窗，默认 `/`，真实点击 `[data-testid="plate-open"]`）

| 检查 | 结果 | 实测 |
| --- | --- | --- |
| B0 主界面未开特写无铭牌图像 | ✅ | 0 个铭牌图像响应 |
| B1 按当前正面打开 R1 并读清 P17（≤1 s） | ✅ | 315 ms；`sample-front-R1/P17/part7`（`plate-07-modal-front-R1-P17.png`） |
| B2 正面换 R2 读清 P19 | ✅ | 684 ms；code=P19 |
| B3 **只看正面时背面高精图零传输** | ✅ | 含 `-back` 的响应 0 个 / 0 B、网络请求 0；本会话只取得 `R1-front.png 3868 B` 与 `R2-front.png 5011 B` |
| B4 两版正面图像字节有计量 | ✅ | 3868 B + 5011 B |
| B5 返回整机且朝向保持正面 | ✅ | 返回记录 face=front，angle=0.000，弹窗卸载 |
| B6 无页面错误 | ✅ | 0 |

### C. 多次翻面 + 冷启动旧图竞争（防“旧图冒充”）

针对样本 case 4 的原始缺陷（`refreshPlate` 在 `await` 后无条件 `plate.src = image.src`，快速翻面时迟到的背面图覆盖正面）：本工程每次导航递增 generation；画面由渲染循环按**当前文档**拉式重绘瓦片；异步完成只写 URL→ImageBitmap 缓存；读清测量带 generation 令牌，过期导航不产生读清记录。

| 检查 | 结果 | 实测 |
| --- | --- | --- |
| C0/C1 初始正面 R1、切 R2 | ✅ | 280 ms（P17）、292 ms（P19） |
| C2 冷启动竞争：`#back`（`R2-back.png` 有 250 ms 延迟）后 120 ms 立即 `#front` | ✅ | 最终文档 `sample-front-R2/P19`，`lastDraw.docKey` 一致；铭牌空场区像素均值 `[9,39,51]` 判为青底正面；迟到的 `R2-back` 确实到达请求日志但**未上屏**（`plate-08-race-no-stale-front.png` 画面为 P19，读清条 601 ms / 4.9 KiB） |
| C3 七连击快速正/背/换版后停在背面 R2 | ✅ | 最终 `sample-back-R2/P79`，`lastDraw` 一致，loading=0，最终读清 293 ms（`plate-09-rapid-multi-flip-back-P79.png`：状态行“视角：背面 · 图版：R2 · 编号 P79 · 195 ms”，请求日志含四枚样本图） |
| C4 像素核对当前面底色 | ✅ | 铭牌空场区网格均值 `[84,35,51]` → `maroon-back`（酒红）；C2 为 `[9,39,51]` → `teal-front`（青） |
| C5 全程无页面错误 | ✅ | 0 |

### D. 合成大图：单处查看字节预算 + 平板宽度不可读

验收用合成大图 `audit-dense`（`tools/make_plate_assets.py` 按现有铭牌布局生成）：4096×1024，圆角米白边框、做旧斑点、12 行密集参数小字；两个目标分居两端——左端大号 `P17` 的末位 `7`（注册框 `{x:310,y:240,w:169,h:174}`，唯一落入瓦片 `tile-c0-r0.jpg`），右端“检修合格 / ✓ / 检修标记 / 2026-12”印章（框 `{x:3612,y:536,w:448,h:448}`，落入 `tile-c7-r1.jpg`）。全清网格 8×2=16 张 512×512 JPEG，**完整清晰图合计 527 075 B（514.7 KiB）**，另有 1280×320 预览 57 355 B（56.0 KiB）。

| 检查 | 结果 | 实测 |
| --- | --- | --- |
| D1 左端末位首次读清 | ✅ | 580 ms（最终轮）；读清所需瓦片仅 `tile-c0-r0.jpg` |
| D2 **单处首次读清所收图像 ≤ 该面完整清晰图的 1/2** | ✅ | 最终轮读清时刻已收 157 593 B（153.9 KiB，= c0r0+c1r0+预览三张并行到位）= 完整清晰图的 **29.9%**；更早一轮在读清瞬间仅 c0r0+c1r0 到位时为 100 238 B（97.9 KiB）= **19.0%**。两种调度下均远低于 50% |
| D3 读清所需全清瓦片 ≤ 总数一半 | ✅ | 1 / 16 |
| D4 目标与瓦片/期望字形一致 | ✅ | 左端期望 `7`、瓦片 `tile-c0-r0`；右端期望“检修合格”、瓦片 `tile-c7-r1` |
| D5 网络窗口计量一致 | ✅ | 实际收到 `tile-c0-r0 49.9 KiB + tile-c1-r0 48.0 KiB + preview 56.0 KiB` = 153.9 KiB |
| D6 1024×768 平板宽整图适配不可读 | ✅ | 落定 scale=**0.1397**（css 572×351）：末位目标框屏幕 24×24 px（字形本体约 17 px），检修印章框 63×63 px（其中文字 10–16 px）（`plate-11-audit-fit-tablet-1024.png`，状态行已正确显示“视角：合成大图 · 图版：AUDIT”） |
| D7 768 宽平板适配更小 | ✅ | 落定 scale=0.2002（单栏布局，css 更宽）：末位目标框高 35 px、印章框 90 px；前一轮 768 下 scale 0.1425 时分别为 25/64 px（`plate-12-audit-fit-tablet-768.png`） |

密集小字在整图适配平板宽度时完全不可读；放大定位到目标后瓦片以原生分辨率绘制，末位 `7` 与检修印章均清晰（`plate-10-audit-left-code-last-clear.png` 可见金色定位框住的大号 **7**，读清条 433 ms / 97.9 KiB；`plate-13-drag-to-right-mark.png` 为清晰的“检修合格”印章）。

### E. 同一张合成图：单处 vs 两端来回（等待 / 回访请求 / 累计图像量）

全新 throttled 上下文，先开左端，再用真实按钮定位与真实鼠标拖动在两端往返；每段读清、新增请求/字节写入 `comparison.pingpong.legs`。最终轮（定稿脚本）数据：

| 路段 | 动作 | 读清等待 | 本段新增图像请求 | 本段新增字节 | 说明 |
| --- | --- | --- | --- | --- | --- |
| L1 | 打开大图并定位左端末位 | 576 ms | — | — | 仅需 c0r0（D 场景同口径） |
| R1 | 定位右端检修标记（460 ms 平移动画 + 扫掠） | 1693 ms | 6 | 212.4 KiB | 右端 c7-r1 与沿途 c6/c7/c4/c5 邻接瓦片 |
| L2 | **再次返回左端** | 504 ms | **0** | **0 B** | 左端末位瓦片与扫掠瓦片均已在内存缓存，无任何新请求（E5） |
| R2 | **再次返回右端** | 502 ms | **0** | **0 B** | 右端印章瓦片及沿途瓦片全部缓存命中（E6） |
| 拖动 | 真实鼠标多手势沿同一面左→右→左 | — | — | — | 右扫 1 个手势到达图像中心 x=3513（阈值 >3300），左扫 4 个手势回到 x=583（<800）；缓存 11→17 张、loading=0（E7，`plate-13/14`） |
| 累计 | 两端来回结束 | — | 17 个图像响应（16 瓦片 + 预览） | **584 430 B（570.7 KiB）** | 内存缓存 17 张；全会话（含清单）约 579.8 KiB（E8） |

更早一轮（动画调度不同）的路段明细为 R1 4 请求/95.0 KiB、L2 2 请求/27.2 KiB（仅 c5 邻接瓦片）、R2 4 请求/219.9 KiB——路段窗口把平移动画沿途新进入视口的瓦片计入当段，因此**逐段请求数随调度波动，但两条不变量在所有轮次成立**：① 两个端点目标瓦片 `tile-c0-r0`、`tile-c7-r1` 回访时零重新下载；② 累计收到的是完整瓦片集 + 预览（约等于该面完整清晰图），重复查看不产生重复端点流量。

对比结论（同一张图、同一 5 Mbps/100 ms 条件）：

- **单处查看**：首次读清只收 97.9–153.9 KiB，即完整清晰图的 **19.0%–29.9%**，所需全清瓦片 1/16；
- **两端来回查看**：随定位补间/拖动扫过整面，累计收到 **570.7 KiB / 17 个响应**（完整瓦片集 + 预览），但已访问端点的回访在最终轮做到 **0 新请求**（`Map<URL, ImageBitmap>` 缓存）；各段读清等待、再次返回请求数、累计图像量均由脚本与 `PlateSession` 遥测双重记录在 `docs/plate-verification.json`。

## 复现方式

```sh
npm ci
npm run build
node tools/serve.mjs --port 8765 --dir release   # 终端 A（默认绑定 0.0.0.0，Docker 端口映射可达）
npm run verify:plates                            # 终端 B：41 项 + docs/plate-verification.json + docs/shots/plate-*.png
npm run verify                                   # 原有拆装/叶轮 29 项回归
npm run verify:all                               # 顺序跑两套
```

重新生成铭牌资产（可选，生成物已在 `public/plates/` 并随 `release/` 发布，Docker 构建无需 Python）：

```sh
/opt/python-3.12/bin/python3 -m venv .venv
.venv/bin/pip install Pillow -i https://pypi.tuna.tsinghua.edu.cn/simple
.venv/bin/python tools/make_plate_assets.py
```

## 备注：主机负载对绝对耗时的影响

本容器为 16 核 / 10 GB 的共享执行环境，多轮套件与其他进程并行时 1 分钟负载曾到 7–11。任务硬性要求的“放大后 1 秒内辨出背面编号”在全部运行中通过（主流程 A3 为 192–496 ms）；E 路动画定位含 460 ms 补间与 SwiftShader 帧调度，高负载下个别路段读清到 1.1–1.7 s，不属于题目规定的 1 秒口径。字节预算、身份/字形、防旧图、零跨面传输、缓存回访等均为确定性断言，多轮结论一致（41/41）。

# 资产来源与烘焙说明

## 题目样本反馈了什么

`fixture.zip` 里的 `release/` 演示了讲解台的基本交互，但存在几处与题目要求冲突的缺陷，本工程逐条修正：

| 样本表现 | 与要求的冲突 | 本工程的修正 |
| --- | --- | --- |
| 首屏直接 `A-detail.mesh`（276 KiB），且把 216 KiB 的 JS + CSS 也放在首屏 | 首圈资源体量远超 256 KiB，首帧慢 | 拆成整机 / 叶轮两段，首屏只取当前泵整机片段（约 40–44 KiB），JS/CSS 也压缩并同域 |
| 启动后立刻预取 `B-detail.mesh` | 另一台泵被完整下载 | 启动与首圈**只加载当前泵**；切换泵时才按需下载 |
| `scene = target` 在 `await` 之后才赋值，先画旧场景再 `await` 数据 | 短暂画出上一台泵的部件 | 步骤/换泵都在片段**全部落盘后整体切换**，步骤、部件名、护罩状态一起更新 |
| 打开护罩只有 0/1/2 三种抽象状态，没有护罩动画与零件身份 | 无法“按顺序打开/合回护罩”、无法核对部件身份 | 独立护罩铰链动画，步骤 0/1/2 与部件名一一对应；剖切泵体让叶轮正反两向都能数清 |
| 部件是画在 2D 画布上的椭圆，不是真模型，叶轮片数不可辨 | “第一圈看清握把/外部特征”“数清实际叶片”不满足 | 原生 WebGL2 实体模型：护罩、握把、螺栓、铭牌、叶轮都真正建模 |
| 没有对网络字节与等待的计量 | 无法记录实收资料/等待 | 内建验收面板 + `window.__pumpTest` 暴露精确字节与阶段时间 |

## 几何与比例

样本网格（`A-overview.mesh` / `A-detail.mesh`）显示这是一台面向观众的盘状泵：外径约 0.12–0.68，按 37 个 10° 角度台阶、13 个半径环生成。运行时几何沿用这套比例（护罩半径约 0.63–0.68、叶轮直径约 0.8、泵体深度约 0.5），但重新建模成实体件，以便：

- 护罩是带握把、螺栓、铭牌的真实门板（铰链在右缘）；
- 叶轮按 `count` 生成真实叶片（A=6 直叶、B=7 弯叶），并加前后盖环；
- 泵体做成剖切（后端开孔），保证转一圈的每个角度都能看到叶轮与片数。

## 二进制格式（`.bin`，`PMP3`）

```
header 40 B : 'PMP3', u16 version, u16 partCount, u32 totalVerts,
              u32 totalIdx, u32 flags(bit0=B), f32 radius, f32 anchorY, reserved
per-part 48 B: u16 id, u16 flags, u16 material, u8 rgba, u16 pad,
              u32 vStart, u32 vCount, u32 iStart, u32 iCount,
              f32 cx, f32 cy, f32 cz, f32 scale, reserved
vertices 12 B: i16 xyz(quantized by part scale), i8 nxyz, u8 uv, u8 pad
indices  u16: 全局顶点下标
```

每件按自身包围盒量化，`aPos * uScale + uOffset` 在顶点着色器里还原，节省带宽并保持小文件。

## 预算

| 文件 | 字节 | gzip |
| --- | --- | --- |
| `A-home.bin` | ~40 KiB | ~21 KiB |
| `A-impeller.bin` | ~17 KiB | ~8 KiB |
| `B-home.bin` | ~44 KiB | ~25 KiB |
| `B-impeller.bin` | ~21 KiB | ~10 KiB |
| `exhibits.json`（内联进首页） | ~2.5 KiB | ~1 KiB |
| JS + CSS（Vite 压缩） | ~228 KiB | ~72 KiB |

首圈实际相关的是“内联清单 + 当前泵整机 + 当前泵叶轮”，约 60–65 KiB；另一台泵的片段完全不发请求。

## 铭牌特写资产（随视角的两面 × 两版图 + 合成大图）

题目 case 4 的铭牌场景在本工程中做成数据驱动的瓦片特写，资产由 `tools/make_plate_assets.py` 离线生成（Pillow + 系统文泉驿正黑/DejaVu 字体；生成物已提交到 `public/plates/`，Docker 构建不需要 Python）：

- **四枚样本铭牌**（`data/source/R{1,2}-{front,back}.png`，544×164，逐字节复制到 `public/plates/sample/`）：
  - 正面 R1 = `P17`（青底）、正面 R2 = `P19`（末位 7→9 换版）；
  - 背面 R1 = `P71`（酒红底）、背面 R2 = `P79`（末位 1→9 换版）。
  - 每枚是单瓦片文档，清单里带 `code/lastGlyph` 与末位字符的精确像素框 `targets[code-last].rect`。
- **合成验收大图** `audit-dense`（4096×1024，`data/plates-src/audit-master.png` 为不发布的母版）：按现有铭牌布局绘制圆角米白边框、做旧斑点、密集参数小字；两个目标分居两端——左端大号 `P17` 的末位 `7`（落在瓦片 `tile-c0-r0.jpg`），右端圆角“检修合格 / ✓ / 检修标记 / 2026-12”印章（落在 `tile-c7-r1.jpg`）。整图缩到平板宽度（1024/768）时目标只有约 24 px 高，不可读。
- **瓦片金字塔（单层全清网格）**：8 列 × 2 行 = 16 张 512×512 JPEG（q90、4:4:4），外加 1280×320 q78 的整图预览 `preview.jpg` 作为即时底图；`public/plates/plates.json` 记录每个文档的瓦片矩形、字节数、sha256、目标框与 `fullClearBytes`（16 张全清瓦片之和，约 515 KiB）。

加载与防旧图机制（`src/plates/PlateSession.ts`）：

1. 远看整机时**不请求任何铭牌图像**；启动后只预热约 9 KiB 的 `plates.json` 元数据。打开特写才按当前视角面（正面=角 0°、背面=角 π，与 3D 转盘约定一致）和图版取对应文档。
2. 画布每帧按当前视口只绘制“预览底图 + 与视口相交的全清瓦片”；瓦片经 `fetch → createImageBitmap` 进入按 URL 索引的内存缓存，再次回到同一端**不发新请求**。
3. 异步瓦片完成只写缓存；画面是每帧从“当前文档”拉式重绘的，配合每次导航递增的 generation 与待清测量令牌，快速正反面/换版时迟到的旧图在结构上不可能覆盖当前画面，也不会被记成当前图版的读清。
4. “读清”时刻 = 导航所需目标瓦片全部解码且已上屏（动画定位还需平移动画落定）；`clear` 记录给出从点击动作起的等待毫秒与当时已收字节。
5. 单端查看的字节预算由空间分片天然满足：只看左端时读清所需的最小集合是 1 张目标瓦片（+并行到达的相邻瓦片/预览），实测首次读清约为该面完整清晰图的 **19%**（脚本 `tests/verify-plates.mjs` D2），远低于 1/2 上限。

复现铭牌资产：

```sh
/opt/python-3.12/bin/python3 -m venv .venv
.venv/bin/pip install Pillow -i https://pypi.tuna.tsinghua.edu.cn/simple
.venv/bin/python tools/make_plate_assets.py   # 重新生成 public/plates 与清单
```

铭牌专项验收：`npm run build && node tools/serve.mjs --port 8765 --dir release` 后 `npm run verify:plates`（5 Mbps/100 ms、空缓存、每场景新 Chromium 会话；结果写 `docs/plate-verification.json`，截图写 `docs/shots/plate-*.png`）。

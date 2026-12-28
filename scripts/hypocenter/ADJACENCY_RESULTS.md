# 测站邻接表优化验收

纯 JS 实现在 [StationAdjacency.js](../../src/features/stations/StationAdjacency.js)。三套台网沿用原来的距离和方位角公式，临时建立 KDBush 索引，按需扩大查询范围。候选站按精确球面距离筛选，同距时按站表顺序排列。跨越日期变更线或接近极点时使用 geokdbush 查询。两项依赖都已在项目中使用。

- NIED 和 P-Alert 的检出表按下标配对保存测站 ID 和触发时间容差（毫秒）。推算表单独保存 ID 和站间距离（千米），供关联和测站密度计算使用。两类数值都使用 `Float64Array`。
- KMA 只保留 30 km 内按距离排序的 ID。数字字符串坐标在查询前转为数值，原始站表保持不变。
- 两个震源推算 Worker 初始化时只接收推算表。广度计算在需要时使用去重后的拾取坐标。未增加 Worker、缓存或 WASM 依赖。

## 浏览器结果

在 Windows x64、i5-12400、无头 Edge 159.0.4402.78 中，对比 `c16e832` 和最终版。每组预热 2 次再测 9 次。构表时间只覆盖同步构表函数，不含网络、Vue、地图和测站实例初始化。

| 台网 | 旧版中位数 | 新版中位数 | 新版最大值 | 降幅 |
|---|---:|---:|---:|---:|
| NIED 1,725 站 | 716.3 ms | 62.9 ms | 66.9 ms | 91.2% |
| P-Alert 787 站 | 235.9 ms | 63.6 ms | 67.9 ms | 73.0% |
| KMA 模拟 20 × 20 | 9.7 ms | 1.5 ms | 2.2 ms | 84.5% |

NIED 和 P-Alert 仍在主线程同步构表，单次可能超过 50 ms。该成本发生在站表初始化或重建时。KMA 使用合成网格和单元测试，未用真实 KMA 站表回放。没有测量 Tauri WebView2 客户端。

用单独的 Web Worker 接收并持有初始化数据，收到后立即回复。对页面和 Worker 分别强制 GC，取 `usedSize + backingStorageSize` 的增量中位数。传输耗时从发送开始计到收到确认，排除了推算器初始化。

| 台网 | 页面 MiB，旧 → 新 | Worker MiB，旧 → 新 | 往返中位数，旧 → 新 |
|---|---:|---:|---:|
| NIED | 46.654 → 0.893 | 23.815 → 0.514 | 34.9 → 3.1 ms |
| P-Alert 787 站 | 10.395 → 1.477 | 7.889 → 1.578 | 31.3 → 7.2 ms |
| KMA 模拟网格 | 1.726 → 0.024 | 无 | 无 |

NIED 与 P-Alert 两组页面和 Worker 的增量相加，约从 **88.75 MiB 降到 4.46 MiB**，减少约 **95%**。这个口径只描述站间关系数据的保留量，不能直接推算整个应用的常驻内存。每组新版构表和释放 11 轮后，页面和 Worker 相对开始时的堆增量合计均低于 0.12 MiB。

另用 `pnpm build` 的两个实际 Worker 分别创建 3 次，每个实例做两轮重置和更新。每个台网的结果均非空且重复一致，测试服务器共返回 6 次 WASM 文件。实际求解调用次数在下方离线回放中核对。

## Node 分阶段对比

Windows x64，Node 24.21.0。各预热 2 次、测 11 次，表中为构表中位数和 P95，单位为毫秒。每组只有 11 次测量，按向上取整的分位算法，P95 即本组最大值。

| 站表 | 原始构表 `c16e832` | 调整存储后 `cb23d1b` | 最终版 |
|---|---:|---:|---:|
| NIED 1,725 站 | 736.75 / 795.39 | 728.73 / 765.72 | 43.42 / 60.02 |
| P-Alert 787 站 | 330.57 / 537.58 | 312.85 / 348.50 | 46.17 / 50.46 |
| P-Alert 786 站 | 288.07 / 317.61 | 313.15 / 351.71 | 44.15 / 47.22 |
| KMA 模拟网格 | 6.62 / 11.00 | 7.82 / 9.42 | 1.12 / 2.01 |

### 各阶段节省的内存

同时保留 NIED 和 P-Alert 787 站两套表，并用 `structuredClone` 模拟各自的初始化副本。每一版预热 2 次再测 5 次。下表分别列出强制 GC 后 `heapUsed + arrayBuffers` 增量的中位数，单位为 MiB。Node 和 Edge 的对象布局、内存统计口径不同，结果分别比较。

| 阶段 | 主表 | 初始化副本 | 合计 |
|---|---:|---:|---:|
| 原始实现 `c16e832` | 62.41 | 34.86 | 97.27 |
| 移除全站距离矩阵 `9ecdde0` | 34.46 | 6.91 | 41.37 |
| 检出表按邻站保存容差 `677f026` | 6.47 | 6.91 | 13.38 |
| 推算表按下标保存 ID 和距离 `cb23d1b` | 3.51 | 3.06 | 6.58 |
| 最终版 | 3.52 | 3.06 | 6.58 |

存储结构调整减少了约 90.7 MiB，其中距离矩阵约占 55.9 MiB，检出表约占 28.0 MiB，推算表约占 6.8 MiB。临时索引主要缩短构表耗时。每版另外启动 3 个独立 Node 进程，构建两套表并克隆初始化数据，原始实现、第四阶段和最终查询方案的进程峰值 RSS 中位数分别为 219.7、126.3、85.9 MiB，包含运行时和归档加载。

### 按需计算广度的开销

取归档 `e01-t1271` 的前 5、20、49、50 个不同测站，比较新旧 `createInactivePenaltyContext` 的完整返回值和耗时。每组交替执行两个版本，预热 10 批，测 51 批，每批 100 次。四组返回值严格相等。每批平均单次耗时的配对差值中位数依次约为 +0.0004、+0.0073、+0.0463 和 0 ms。

当前参数下，每次建立惩罚上下文最多计算 49 × 48 ÷ 2 = 1,176 个站对。达到 50 站时跳过广度。一次更新可能涉及多个事件簇或多次拟合，因此单次上限不能当成整帧上限。

## 结果一致性

四组站表与原始实现的摘要逐组相等，包含邻站 ID、顺序、检出容差和推算距离。计入自身和有向关系，NIED 有 10,023 条检出关系和 20,656 条推算关系，P-Alert 787 站分别有 52,039 和 52,413 条。

两个后端分别使用当前检测代码、原始测站帧和虚拟时钟，逐帧与改动前冻结的 `wasm.local/wasm` 对照。该基线也已与原始 JS 回放核对。检查时间戳、提交给推算器的输入、显示结果、簇成员及历史状态，并按窗口核对拟合次数。下表帧数和拟合次数按单个后端计。

| 台网 | 窗口 | 原始帧 | 有效更新 | 拟合 | JS 差异 | WASM 差异 | WASM 回退 |
|---|---:|---:|---:|---:|---:|---:|---:|
| NIED | 64 | 31,813 | 31,813 | 7,450 | 0 | 0 | 0 |
| P-Alert | 15 | 5,400 | 5,381 | 561 | 0 | 0 | 0 |
| 合计 | 79 | 37,213 | 37,194 | 8,011 | 0 | 0 | 0 |

P-Alert 原始资料有 19 帧缺测。每个窗口按顺序同步处理，不模拟线上 Worker 忙碌时的合帧，也不把并行回放耗时当作线上延迟。

- 40 组独立归档输入，分别使用和不使用历史解，80 组 JS 与 WASM 完整拟合结果严格相等。
- [静冈 301 帧回放](../../etc/performance/README.md) 使用真实 Vue 响应式逻辑，峰值 620 个活跃站，逐帧检测快照摘要与原始基线相等。
- `tests/*.test.js` 通过 408 项。`pnpm wasm:test` 通过 2 项 Rust 和 11 项 Node 测试，其中部分与前者重合。`pnpm build` 通过，Vite 提示部分产物超过 500 kB。

## 复验

在仓库根目录使用 PowerShell。数据归档和生成结果保存在被忽略的本地目录中，目录结构见 [README](README.md)。没有归档时可以运行邻接表单元测试。

```powershell
node --test tests/StationAdjacency.test.js
node --experimental-vm-modules --test --test-isolation=none --test-reporter=spec tests/*.test.js
pnpm wasm:test
pnpm build
```

在 `c16e832` 版本可将 `adjacency.mjs` 的标准输出保存为 UTF-8 的 `baseline.jsonl`，每个站表一行。在当前版本设定 `ADJACENCY_BASELINE` 可核对全部摘要。未设定时仅核对同次运行中各轮是否一致。脚本逐个测量站表，分阶段同时持有两套表的实验和浏览器测量单独执行。

```powershell
$env:ADJACENCY_BASELINE = 'etc/hypocenter/test/adjacency.local/baseline.jsonl'
node --experimental-vm-modules --expose-gc scripts/hypocenter/adjacency.mjs
$env:REPLAY_BASELINE = 'etc/hypocenter/test/wasm.local/wasm'
$env:REPLAY_THREADS = '5'
node --experimental-vm-modules scripts/hypocenter/replay.mjs js
node --experimental-vm-modules scripts/hypocenter/replay.mjs wasm
$env:REPEATS = '1'
node --experimental-vm-modules scripts/hypocenter/benchmark.mjs
node --experimental-vm-modules etc/performance/nied_replay.mjs --check
```

`--check` 需要已有的静冈 `baseline.json`，对照其快照摘要且保留既有结果文件。原始 JS 和 WASM 回放归档保留在 `wasm.local`，新窗口文件写入 `adjacency.local`。

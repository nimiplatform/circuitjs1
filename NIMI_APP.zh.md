# CircuitJS1 电路仿真器

实时交互式模拟、数字与混合信号电子电路仿真器，提供动态电流流动显示、可调开关与滑块、实时示波器，以及按需调用的 Nimi AI 电路实验室。

## 立即可用的功能

- **打开即可仿真**：启动 CircuitJS1 后即可进入实时交互画布，直观查看节点电压颜色、移动电流点与示波器波形。可从 **Circuits** 菜单载入内置经典电路，或使用顶部工具栏直接绘制元器件。
- **编辑、测量与导出**：点击元器件查看实时电压、电流与功耗，通过滑块或右键 **Edit** 调整参数，添加示波器观察波形，并将电路导出为 CircuitJS1 文本/本地文件、SPICE 网表、KiCad 原理图、PNG 图片或 SVG 矢量图。
- **AI 设计电路**：点击工具栏中的 **AI Lab**，选择 **Design Circuit** 模式并输入自然语言需求（例如 RC 低通滤波器、同相运放放大器或 555 定时器闪烁电路），生成并校验有效网表后点击 **Load on Canvas** 即可一键载入画布并实时运行仿真。
- **AI 讲解当前电路**：在 **AI Lab** 中切换到 **Explain Active Circuit** 模式，自动读取当前画布电路结构，流式输出拓扑解析、关键节点电压、电流路径与参数优化建议。

## 配置与 Nimi 连接

- **无需登录即可仿真**：电路绘制、实时矩阵求解、内置示例库以及本地导入导出功能均可在访客预览状态下直接使用，无需预先连接 Nimi Runtime。
- **按需连接 AI 模型槽位**：AI 电路设计与讲解使用 `designer`（`text.generate`）模型槽位。仅在您主动触发 AI 操作且尚未连接 Nimi 或未配置模型时，Nimi Center 会自动弹出引导配置；您也可以在 AI Lab 抽屉内的模型胶囊处随时切换本地或云端模型。

## 数据去向与本地存储

- **本地优先**：当前画布电路、撤销历史、自动恢复记录和界面偏好均由 CircuitJS1 保存在本地浏览器/应用存储中，并支持随时导出本地文件。与 Nimi 短暂断连绝不会清空您的画布电路。
- **AI 请求数据**：使用 **Design Circuit** 时，您的自然语言描述会通过您的 Nimi Runtime 发送至 `designer` 槽位对应的模型；使用 **Explain Active Circuit** 时，当前画布导出的电路文本/XML 也会随问题一同发送以供分析。本版本不加载外部 Dropbox 脚本或第三方追踪器。

## 已知限制

- 复杂非线性电路或时间常数差异较大的电路可能需要在右侧栏调整仿真速度或在菜单中调整时间步长。
- AI 生成的 CircuitJS1 网表在启用 **Load on Canvas** 前会经过格式与元器件校验，但较复杂的多芯片电路仍建议人工核对接地参考、电源电压与元器件取值。
- 本 Nimi 构建已移除上游 Dropbox 外部导入与浏览器 Service Worker 缓存，请使用 **File -> Open File...**、**Import From Text...** 或 **Save As...** 管理本地电路文件。

## 帮助与上游致谢

- Nimi App 问题反馈：https://github.com/nimiplatform/circuitjs1/issues
- 上游 CircuitJS1 仓库（Paul Falstad 与 Iain Sharp，GPL-2.0-or-later）：https://github.com/pfalstad/circuitjs1
- 原版文档与仿真器说明：https://www.falstad.com/circuit/

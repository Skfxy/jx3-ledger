# 心法图标（本地资源）

- 来源：剑网3魔盒图标库 <https://www.jx3box.com/app/design/icon>
- 直链格式：`https://img.jx3box.com/image/xf/<心法ID>.png`（48×48 PNG）
- 收录范围：正式服 21 个门派/流派的 33 个心法（含万灵山庄·山海心诀 10756、段氏·周天功 10786、无相楼·幽罗引 10821），文件名即心法 ID
- 重新拉取：`node scripts/fetch-xinfa-icons.mjs`

**运行时不联网**（INV-2）：这些文件随安装包分发，代码里通过 `import.meta.glob` 打进 bundle，不存在任何远程图片请求。

**版权**：图标版权归西山居所有，魔盒仅作展示分发；本项目仅本地界面使用，不二次分发为独立素材包。授权问题见 PRD OQ-11。

以后新门派上线、表里还没收录时，`xinfaVisual()` 会自动退回「门派首字 + 门派色」的圆点，补上 ID 与图标后自动切换。
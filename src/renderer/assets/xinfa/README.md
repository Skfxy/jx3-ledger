# 心法图标（本地资源）

- 来源：剑网3魔盒图标库 <https://www.jx3box.com/app/design/icon>
- 直链格式：`https://img.jx3box.com/image/xf/<心法ID>.png`（48×48 PNG）
- 收录范围：正式服 19 个门派的 30 个心法，文件名即心法 ID
- 重新拉取：`node scripts/fetch-xinfa-icons.mjs`

**运行时不联网**（INV-2）：这些文件随安装包分发，代码里通过 `import.meta.glob` 打进 bundle，不存在任何远程图片请求。

**版权**：图标版权归西山居所有，魔盒仅作展示分发；本项目仅本地界面使用，不二次分发为独立素材包。授权问题见 PRD OQ-11。

万灵山庄（山海心诀）、段氏（周天功）暂未收录——不知道心法 ID，也不猜。`xinfaVisual()` 对未收录心法会退回「门派首字 + 门派色」的圆点，补上 ID 后自动切换成图标。

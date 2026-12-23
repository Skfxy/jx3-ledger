# 门派矢量图标（本地资源）

- 来源：剑网3魔盒矢量库 <https://www.jx3box.com/app/design/vector>
- 直链格式：`https://cdn.jx3box.com/design/vector/school/<门派ID>.svg`
- 收录范围：正式服 21 个门派/流派，文件名即魔盒门派 ID
- 重新拉取：`node scripts/fetch-school-icons.mjs`

**运行时不联网**（INV-2）：SVG 随安装包分发，由 `src/renderer/utils/school-icons.ts` 通过 `import.meta.glob` 打进 bundle；悬浮球用 CSS 滤镜渲染为纯白矢量图标。

**版权**：图标版权归西山居所有，魔盒仅作展示分发；本项目仅本地界面使用，不二次分发为独立素材包。
<script setup lang="ts">
import { computed } from 'vue'
import { splitGold } from '@renderer/utils/gold'

/**
 * 构建期打进包里的两张货币图标，都取自剑三图标库（`https://cdn.jx3box.com/icon/<ID>.png`）：
 * - `jinzhuan.png` ← ID 94，`System\Coin\coin01`，游戏内货币栏的「金砖」
 * - `yuanbao.png`  ← ID 95，`System\Coin\coin02`，游戏内货币栏的「金元宝」
 * 两枚都裁掉品质边框、留 48×48 透明底，明细行里才不会出现一圈彩色描边。
 */
const ICONS = import.meta.glob<string>('../assets/currency/*.png', {
  eager: true,
  import: 'default'
})
const brickIcon = ICONS['../assets/currency/jinzhuan.png']
const ingotIcon = ICONS['../assets/currency/yuanbao.png']

/**
 * 金额（金砖 / 元宝）。
 *
 * 一个金砖 = 10000 金，零头用元宝表示，读作「12 金砖 8000 元宝」——
 * 数字在前、图标在后，和玩家念的顺序一致。
 * 字号默认跟随父元素（金额列 15px、合计行 12px 各按自己的排版走）。
 */
const props = withDefaults(
  defineProps<{
    value: number
    showPlus?: boolean
    size?: 'inherit' | 'sm'
  }>(),
  { showPlus: false, size: 'inherit' }
)

const split = computed(() => splitGold(props.value, props.showPlus))
</script>

<template>
  <span class="gold" :class="`is-${size}`">
    <span v-if="split.sign" class="gold-sign">{{ split.sign }}</span>
    <span v-for="part in split.parts" :key="part.unit" class="gold-part">
      <span class="gold-amount">{{ part.amount }}</span>
      <img
        class="gold-icon"
        :src="part.unit === 'brick' ? brickIcon : ingotIcon"
        :alt="part.unit === 'brick' ? '金砖' : '元宝'"
        :title="part.unit === 'brick' ? '一金砖 = 10000 金' : '零头按金算'"
      />
    </span>
  </span>
</template>

<style scoped>
.gold {
  display: inline-flex;
  align-items: baseline;
  gap: 1px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  font-size: inherit;
}

.gold-part {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

/* 两段之间留一点呼吸，不然 12 金砖 8003 会粘成一个数 */
.gold-part + .gold-part {
  margin-left: 4px;
}

.gold-sign {
  margin-right: 1px;
}

/* 图标的视觉重量要压过字号一点，否则金砖在深色数字旁看着像小方块 */
.gold-icon {
  width: 1.15em;
  height: 1.15em;
  object-fit: contain;
  flex: none;
}

.is-sm {
  font-size: 11px;
}
</style>

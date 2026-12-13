<template>
  <el-select ref="selectRef" v-bind="$attrs" :popperClass="query ? '' : 'modelSelectCascade'" @visibleChange="query = ''">
    <template v-for="(_, slotName) in $slots" #[slotName]="slotProps">
      <slot :name="slotName" v-bind="slotProps ?? {}" />
    </template>
    <template v-if="empty && !$attrs.loading && modelLoginGuide && !$slots.empty" #empty>
      <component :is="modelLoginGuide" @login="selectRef?.blur()" />
    </template>
  </el-select>
</template>

<script setup lang="ts">
import { inject, onMounted, ref, type Component, type ComputedRef } from "vue";
import { ElSelect } from "element-plus";

defineOptions({ inheritAttrs: false });
defineProps<{ empty: boolean }>();
defineSlots<InstanceType<typeof ElSelect>["$slots"]>();
const selectRef = ref<InstanceType<typeof ElSelect>>();
const modelLoginGuide = inject<ComputedRef<Component | undefined> | undefined>("modelLoginGuide", undefined);
// 下拉默认按供应商分两级（悬停供应商展开模型）；输入搜索时退回平铺的过滤结果。
const query = ref("");

onMounted(() => {
  const input = (selectRef.value?.$el as HTMLElement | undefined)?.querySelector("input");
  input?.addEventListener("input", () => { query.value = input.value; });
});
</script>

<style lang="scss">
// 只有两个以上供应商时才分两级；el-option-group 的结构：wrap > title + li > ul.el-select-group > 选项。
.modelSelectCascade:has(.el-select-group__wrap ~ .el-select-group__wrap) {
  .el-scrollbar,
  .el-select-dropdown__wrap {
    overflow: visible;
    max-height: none;
  }

  .el-select-group__wrap {
    position: relative;

    &:not(:last-of-type)::after {
      display: none;
    }

    &:not(:last-of-type) {
      padding-bottom: 0;
    }

    > .el-select-group__title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      height: 34px;
      margin: 0 6px;
      padding: 0 10px;
      border-radius: 6px;
      color: var(--el-text-color-regular);
      font-size: 14px;
      line-height: 34px;
      cursor: default;

      &::after {
        content: "›";
        color: var(--el-text-color-secondary);
        font-size: 16px;
      }
    }

    &:has(.is-selected) > .el-select-group__title {
      color: var(--el-color-primary);
      font-weight: 600;
    }

    > li:not(.el-select-group__title) {
      display: none;
      position: absolute;
      top: -6px;
      left: 100%;
      z-index: 1;
      padding-left: 4px;
    }

    &:hover {
      > .el-select-group__title {
        background: var(--el-fill-color-light);
      }

      > li:not(.el-select-group__title) {
        display: block;
      }
    }
  }

  .el-select-group {
    min-width: 240px;
    max-height: 360px;
    overflow-y: auto;
    padding: 6px 0;
    border: 1px solid var(--el-border-color-light);
    border-radius: 8px;
    background: var(--el-bg-color-overlay);
    box-shadow: var(--el-box-shadow-light);

    .el-select-dropdown__item {
      white-space: nowrap;
    }
  }

  // 下拉朝上展开时，子菜单与所在行底部对齐，避免伸出屏幕底部。
  &[data-popper-placement^="top"] .el-select-group__wrap > li:not(.el-select-group__title) {
    top: auto;
    bottom: -6px;
  }
}
</style>

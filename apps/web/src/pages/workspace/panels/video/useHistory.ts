import { computed, shallowRef } from "vue";

const limit = 200;

/**
 * 带撤销 / 重做的文档。`set` 记录一步；拖动包含多次更新但只算一步：`begin` 记下起点，`live` 更新但不记录，`end` 在有变化时记录起点。
 * `normalize(before, after)` 在每次修改后整理新内容（如同步联动片段）；拖动中 `before` 为拖动起点。
 * `guard(before, after)` 返回 false 时拒绝这次修改（共享项目里别人正在编辑，本地只读）。
 */
export function useHistory<Content extends object>(initial: Content, normalize?: (before: Content, after: Content) => Content, guard?: (before: Content, after: Content) => boolean) {
  const content = shallowRef(initial);
  const past = shallowRef<Content[]>([]);
  const future = shallowRef<Content[]>([]);
  /** 每次拖动（begin…end）结束加一，暂缓的远端改动据此在松手后应用。 */
  const settled = shallowRef(0);
  let started: Content | null = null;
  const resolve = (next: Content | ((value: Content) => Content)) => (typeof next === "function" ? next(content.value) : next);

  function record(previous: Content) {
    past.value = [...past.value.slice(-limit + 1), previous];
    future.value = [];
  }

  function set(next: Content | ((value: Content) => Content)) {
    let value = resolve(next);
    if (normalize && value !== content.value) value = normalize(content.value, value);
    if (value === content.value || (guard && !guard(content.value, value))) return;
    record(content.value);
    content.value = value;
  }

  function begin() {
    started ??= content.value;
  }

  function live(next: Content | ((value: Content) => Content)) {
    let value = resolve(next);
    if (normalize && value !== content.value) value = normalize(started ?? content.value, value);
    if (value === content.value || (guard && !guard(content.value, value))) return;
    content.value = value;
  }

  function end() {
    if (started && started !== content.value) record(started);
    started = null;
    settled.value++;
  }

  /** 正在拖动或裁剪，并且已经改动了内容。 */
  const editing = () => started !== null && started !== content.value;

  function undo() {
    const previous = past.value.at(-1);
    if (!previous || (guard && !guard(content.value, previous))) return;
    past.value = past.value.slice(0, -1);
    future.value = [...future.value, content.value];
    content.value = previous;
  }

  function redo() {
    const next = future.value.at(-1);
    if (!next || (guard && !guard(content.value, next))) return;
    future.value = future.value.slice(0, -1);
    past.value = [...past.value, content.value];
    content.value = next;
  }

  /** 替换内容但不记一步（共享项目里别人改动的同步结果）。 */
  function replace(next: Content) {
    content.value = next;
  }

  /** 把别人的改动并进当前内容和整段历史（含拖动起点），撤销、重做只退回自己的改动。 */
  function rebase(apply: (value: Content) => Content) {
    content.value = apply(content.value);
    past.value = past.value.map(apply);
    future.value = future.value.map(apply);
    if (started) started = apply(started);
  }

  /** 打开了另一个文档：载入内容并清空历史。 */
  function reset(next: Content) {
    past.value = [];
    future.value = [];
    started = null;
    content.value = next;
  }

  return { content, settled, set, begin, live, end, editing, undo, redo, reset, replace, rebase, canUndo: computed(() => past.value.length > 0), canRedo: computed(() => future.value.length > 0) };
}

export type History<Content extends object> = ReturnType<typeof useHistory<Content>>;

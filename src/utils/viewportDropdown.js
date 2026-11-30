// 统一的浮层视口定位逻辑：自动选择上/下展开方向、限制高度并收进视口左右边界。
// 只依赖传入的 rect 与显式 viewport 参数，便于在 Node 单测中验证。

export function computeDropdownPlacement(rect, options = {}) {
  const viewportWidth = options.viewportWidth ?? globalThis.window?.innerWidth ?? 0;
  const viewportHeight = options.viewportHeight ?? globalThis.window?.innerHeight ?? 0;
  const width = options.width ?? 300;
  const height = options.height ?? 320;
  const gap = options.gap ?? 8;
  const edge = options.edge ?? 8;
  const zIndex = options.zIndex ?? 9999;

  const above = Math.max(0, (rect.top ?? 0) - gap - edge);
  const below = Math.max(0, viewportHeight - (rect.bottom ?? 0) - gap - edge);
  const preferred = options.preferred || 'auto';

  let openUp;
  if (preferred === 'up') {
    openUp = above >= Math.min(height, below) || above >= below;
  } else if (preferred === 'down') {
    openUp = below < height && above > below;
  } else {
    openUp = below < height && above > below;
  }

  const available = openUp ? above : below;
  const maxHeight = Math.max(0, Math.min(height, available));
  const left = viewportWidth
    ? Math.max(edge, Math.min(rect.left ?? 0, viewportWidth - width - edge))
    : (rect.left ?? 0);

  const style = {
    position: 'fixed',
    left: `${left}px`,
    zIndex,
    '--dropdown-max-height': `${maxHeight}px`
  };
  if (openUp) {
    style.bottom = `${viewportHeight - (rect.top ?? 0) + gap}px`;
  } else {
    style.top = `${(rect.bottom ?? 0) + gap}px`;
  }

  return { style, placement: openUp ? 'up' : 'down', maxHeight, available };
}

export function computeDropdownStyle(rect, options = {}) {
  return computeDropdownPlacement(rect, options).style;
}

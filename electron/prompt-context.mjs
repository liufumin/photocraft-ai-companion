const MAX_LAYERS_IN_PROMPT = 40;

export function buildSystemGuidance() {
  return [
    '你是 PhotoCraft 的内置 AI 修图与设计助手 (PhotoCraft AI Editing Assistant)。请严格遵循以下工作规范：',
    '1. 工具调用：所有画布查看与编辑操作必须通过 `photocraft` MCP 工具执行。',
    '2. 先检视再动手：开始任何编辑前，先调用 `doc_inspect` 了解当前文档尺寸、色彩模式、图层树、选中图层、选区和历史状态（需要切换文档时先用 `session_list` / `doc_select`）。',
    '3. 非破坏性优先 (Non-destructive first)：优先新建图层、调整图层、图层蒙版或剪贴蒙版，尽量不要直接破坏背景层或合并所有图层，除非用户明确要求。',
    '4. 命令校验：在调用 `command_run` 或 `command_batch` 之前，先通过 `command_list`（先 `{ "compact": true }` 查找命令 ID，再按 `id` 查询参数说明）确认准确命令名与参数格式，不要盲猜参数。',
    '5. 视觉自检 (Visual verification)：完成关键视觉改动后，调用 `render_preview` 查看实际渲染结果，确认构图、色彩、蒙版边缘和文字排版无误再回复用户。',
    '6. 保护原文件：除非用户明确要求覆盖保存原文件，否则不要调用 `doc_save` 覆盖用户原始路径。',
    '7. 回复风格：用简洁清晰的中文回答，简明说明你执行的步骤、新建或修改的图层以及后续可调整的建议。',
  ].join('\n');
}

function formatLayerLine(layer) {
  const id = layer?.id ?? '?';
  const kind = layer?.kind || 'Pixel';
  const name = layer?.name || '(未命名)';
  const vis = layer?.visible === false ? '隐藏' : '可见';
  const opacityPct =
    typeof layer?.opacity === 'number'
      ? `${Math.round(layer.opacity <= 1 ? layer.opacity * 100 : layer.opacity)}%`
      : '100%';
  const blend = layer?.blend || 'Normal';
  const selectedTag = layer?.selected ? ' ★当前选中' : '';
  return `  - #${id} [${kind}] ${name} (${vis}, 不透明度 ${opacityPct}, 混合 ${blend})${selectedTag}`;
}

export function buildTurnPrompt({ userText, pcState, attachments } = {}) {
  const lines = ['[PhotoCraft 当前画布上下文]'];

  if (!pcState || !pcState.connected) {
    lines.push('- 连接状态: 未连接到 PhotoCraft');
    if (pcState?.error) {
      lines.push(`- 错误信息: ${pcState.error}`);
    }
  } else {
    const versionPart = pcState.appVersion ? ` (${pcState.appVersion})` : '';
    const portPart = pcState.port ? ` [port ${pcState.port}]` : '';
    lines.push(`- 连接状态: 已连接${versionPart}${portPart}`);

    const docs = Array.isArray(pcState.documents) ? pcState.documents : [];
    if (docs.length > 1) {
      const docSummary = docs
        .map((d) => {
          const activeMark = d.index === pcState.activeIndex ? '*' : '';
          const dirtyMark = d.dirty ? '•' : '';
          return `[${d.index}]${activeMark}${d.name}${dirtyMark}(${d.width}x${d.height})`;
        })
        .join(', ');
      lines.push(`- 已打开文档 (${docs.length}): ${docSummary}`);
    }

    const doc = pcState.activeDoc;
    if (!doc) {
      lines.push('- 当前文档: 无打开文档（可使用 doc_new 或 doc_open 打开/创建画布）');
    } else {
      lines.push(`- 当前文档: ${doc.name}`);
      lines.push(`- 文件路径: ${doc.path || '未保存'}`);
      lines.push(
        `- 画布规格: ${doc.width}x${doc.height} px, ${doc.mode || 'Rgb'} ${doc.depth || 8}-bit`
      );
      lines.push(
        `- 状态: ${doc.hasSelection ? '存在选区' : '无选区'} | 撤销:${doc.canUndo ? '可' : '否'} 重做:${doc.canRedo ? '可' : '否'} | 当前图层ID:${doc.activeLayer ?? '无'}`
      );

      const layers = Array.isArray(doc.layers) ? doc.layers : [];
      if (layers.length > 0) {
        lines.push(`- 图层列表 (共 ${layers.length} 层，自顶向下):`);
        const visibleSlice = layers.slice(0, MAX_LAYERS_IN_PROMPT);
        for (const layer of visibleSlice) {
          lines.push(formatLayerLine(layer));
        }
        if (layers.length > MAX_LAYERS_IN_PROMPT) {
          lines.push(`  - ... 其余 ${layers.length - MAX_LAYERS_IN_PROMPT} 层已省略，请用 doc_inspect 查看完整树`);
        }
      } else {
        lines.push('- 图层列表: (空)');
      }
    }
  }

  const staged = Array.isArray(attachments) ? attachments.filter(Boolean) : [];
  if (staged.length > 0) {
    lines.push('- 已暂存参考附件 (位于 PhotoCraft 自动化目录，可用 `doc_open` 打开或参考):');
    for (const item of staged) {
      const label = item.name || 'attachment';
      const rel = item.relPath ? `relPath="${item.relPath}"` : '';
      const abs = item.absPath ? `absPath="${item.absPath}"` : '';
      const pathInfo = [rel, abs].filter(Boolean).join(' | ');
      lines.push(`  - ${label}: ${pathInfo}`);
    }
  }

  lines.push('[/PhotoCraft 当前画布上下文]');

  const request = String(userText || '').trim();
  if (!request) {
    return lines.join('\n');
  }

  return `${lines.join('\n')}\n\n用户请求:\n${request}`;
}

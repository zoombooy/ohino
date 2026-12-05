import { defineComponent, h } from 'vue';
import { Search, ChevronRight, Plus, FolderOpen, BookOpen, Folder } from 'lucide-vue-next';

/**
 * 知识库图标统一为 lucide 线性描边体系。
 * 保留既有导出名与 size 默认值，让 KbSidebar / FileCard / 列表视图零改动。
 */
const lineIcon = (Comp, defaultSize, defaultStroke = 2) => defineComponent({
  name: `LineIcon${String(Comp.name || 'Icon')}`,
  props: { size: { type: Number, default: defaultSize } },
  render() {
    return h(Comp, { size: this.size, strokeWidth: defaultStroke, 'aria-hidden': 'true' });
  }
});

export const SearchIcon = lineIcon(Search, 18);
export const ChevronIcon = lineIcon(ChevronRight, 12);
export const PlusIcon = lineIcon(Plus, 14);
export const FolderOpenIcon = lineIcon(FolderOpen, 14);
export const BookIcon = lineIcon(BookOpen, 16);

/**
 * 文件类型图标：统一中性徽章，靠缩写文字区分类别。
 * 颜色全部走设计令牌（--badge-bg / --badge-fg / --border-strong），亮暗自适应；
 * 不再为每种格式写一套彩色 hex —— 颜色只表达状态，不表达分类。
 */
const fileBadge = label => defineComponent({
  name: `FileBadge${label}`,
  props: { size: { type: Number, default: 36 } },
  render() {
    const fontSize = label.length > 3 ? 5.5 : 7;
    return h('svg', {
      width: this.size, height: this.size,
      viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true'
    }, [
      h('rect', {
        x: '2', y: '3', width: '20', height: '18', rx: '3',
        fill: 'var(--badge-bg)', stroke: 'var(--border-strong)', 'stroke-width': '1.2'
      }),
      h('text', {
        x: '12', y: '16', 'text-anchor': 'middle',
        fill: 'var(--badge-fg)', 'font-size': String(fontSize),
        'font-weight': '600', 'font-family': 'inherit'
      }, label)
    ]);
  }
});

/** 文件夹是轮廓而非缩写，用中性线性文件夹 */
export const FolderIcon = lineIcon(Folder, 36, 1.5);

export const MarkdownIcon = fileBadge('MD');
export const PdfIcon = fileBadge('PDF');
export const TxtIcon = fileBadge('TXT');
export const ExcelIcon = fileBadge('XLS');
export const WordIcon = fileBadge('DOC');
export const NoteIcon = fileBadge('NOTE');
export const PptIcon = fileBadge('PPT');
export const EpubIcon = fileBadge('EPUB');
export const HtmlIcon = fileBadge('HTML');
export const XmlIcon = fileBadge('XML');
export const JsonIcon = fileBadge('JSON');
export const UnknownFileIcon = fileBadge('FILE');

export const FILE_ICON_MAP = {
  folder: FolderIcon,
  markdown: MarkdownIcon,
  pdf: PdfIcon,
  txt: TxtIcon,
  excel: ExcelIcon,
  word: WordIcon,
  note: NoteIcon,
  ppt: PptIcon,
  epub: EpubIcon,
  html: HtmlIcon,
  xml: XmlIcon,
  json: JsonIcon,
  unknown: UnknownFileIcon
};

import path from 'path'

/**
 * Office 文件类型路由（happyoffice-integration-plan.md）。
 * docs  = DOCX，sheets = XLSX/XLSM/CSV，slides = PPTX，pdf = PDF
 */
export const OFFICE_EDITOR_TYPES = ['docs', 'sheets', 'slides', 'pdf']

/**
 * 各平台随包携带的 xlsx 原生引擎文件名。
 * macOS 与 Linux 都不能用扩展名区分，因此 Linux 单独用 -linux 后缀，
 * 避免打包后在 Linux 上误执行 macOS 的 Mach-O 文件。
 */
export function officeSidecarFileName(platform = process.platform) {
  if (platform === 'win32') return 'xlsx-sidecar.exe'
  if (platform === 'linux') return 'xlsx-sidecar-linux'
  return 'xlsx-sidecar'
}

const EXT_TO_TYPE = {
  '.docx': 'docs',
  '.xlsx': 'sheets',
  '.xlsm': 'sheets',
  '.csv': 'sheets',
  '.pptx': 'slides',
  '.pdf': 'pdf',
}

/** 返回文件对应的编辑器类型，不支持的类型返回 null */
export function resolveEditorType(filePath) {
  if (!filePath) return null
  return EXT_TO_TYPE[path.extname(filePath).toLowerCase()] || null
}

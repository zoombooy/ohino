/**
 * 工作台系统适配器入口
 * ===================
 * 在此注册所有内置适配器。新增第三方系统时：
 *   1. 新建适配器文件，实现 registry.js 注释里的统一接口
 *   2. 在本文件 import 并 registerAdapter 即可
 * 工作台主流程（workbench.js）只依赖本模块解析，不感知具体系统。
 */
import { registerAdapter, getAdapter, listAdapters, resolveAdapter } from './registry.js'
import { weaverEcologyAdapter } from './weaver-ecology.js'

registerAdapter(weaverEcologyAdapter)

export { getAdapter, listAdapters, resolveAdapter }

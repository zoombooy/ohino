/**
 * 编译 JDBC 桥
 * ============
 * 把 src-electron/dataquery/jdbc/OhinoJdbcBridge.java 编译到同目录的 classes/ 下，
 * 并写入 BUILD_INFO（源文件 sha256 + 编译器版本）。
 *
 * 为什么要预编译：运行时只要求用户装了 Java（JRE 即可）。如果改成运行时用
 * `java Xxx.java` 的源码启动方式，就要求用户装的是带编译器的完整 JDK，门槛更高。
 * 以 --release 8 编译，任何 8 及以上的 JVM 都能直接运行。
 *
 * 用法：npm run jdbc:bridge:build
 * 改了 OhinoJdbcBridge.java 之后必须重新执行，否则运行的是旧的桥；
 * scripts/tests/dataquery-jdbc.test.mjs 会比对源文件哈希，防止两者不一致。
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(projectRoot, 'src-electron', 'dataquery', 'jdbc', 'OhinoJdbcBridge.java')
const classesDir = path.join(projectRoot, 'src-electron', 'dataquery', 'jdbc', 'classes')

function resolveJavac() {
  const home = process.env.JAVA_HOME
  if (home && fs.existsSync(path.join(home, 'bin', 'javac.exe'))) return path.join(home, 'bin', 'javac.exe')
  if (home && fs.existsSync(path.join(home, 'bin', 'javac'))) return path.join(home, 'bin', 'javac')
  return 'javac'
}

const javac = resolveJavac()
let version
try {
  version = execFileSync(javac, ['-version'], { encoding: 'utf-8' }).trim()
} catch (error) {
  console.error('未找到 javac。请安装 JDK（并确保 JAVA_HOME 指向它）后重试。')
  console.error(error.message)
  process.exit(1)
}

// 先编译到系统临时目录，再覆盖写回 classes：避免在某些受保护工作区里删除目录被安全策略拦截。
// 覆盖式更新不会留下半编译状态；构建中途失败时旧 class 仍可继续工作。
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohino-jdbc-build-'))
try {
  execFileSync(javac, ['--release', '8', '-encoding', 'UTF-8', '-Xlint:-options', '-d', buildDir, source], {
    stdio: 'inherit',
    cwd: projectRoot
  })
  fs.mkdirSync(classesDir, { recursive: true })
  const copyTree = (from, to) => {
    fs.mkdirSync(to, { recursive: true })
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const src = path.join(from, entry.name)
      const dest = path.join(to, entry.name)
      if (entry.isDirectory()) copyTree(src, dest)
      else fs.copyFileSync(src, dest)
    }
  }
  copyTree(buildDir, classesDir)
} finally {
  try { fs.rmSync(buildDir, { recursive: true, force: true }) } catch (_e) { /* 临时目录清理失败不影响构建结果 */ }
}

// core.autocrlf=true 时检出文件会变成 CRLF，统一按 LF 计算，保证跨平台哈希一致
const sourceHash = crypto.createHash('sha256').update(fs.readFileSync(source, 'utf8').replace(/\r\n/g, '\n')).digest('hex')
fs.writeFileSync(path.join(classesDir, 'BUILD_INFO'), `${JSON.stringify({
  sourceSha256: sourceHash,
  javac: version,
  target: '8',
  builtAt: new Date().toISOString()
}, null, 2)}\n`, 'utf-8')

const classFiles = fs.readdirSync(path.join(classesDir, 'ohino', 'jdbc')).filter(name => name.endsWith('.class'))
console.log(`JDBC 桥编译完成：${classFiles.length} 个 class 文件（${version}，目标 Java 8）`)

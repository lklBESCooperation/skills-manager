import type { SkillAuditFinding } from './skill-audit-contract'

export type HostPlatform = 'darwin' | 'linux' | 'win32' | (string & {})

export type AuditTerminalKind = 'posix' | 'wsl' | 'powershell' | 'cmd' | 'gitbash'

export type BuildAuditCommandOptions = {
  terminal?: AuditTerminalKind
  hostPlatform?: HostPlatform
  includeComments?: boolean
  lineEnding?: '\n' | '\r\n'
}

export type AuditBatchCommandResult = {
  terminal: AuditTerminalKind
  script: string
  commandCount: number
  actionableCount: number
  lines: string[]
}

const WIN_DRIVE_PATH_RE = /^([A-Za-z]):(?:[\\/](.*))?$/
const WSL_UNC_PATH_RE = /^\\\\(?:wsl\$|wsl\.localhost)\\[^\\]+(?:\\(.*))?$/i

/** Returns true when `hostPlatform` identifies a Windows host (`'win32'`). */
export function isWindowsHostPlatform(hostPlatform?: string | null): boolean {
  return hostPlatform === 'win32'
}

/** Picks the default shell terminal kind for a given host platform. */
export function resolveDefaultAuditTerminal(hostPlatform?: string | null): AuditTerminalKind {
  return isWindowsHostPlatform(hostPlatform) ? 'powershell' : 'posix'
}

/** Converts a finding path to the representation expected by `terminal`. */
export function convertAuditPathForTerminal(
  rawPath: string,
  terminal: AuditTerminalKind
): string {
  if (!rawPath) {
    return rawPath
  }

  if (terminal === 'wsl' || terminal === 'gitbash') {
    const driveMatch = WIN_DRIVE_PATH_RE.exec(rawPath)
    if (driveMatch) {
      const drive = driveMatch[1].toLowerCase()
      const rest = (driveMatch[2] ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
      const prefix = terminal === 'wsl' ? `/mnt/${drive}` : `/${drive}`
      return rest ? `${prefix}/${rest}` : prefix
    }

    if (terminal === 'wsl') {
      const wslMatch = WSL_UNC_PATH_RE.exec(rawPath)
      if (wslMatch) {
        const rest = (wslMatch[1] ?? '').replace(/\\/g, '/').replace(/^\/+/, '')
        return rest ? `/${rest}` : '/'
      }
    }

    if (!rawPath.startsWith('/')) {
      return rawPath.replace(/\\/g, '/')
    }
    return rawPath
  }

  if (terminal === 'powershell' || terminal === 'cmd') {
    if (WIN_DRIVE_PATH_RE.test(rawPath) || rawPath.startsWith('\\\\')) {
      return rawPath.replace(/\//g, '\\')
    }
    if (terminal === 'cmd' && !rawPath.includes('://')) {
      return rawPath.replace(/\//g, '\\')
    }
    return rawPath
  }

  return rawPath
}

/** Quotes a single path or argument safely for `terminal`. */
export function quoteAuditShellArg(value: string, terminal: AuditTerminalKind): string {
  const safeLine = value.replace(/[\r\n]/g, ' ')
  if (terminal === 'powershell') {
    return `'${safeLine.replace(/'/g, "''")}'`
  }
  if (terminal === 'cmd') {
    return `"${safeLine.replace(/"/g, '\\"')}"`
  }
  return `'${safeLine.replace(/'/g, `'\\''`)}'`
}

function getParentDirectory(rawPath: string): string {
  const trimmed = rawPath.replace(/[\\/]+$/, '')
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (lastSlash < 0) {
    return '.'
  }
  if (lastSlash === 0) {
    return trimmed[0] === '\\' ? '\\' : '/'
  }
  if (lastSlash === 2 && /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return trimmed.slice(0, 3)
  }
  return trimmed.slice(0, lastSlash)
}

function resolveFindingPaths(finding: SkillAuditFinding): string[] {
  if (finding.paths && finding.paths.length > 0) {
    return finding.paths.filter((item) => item.trim().length > 0)
  }
  return finding.path && finding.path.trim().length > 0 ? [finding.path] : []
}

function formatArg(rawPath: string, terminal: AuditTerminalKind): string {
  return quoteAuditShellArg(convertAuditPathForTerminal(rawPath, terminal), terminal)
}

function buildRemoveCommand(
  targetPath: string,
  recursive: boolean,
  terminal: AuditTerminalKind
): string {
  const arg = formatArg(targetPath, terminal)
  if (terminal === 'powershell') {
    return recursive
      ? `Remove-Item -LiteralPath ${arg} -Recurse -Force -ErrorAction SilentlyContinue`
      : `Remove-Item -LiteralPath ${arg} -Force -ErrorAction SilentlyContinue`
  }
  if (terminal === 'cmd') {
    return recursive ? `rmdir /s /q ${arg}` : `del /f /q ${arg} 2>nul || rmdir /q ${arg}`
  }
  return recursive ? `rm -rf ${arg}` : `rm -f ${arg}`
}

function buildMigrateCommand(
  sourcePath: string,
  destinationPath: string,
  terminal: AuditTerminalKind
): string {
  const destParent = getParentDirectory(destinationPath)
  const parentArg = formatArg(destParent, terminal)
  const srcArg = formatArg(sourcePath, terminal)
  const destArg = formatArg(destinationPath, terminal)

  if (terminal === 'powershell') {
    return `New-Item -ItemType Directory -Force -Path ${parentArg} | Out-Null; Move-Item -LiteralPath ${srcArg} -Destination ${destArg}`
  }
  if (terminal === 'cmd') {
    return `(if not exist ${parentArg} mkdir ${parentArg}) && move ${srcArg} ${destArg}`
  }
  return `mkdir -p ${parentArg} && mv ${srcArg} ${destArg}`
}

function buildInspectCommand(paths: readonly string[], terminal: AuditTerminalKind): string {
  const args = paths.map((item) => formatArg(item, terminal))
  if (terminal === 'powershell') {
    return `Get-Item -LiteralPath ${args.join(', ')}`
  }
  if (terminal === 'cmd') {
    return `dir ${args.join(' ')}`
  }
  return `ls -ld ${args.join(' ')}`
}

function buildDiffCommand(
  leftPath: string,
  rightPath: string,
  terminal: AuditTerminalKind
): string {
  const leftArg = formatArg(leftPath, terminal)
  const rightArg = formatArg(rightPath, terminal)
  if (terminal === 'powershell') {
    return `Compare-Object (Get-ChildItem -Recurse -File -LiteralPath ${leftArg}) (Get-ChildItem -Recurse -File -LiteralPath ${rightArg}) -Property Name, Length`
  }
  if (terminal === 'cmd') {
    return `robocopy ${leftArg} ${rightArg} /L /E /NJH /NJS`
  }
  return `diff -ru ${leftArg} ${rightArg}`
}

function resolveOptions(
  options?: AuditTerminalKind | BuildAuditCommandOptions
): Required<Pick<BuildAuditCommandOptions, 'terminal' | 'includeComments' | 'lineEnding'>> {
  if (typeof options === 'string') {
    return {
      terminal: options,
      includeComments: true,
      lineEnding: '\n'
    }
  }
  const terminal = options?.terminal ?? resolveDefaultAuditTerminal(options?.hostPlatform)
  return {
    terminal,
    includeComments: options?.includeComments ?? true,
    lineEnding: options?.lineEnding ?? '\n'
  }
}

function formatCommentLine(finding: SkillAuditFinding, terminal: AuditTerminalKind): string {
  const rawSummary = (finding.actionHint || finding.message || '').replace(/[\r\n]+/g, ' ').trim()
  const prefix = terminal === 'cmd' ? 'REM' : '#'
  return rawSummary
    ? `${prefix} [${finding.kind}] ${finding.skillId}: ${rawSummary}`
    : `${prefix} [${finding.kind}] ${finding.skillId}`
}

/** Builds a single terminal-specific command for an audit finding, or `null` if informational only. */
export function buildAuditFindingCommand(
  finding: SkillAuditFinding,
  options?: AuditTerminalKind | BuildAuditCommandOptions
): string | null {
  const { terminal } = resolveOptions(options)
  const paths = resolveFindingPaths(finding)

  switch (finding.kind) {
    case 'orphan-symlink': {
      const target = paths[0] ?? finding.path
      return target ? buildRemoveCommand(target, false, terminal) : null
    }
    case 'readonly-plugin-exposure': {
      const target = paths[0] ?? finding.path
      return target ? buildRemoveCommand(target, finding.fixable !== true, terminal) : null
    }
    case 'retired-install-root': {
      const src = finding.path || paths[0]
      const dest = finding.targetPath ?? paths[1]
      if (!src || !dest) {
        return src ? buildInspectCommand([src], terminal) : null
      }
      return buildMigrateCommand(src, dest, terminal)
    }
    case 'duplicate-same-digest':
    case 'plugin-name-collision': {
      return paths.length > 0 ? buildInspectCommand(paths, terminal) : null
    }
    case 'digest-conflict':
    case 'copy-drifted':
    case 'copy-outdated': {
      if (paths.length >= 2) {
        return buildDiffCommand(paths[0], paths[1], terminal)
      }
      return paths.length === 1 ? buildInspectCommand(paths, terminal) : null
    }
    default:
      return null
  }
}

/** Builds a multi-line batch script with comment context and commands for all audit findings. */
export function buildAuditBatchCommandResult(
  findings: readonly SkillAuditFinding[],
  options?: AuditTerminalKind | BuildAuditCommandOptions
): AuditBatchCommandResult {
  const resolved = resolveOptions(options)
  const lines: string[] = []
  let commandCount = 0
  let actionableCount = 0

  for (const finding of findings) {
    const command = buildAuditFindingCommand(finding, resolved.terminal)
    if (resolved.includeComments) {
      lines.push(formatCommentLine(finding, resolved.terminal))
    }
    if (command) {
      lines.push(command)
      commandCount += 1
      if (
        finding.kind === 'orphan-symlink' ||
        finding.kind === 'readonly-plugin-exposure' ||
        finding.kind === 'retired-install-root'
      ) {
        actionableCount += 1
      }
    } else if (!resolved.includeComments) {
      lines.push(formatCommentLine(finding, resolved.terminal))
    }
  }

  return {
    terminal: resolved.terminal,
    script: lines.join(resolved.lineEnding),
    commandCount,
    actionableCount,
    lines
  }
}

/** Convenience wrapper returning the multi-line terminal script string for audit findings. */
export function buildAuditBatchScript(
  findings: readonly SkillAuditFinding[],
  options?: AuditTerminalKind | BuildAuditCommandOptions
): string {
  return buildAuditBatchCommandResult(findings, options).script
}

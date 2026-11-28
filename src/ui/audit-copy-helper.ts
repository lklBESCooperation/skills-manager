import {
  buildAuditBatchCommandResult,
  isWindowsHostPlatform,
  resolveDefaultAuditTerminal,
  type AuditBatchCommandResult,
  type AuditTerminalKind,
  type HostPlatform
} from '../contracts/audit-command-builder'
import type { SkillAuditFinding } from '../contracts/skill-audit-contract'

export type WindowsAuditTerminalOption = {
  kind: AuditTerminalKind
  label: string
  badge: string
  description: string
}

export const WINDOWS_AUDIT_TERMINAL_OPTIONS: readonly WindowsAuditTerminalOption[] = [
  {
    kind: 'powershell',
    label: 'PowerShell',
    badge: 'powershell',
    description: 'Windows 默认 · Remove-Item / C:\\...'
  },
  {
    kind: 'wsl',
    label: 'WSL',
    badge: 'wsl',
    description: 'Linux 子系统 · /mnt/c/...'
  },
  {
    kind: 'cmd',
    label: 'CMD',
    badge: 'cmd',
    description: '命令提示符 · del / rmdir'
  },
  {
    kind: 'gitbash',
    label: 'Git Bash',
    badge: 'gitbash',
    description: 'MINGW64 · /c/...'
  }
]

const TERMINAL_LABELS: Record<AuditTerminalKind, string> = {
  posix: '终端',
  powershell: 'PowerShell',
  wsl: 'WSL',
  cmd: 'CMD',
  gitbash: 'Git Bash'
}

/**
 * Resolve the host platform, preferring Worker-provided `hostPlatform` and falling back to `navigator.userAgent`.
 */
export function resolveAuditHostPlatform(input: {
  reportHostPlatform?: HostPlatform | null
  snapshotHostPlatform?: HostPlatform | null
  userAgent?: string | null
}): HostPlatform | undefined {
  const reportPlatform = input.reportHostPlatform?.trim()
  if (reportPlatform) {
    return reportPlatform
  }
  const snapshotPlatform = input.snapshotHostPlatform?.trim()
  if (snapshotPlatform) {
    return snapshotPlatform
  }

  const ua =
    input.userAgent !== undefined
      ? input.userAgent
      : typeof navigator !== 'undefined'
        ? navigator.userAgent
        : ''
  const normalized = (ua ?? '').toLowerCase()
  if (!normalized) {
    return undefined
  }
  if (/windows|win32|win64|wow64/.test(normalized)) {
    return 'win32'
  }
  if (/macintosh|mac os x|darwin/.test(normalized)) {
    return 'darwin'
  }
  if (/linux|x11/.test(normalized)) {
    return 'linux'
  }
  return undefined
}

/**
 * Determine whether clicking "Copy all fixes" requires Windows terminal type confirmation.
 */
export function shouldConfirmAuditTerminal(hostPlatform?: HostPlatform | null): boolean {
  return isWindowsHostPlatform(hostPlatform)
}

/**
 * Build the multi-line batch audit command payload for the target terminal.
 */
export function buildAuditCopyPayload(
  findings: readonly SkillAuditFinding[],
  terminal: AuditTerminalKind,
  hostPlatform?: HostPlatform
): AuditBatchCommandResult {
  return buildAuditBatchCommandResult(findings, {
    terminal,
    hostPlatform,
    includeComments: true,
    lineEnding: '\n'
  })
}

export function formatAuditCopyToast(
  result: AuditBatchCommandResult,
  findingsCount: number,
  options: { ok: boolean; includeTerminalLabel?: boolean }
): string {
  if (!options.ok) {
    return '复制失败，请检查剪贴板权限后重试'
  }
  const count = result.commandCount > 0 ? result.commandCount : findingsCount
  if (options.includeTerminalLabel) {
    const label = TERMINAL_LABELS[result.terminal] ?? result.terminal
    return `已复制解决全部问题的 ${label} 终端命令（${count} 条）`
  }
  return `已复制解决全部问题的终端命令（${count} 条）`
}

export type AuditCopyAllFlowOutput =
  | { action: 'noop' }
  | {
      action: 'needs-windows-confirm'
      hostPlatform: HostPlatform
      defaultTerminal: AuditTerminalKind
    }
  | {
      action: 'copied'
      result: AuditBatchCommandResult
      ok: boolean
      toastMessage: string
    }

/**
 * Execute or prompt for batch audit fix copying based on host platform and optional confirmed terminal.
 */
export async function handleAuditCopyAllAction(input: {
  findings: readonly SkillAuditFinding[]
  reportHostPlatform?: HostPlatform | null
  snapshotHostPlatform?: HostPlatform | null
  userAgent?: string | null
  confirmedTerminal?: AuditTerminalKind
  copyText: (text: string) => Promise<boolean>
}): Promise<AuditCopyAllFlowOutput> {
  if (input.findings.length === 0) {
    return { action: 'noop' }
  }

  const hostPlatform = resolveAuditHostPlatform({
    reportHostPlatform: input.reportHostPlatform,
    snapshotHostPlatform: input.snapshotHostPlatform,
    userAgent: input.userAgent
  })

  if (!input.confirmedTerminal && shouldConfirmAuditTerminal(hostPlatform)) {
    return {
      action: 'needs-windows-confirm',
      hostPlatform: hostPlatform ?? 'win32',
      defaultTerminal: resolveDefaultAuditTerminal(hostPlatform)
    }
  }

  const terminal: AuditTerminalKind = input.confirmedTerminal ?? 'posix'
  const result = buildAuditCopyPayload(input.findings, terminal, hostPlatform)
  const ok = await input.copyText(result.script)
  const toastMessage = formatAuditCopyToast(result, input.findings.length, {
    ok,
    includeTerminalLabel: Boolean(input.confirmedTerminal)
  })

  return {
    action: 'copied',
    result,
    ok,
    toastMessage
  }
}

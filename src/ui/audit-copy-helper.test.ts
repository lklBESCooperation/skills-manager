import { describe, expect, it, vi } from 'vitest'
import type { SkillAuditFinding } from '../contracts/skill-audit-contract'
import {
  buildAuditCopyPayload,
  handleAuditCopyAllAction,
  resolveAuditHostPlatform,
  shouldConfirmAuditTerminal,
  WINDOWS_AUDIT_TERMINAL_OPTIONS
} from './audit-copy-helper'

const POSIX_FINDINGS: SkillAuditFinding[] = [
  {
    kind: 'orphan-symlink',
    severity: 'warning',
    skillId: 'broken-skill',
    path: '/Users/alice/.claude/skills/broken-skill',
    message: 'Broken symlink',
    actionHint: '清理断链',
    fixable: true
  },
  {
    kind: 'retired-install-root',
    severity: 'info',
    skillId: 'legacy-skill',
    path: '/Users/alice/.gemini/skills/legacy-skill',
    targetPath: '/Users/alice/.agents/skills/legacy-skill',
    message: 'Retired install root',
    actionHint: '迁移至共享目录'
  }
]

const WIN_FINDINGS: SkillAuditFinding[] = [
  {
    kind: 'orphan-symlink',
    severity: 'warning',
    skillId: 'broken-skill',
    path: 'C:\\Users\\Alice\\.claude\\skills\\broken-skill',
    message: 'Broken symlink',
    actionHint: '清理断链',
    fixable: true
  },
  {
    kind: 'copy-drifted',
    severity: 'warning',
    skillId: 'drift-skill',
    path: 'C:\\Users\\Alice\\.cursor\\skills\\drift-skill',
    paths: [
      'C:\\Users\\Alice\\.pmstudio\\skills\\drift-skill',
      'C:\\Users\\Alice\\.cursor\\skills\\drift-skill'
    ],
    message: 'Copy drifted',
    actionHint: '对比副本差异'
  }
]

describe('audit-copy-helper', () => {
  it('resolves host platform from report, snapshot, and navigator.userAgent fallback', () => {
    expect(
      resolveAuditHostPlatform({
        reportHostPlatform: 'darwin',
        snapshotHostPlatform: 'win32',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
      })
    ).toBe('darwin')

    expect(
      resolveAuditHostPlatform({
        reportHostPlatform: undefined,
        snapshotHostPlatform: 'linux',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
      })
    ).toBe('linux')

    expect(
      resolveAuditHostPlatform({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
      })
    ).toBe('win32')

    expect(
      resolveAuditHostPlatform({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
      })
    ).toBe('darwin')

    expect(
      resolveAuditHostPlatform({
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64)'
      })
    ).toBe('linux')

    expect(resolveAuditHostPlatform({ userAgent: '' })).toBeUndefined()
  })

  it('requires secondary confirmation only on Windows and exposes all 4 Windows terminal options', () => {
    expect(shouldConfirmAuditTerminal('win32')).toBe(true)
    expect(shouldConfirmAuditTerminal('darwin')).toBe(false)
    expect(shouldConfirmAuditTerminal('linux')).toBe(false)
    expect(shouldConfirmAuditTerminal(undefined)).toBe(false)

    const optionKinds = WINDOWS_AUDIT_TERMINAL_OPTIONS.map((opt) => opt.kind)
    expect(optionKinds).toEqual(expect.arrayContaining(['wsl', 'powershell', 'cmd', 'gitbash']))
    expect(optionKinds).toHaveLength(4)
  })

  it('copies multi-line posix commands directly on macOS and Linux', async () => {
    const copyText = vi.fn(async () => true)
    const outcome = await handleAuditCopyAllAction({
      findings: POSIX_FINDINGS,
      reportHostPlatform: 'darwin',
      copyText
    })

    expect(copyText).toHaveBeenCalledTimes(1)
    expect(outcome.action).toBe('copied')
    if (outcome.action === 'copied') {
      expect(outcome.ok).toBe(true)
      expect(outcome.result.terminal).toBe('posix')
      expect(outcome.result.commandCount).toBe(2)
      expect(outcome.result.script).toContain('\n')
      expect(outcome.result.script).toContain("rm -f '/Users/alice/.claude/skills/broken-skill'")
      expect(outcome.result.script).toContain(
        "mkdir -p '/Users/alice/.agents/skills' && mv '/Users/alice/.gemini/skills/legacy-skill' '/Users/alice/.agents/skills/legacy-skill'"
      )
      expect(outcome.toastMessage).toBe('已复制解决全部问题的终端命令（2 条）')
    }
  })

  it('prompts Windows terminal confirmation first, then copies selected terminal script', async () => {
    const copyText = vi.fn(async () => true)

    const initial = await handleAuditCopyAllAction({
      findings: WIN_FINDINGS,
      snapshotHostPlatform: 'win32',
      copyText
    })
    expect(initial).toEqual({
      action: 'needs-windows-confirm',
      hostPlatform: 'win32',
      defaultTerminal: 'powershell'
    })
    expect(copyText).not.toHaveBeenCalled()

    const wslOutcome = await handleAuditCopyAllAction({
      findings: WIN_FINDINGS,
      reportHostPlatform: 'win32',
      confirmedTerminal: 'wsl',
      copyText
    })
    expect(wslOutcome.action).toBe('copied')
    if (wslOutcome.action === 'copied') {
      expect(wslOutcome.result.script).toContain("rm -f '/mnt/c/Users/Alice/.claude/skills/broken-skill'")
      expect(wslOutcome.result.script).toContain('\n')
      expect(wslOutcome.toastMessage).toBe('已复制解决全部问题的 WSL 终端命令（2 条）')
    }

    const psOutcome = await handleAuditCopyAllAction({
      findings: WIN_FINDINGS,
      reportHostPlatform: 'win32',
      confirmedTerminal: 'powershell',
      copyText
    })
    expect(psOutcome.action).toBe('copied')
    if (psOutcome.action === 'copied') {
      expect(psOutcome.result.script).toContain(
        "Remove-Item -LiteralPath 'C:\\Users\\Alice\\.claude\\skills\\broken-skill' -Force -ErrorAction SilentlyContinue"
      )
      expect(psOutcome.toastMessage).toBe('已复制解决全部问题的 PowerShell 终端命令（2 条）')
    }

    const cmdOutcome = await handleAuditCopyAllAction({
      findings: WIN_FINDINGS,
      reportHostPlatform: 'win32',
      confirmedTerminal: 'cmd',
      copyText
    })
    expect(cmdOutcome.action).toBe('copied')
    if (cmdOutcome.action === 'copied') {
      expect(cmdOutcome.result.script).toContain('REM [orphan-symlink] broken-skill:')
      expect(cmdOutcome.result.script).toContain(
        'del /f /q "C:\\Users\\Alice\\.claude\\skills\\broken-skill"'
      )
      expect(cmdOutcome.toastMessage).toBe('已复制解决全部问题的 CMD 终端命令（2 条）')
    }

    const gitbashOutcome = await handleAuditCopyAllAction({
      findings: WIN_FINDINGS,
      reportHostPlatform: 'win32',
      confirmedTerminal: 'gitbash',
      copyText
    })
    expect(gitbashOutcome.action).toBe('copied')
    if (gitbashOutcome.action === 'copied') {
      expect(gitbashOutcome.result.script).toContain("rm -f '/c/Users/Alice/.claude/skills/broken-skill'")
      expect(gitbashOutcome.toastMessage).toBe('已复制解决全部问题的 Git Bash 终端命令（2 条）')
    }
  })

  it('handles empty findings and clipboard write failures gracefully', async () => {
    const copyFail = vi.fn(async () => false)

    const empty = await handleAuditCopyAllAction({
      findings: [],
      reportHostPlatform: 'darwin',
      copyText: copyFail
    })
    expect(empty).toEqual({ action: 'noop' })

    const failed = await handleAuditCopyAllAction({
      findings: POSIX_FINDINGS,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
      copyText: copyFail
    })
    expect(failed.action).toBe('copied')
    if (failed.action === 'copied') {
      expect(failed.ok).toBe(false)
      expect(failed.toastMessage).toContain('复制失败')
    }

    const preview = buildAuditCopyPayload(WIN_FINDINGS, 'gitbash', 'win32')
    expect(preview.lines.length).toBe(4)
  })
})

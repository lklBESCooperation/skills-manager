import { describe, expect, it } from 'vitest'
import {
  buildAuditBatchCommandResult,
  buildAuditBatchScript,
  buildAuditFindingCommand,
  convertAuditPathForTerminal,
  isWindowsHostPlatform,
  quoteAuditShellArg,
  resolveDefaultAuditTerminal
} from './audit-command-builder'
import type { SkillAuditFinding } from './skill-audit-contract'

const WIN_FINDINGS: SkillAuditFinding[] = [
  {
    kind: 'orphan-symlink',
    severity: 'warning',
    skillId: 'broken-skill',
    path: "C:\\Users\\Alice O'Brien\\.claude\\skills\\broken-skill",
    message: 'Broken symlink',
    actionHint: '清理失效断链',
    fixable: true
  },
  {
    kind: 'readonly-plugin-exposure',
    severity: 'error',
    skillId: 'plug-link',
    path: 'C:\\Users\\Alice\\.codex\\skills\\plug-link',
    message: 'Symlink into readonly plugin',
    actionHint: '移除只读插件暴露链接',
    fixable: true
  },
  {
    kind: 'readonly-plugin-exposure',
    severity: 'error',
    skillId: 'plug-dir',
    path: 'C:\\Users\\Alice\\.pmstudio\\skills\\plug-dir',
    message: 'Vault dir resolves to readonly plugin',
    actionHint: '移除只读插件副本'
  },
  {
    kind: 'retired-install-root',
    severity: 'info',
    skillId: 'legacy-skill',
    path: 'C:\\Users\\Alice\\.gemini\\skills\\legacy-skill',
    targetPath: 'C:\\Users\\Alice\\.agents\\skills\\legacy-skill',
    paths: [
      'C:\\Users\\Alice\\.gemini\\skills\\legacy-skill',
      'C:\\Users\\Alice\\.agents\\skills\\legacy-skill'
    ],
    message: 'Skill resides in retired root',
    actionHint: '迁移至共享目录 .agents/skills'
  },
  {
    kind: 'duplicate-same-digest',
    severity: 'info',
    skillId: 'dup-skill',
    path: 'C:\\Users\\Alice\\.claude\\skills\\dup-skill',
    paths: [
      'C:\\Users\\Alice\\.claude\\skills\\dup-skill',
      'C:\\Users\\Alice\\.codex\\skills\\dup-skill'
    ],
    message: '2 identical copies',
    actionHint: '合并重复副本'
  },
  {
    kind: 'digest-conflict',
    severity: 'error',
    skillId: 'clash-skill',
    path: 'C:\\Users\\Alice\\.claude\\skills\\clash-skill',
    paths: [
      'C:\\Users\\Alice\\.claude\\skills\\clash-skill',
      'C:\\Users\\Alice\\.codex\\skills\\clash-skill'
    ],
    message: 'Conflicting variants',
    actionHint: '对比内容冲突'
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
    actionHint: '对比本地漂移'
  },
  {
    kind: 'copy-outdated',
    severity: 'info',
    skillId: 'stale-skill',
    path: 'C:\\Users\\Alice\\.cursor\\skills\\stale-skill',
    paths: [
      'C:\\Users\\Alice\\.pmstudio\\skills\\stale-skill',
      'C:\\Users\\Alice\\.cursor\\skills\\stale-skill'
    ],
    message: 'Copy outdated',
    actionHint: '对比落后副本'
  },
  {
    kind: 'plugin-name-collision',
    severity: 'warning',
    skillId: 'commit-helper',
    path: 'C:\\Users\\Alice\\.claude\\plugins\\cache\\git\\skills\\commit-helper',
    paths: [
      'C:\\Users\\Alice\\.pmstudio\\skills\\commit-helper',
      'C:\\Users\\Alice\\.claude\\plugins\\cache\\git\\skills\\commit-helper'
    ],
    message: 'Name collision',
    actionHint: '检查插件同名碰撞'
  }
]

describe('audit-command-builder', () => {
  it('resolves host platform and default terminal kind', () => {
    expect(isWindowsHostPlatform('win32')).toBe(true)
    expect(isWindowsHostPlatform('darwin')).toBe(false)
    expect(isWindowsHostPlatform('linux')).toBe(false)
    expect(isWindowsHostPlatform(undefined)).toBe(false)

    expect(resolveDefaultAuditTerminal('darwin')).toBe('posix')
    expect(resolveDefaultAuditTerminal('linux')).toBe('posix')
    expect(resolveDefaultAuditTerminal('win32')).toBe('powershell')
  })

  it('converts Windows, WSL UNC, and POSIX paths accurately per terminal', () => {
    expect(convertAuditPathForTerminal('C:\\foo\\bar', 'wsl')).toBe('/mnt/c/foo/bar')
    expect(convertAuditPathForTerminal('D:/Skills/My Skill', 'wsl')).toBe('/mnt/d/Skills/My Skill')
    expect(convertAuditPathForTerminal('C:\\', 'wsl')).toBe('/mnt/c')
    expect(convertAuditPathForTerminal('\\\\wsl$\\Ubuntu\\home\\alice\\.claude\\skills', 'wsl')).toBe(
      '/home/alice/.claude/skills'
    )
    expect(
      convertAuditPathForTerminal('\\\\wsl.localhost\\Debian\\home\\bob\\skills', 'wsl')
    ).toBe('/home/bob/skills')

    expect(convertAuditPathForTerminal('C:\\foo\\bar', 'gitbash')).toBe('/c/foo/bar')
    expect(convertAuditPathForTerminal('d:/foo/bar', 'gitbash')).toBe('/d/foo/bar')
    expect(convertAuditPathForTerminal('C:\\', 'gitbash')).toBe('/c')

    expect(convertAuditPathForTerminal('C:/foo/bar', 'powershell')).toBe('C:\\foo\\bar')
    expect(convertAuditPathForTerminal('C:/foo/bar', 'cmd')).toBe('C:\\foo\\bar')
    expect(convertAuditPathForTerminal('/Users/alice/.claude/skills/demo', 'posix')).toBe(
      '/Users/alice/.claude/skills/demo'
    )
  })

  it('escapes quotes, spaces, and shell metacharacters safely per terminal', () => {
    const tricky = "C:\\Users\\O'Brien\\$HOME `test`\nline"
    expect(quoteAuditShellArg(tricky, 'posix')).toBe("'C:\\Users\\O'\\''Brien\\$HOME `test` line'")
    expect(quoteAuditShellArg(tricky, 'wsl')).toBe("'C:\\Users\\O'\\''Brien\\$HOME `test` line'")
    expect(quoteAuditShellArg(tricky, 'gitbash')).toBe(
      "'C:\\Users\\O'\\''Brien\\$HOME `test` line'"
    )
    expect(quoteAuditShellArg(tricky, 'powershell')).toBe(
      "'C:\\Users\\O''Brien\\$HOME `test` line'"
    )
    expect(quoteAuditShellArg('C:\\Users\\"Odd"\\skill\nnext', 'cmd')).toBe(
      '"C:\\Users\\\\"Odd\\"\\skill next"'
    )
  })

  it('generates multi-line posix commands for darwin/linux findings', () => {
    const posixFindings: SkillAuditFinding[] = [
      {
        kind: 'orphan-symlink',
        severity: 'warning',
        skillId: 'broken',
        path: "/Users/alice/.claude/skills/it's broken",
        message: 'Broken symlink',
        actionHint: '清理失效断链',
        fixable: true
      },
      {
        kind: 'retired-install-root',
        severity: 'info',
        skillId: 'legacy',
        path: '/Users/alice/.gemini/skills/legacy',
        targetPath: '/Users/alice/.agents/skills/legacy',
        message: 'Retired root',
        actionHint: '迁移到 .agents/skills'
      }
    ]

    const script = buildAuditBatchScript(posixFindings, { hostPlatform: 'darwin' })
    const lines = script.split('\n')
    expect(lines).toEqual([
      '# [orphan-symlink] broken: 清理失效断链',
      "rm -f '/Users/alice/.claude/skills/it'\\''s broken'",
      '# [retired-install-root] legacy: 迁移到 .agents/skills',
      "mkdir -p '/Users/alice/.agents/skills' && mv '/Users/alice/.gemini/skills/legacy' '/Users/alice/.agents/skills/legacy'"
    ])

    const linuxResult = buildAuditBatchCommandResult(posixFindings, { hostPlatform: 'linux' })
    expect(linuxResult.terminal).toBe('posix')
    expect(linuxResult.commandCount).toBe(2)
    expect(linuxResult.actionableCount).toBe(2)
  })

  it('converts all 8 finding kinds into valid wsl, gitbash, powershell, and cmd scripts', () => {
    const wslScript = buildAuditBatchScript(WIN_FINDINGS, 'wsl')
    expect(wslScript).toContain(
      "rm -f '/mnt/c/Users/Alice O'\\''Brien/.claude/skills/broken-skill'"
    )
    expect(wslScript).toContain("rm -f '/mnt/c/Users/Alice/.codex/skills/plug-link'")
    expect(wslScript).toContain("rm -rf '/mnt/c/Users/Alice/.pmstudio/skills/plug-dir'")
    expect(wslScript).toContain(
      "mkdir -p '/mnt/c/Users/Alice/.agents/skills' && mv '/mnt/c/Users/Alice/.gemini/skills/legacy-skill' '/mnt/c/Users/Alice/.agents/skills/legacy-skill'"
    )
    expect(wslScript).toContain(
      "ls -ld '/mnt/c/Users/Alice/.claude/skills/dup-skill' '/mnt/c/Users/Alice/.codex/skills/dup-skill'"
    )
    expect(wslScript).toContain(
      "diff -ru '/mnt/c/Users/Alice/.claude/skills/clash-skill' '/mnt/c/Users/Alice/.codex/skills/clash-skill'"
    )
    expect(wslScript).toContain(
      "diff -ru '/mnt/c/Users/Alice/.pmstudio/skills/drift-skill' '/mnt/c/Users/Alice/.cursor/skills/drift-skill'"
    )
    expect(wslScript).toContain(
      "diff -ru '/mnt/c/Users/Alice/.pmstudio/skills/stale-skill' '/mnt/c/Users/Alice/.cursor/skills/stale-skill'"
    )
    expect(wslScript).toContain(
      "ls -ld '/mnt/c/Users/Alice/.pmstudio/skills/commit-helper' '/mnt/c/Users/Alice/.claude/plugins/cache/git/skills/commit-helper'"
    )
    expect(wslScript.split('\n').length).toBe(WIN_FINDINGS.length * 2)

    const gitbashScript = buildAuditBatchScript(WIN_FINDINGS, 'gitbash')
    expect(gitbashScript).toContain(
      "rm -f '/c/Users/Alice O'\\''Brien/.claude/skills/broken-skill'"
    )
    expect(gitbashScript).toContain(
      "mkdir -p '/c/Users/Alice/.agents/skills' && mv '/c/Users/Alice/.gemini/skills/legacy-skill' '/c/Users/Alice/.agents/skills/legacy-skill'"
    )
    expect(gitbashScript).not.toContain('/mnt/c/')

    const psScript = buildAuditBatchScript(WIN_FINDINGS, { hostPlatform: 'win32' })
    expect(psScript).toContain(
      "Remove-Item -LiteralPath 'C:\\Users\\Alice O''Brien\\.claude\\skills\\broken-skill' -Force -ErrorAction SilentlyContinue"
    )
    expect(psScript).toContain(
      "Remove-Item -LiteralPath 'C:\\Users\\Alice\\.pmstudio\\skills\\plug-dir' -Recurse -Force -ErrorAction SilentlyContinue"
    )
    expect(psScript).toContain(
      "New-Item -ItemType Directory -Force -Path 'C:\\Users\\Alice\\.agents\\skills' | Out-Null; Move-Item -LiteralPath 'C:\\Users\\Alice\\.gemini\\skills\\legacy-skill' -Destination 'C:\\Users\\Alice\\.agents\\skills\\legacy-skill'"
    )
    expect(psScript).toContain(
      "Get-Item -LiteralPath 'C:\\Users\\Alice\\.claude\\skills\\dup-skill', 'C:\\Users\\Alice\\.codex\\skills\\dup-skill'"
    )
    expect(psScript).toContain('Compare-Object (Get-ChildItem -Recurse -File -LiteralPath')

    const cmdScript = buildAuditBatchScript(WIN_FINDINGS, {
      terminal: 'cmd',
      lineEnding: '\r\n'
    })
    expect(cmdScript).toContain('REM [orphan-symlink] broken-skill:')
    expect(cmdScript).toContain(
      'del /f /q "C:\\Users\\Alice O\'Brien\\.claude\\skills\\broken-skill" 2>nul || rmdir /q "C:\\Users\\Alice O\'Brien\\.claude\\skills\\broken-skill"'
    )
    expect(cmdScript).toContain('rmdir /s /q "C:\\Users\\Alice\\.pmstudio\\skills\\plug-dir"')
    expect(cmdScript).toContain(
      '(if not exist "C:\\Users\\Alice\\.agents\\skills" mkdir "C:\\Users\\Alice\\.agents\\skills") && move "C:\\Users\\Alice\\.gemini\\skills\\legacy-skill" "C:\\Users\\Alice\\.agents\\skills\\legacy-skill"'
    )
    expect(cmdScript).toContain(
      'dir "C:\\Users\\Alice\\.claude\\skills\\dup-skill" "C:\\Users\\Alice\\.codex\\skills\\dup-skill"'
    )
    expect(cmdScript).toContain('robocopy "C:\\Users\\Alice\\.claude\\skills\\clash-skill"')
    expect(cmdScript.includes('\r\n')).toBe(true)
  })

  it('handles empty findings, comment sanitization, and single-finding edge cases', () => {
    expect(buildAuditBatchScript([], 'posix')).toBe('')
    expect(buildAuditBatchCommandResult([], 'wsl')).toEqual({
      terminal: 'wsl',
      script: '',
      commandCount: 0,
      actionableCount: 0,
      lines: []
    })

    const multilineHintFinding: SkillAuditFinding = {
      kind: 'orphan-symlink',
      severity: 'warning',
      skillId: 's1',
      path: '/tmp/s1',
      message: 'msg',
      actionHint: 'line1\nrm -rf /',
      fixable: true
    }
    const sanitized = buildAuditBatchScript([multilineHintFinding], 'cmd')
    expect(sanitized.split('\n')).toEqual([
      'REM [orphan-symlink] s1: line1 rm -rf /',
      'del /f /q "\\tmp\\s1" 2>nul || rmdir /q "\\tmp\\s1"'
    ])

    expect(
      buildAuditFindingCommand(
        {
          kind: 'digest-conflict',
          severity: 'error',
          skillId: 'only-one',
          path: '/tmp/only-one',
          message: 'single'
        },
        'posix'
      )
    ).toBe("ls -ld '/tmp/only-one'")
  })
})

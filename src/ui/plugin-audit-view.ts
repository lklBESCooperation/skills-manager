import type { PluginSkillRecord } from '../contracts/plugin-skill-contract'
import type {
  AuditTerminalKind,
  HostPlatform,
  SkillAuditFinding,
  SkillAuditReport
} from '../contracts/skill-audit-contract'
import type { SkillPackScope } from '../contracts/skill-pack-contract'
import type { AgentRegistrySummaryItem, WorkspaceContextSummary } from '../contracts/skill-ui-bridge-contract'
import {
  buildAuditCopyPayload,
  handleAuditCopyAllAction,
  resolveAuditHostPlatform,
  WINDOWS_AUDIT_TERMINAL_OPTIONS
} from './audit-copy-helper'
import { bridgeClient, formatBridgeError } from './bridge-client'
import { copyTextSafe, el, replaceContent } from './dom-helpers'
import { filterPluginSkills, formatPluginActivationLabel } from './filter-model'
import { getAuditFindingAction } from './workbench-view-model'

export function createPluginSkillCard(
  skill: PluginSkillRecord,
  agentMap: ReadonlyMap<string, AgentRegistrySummaryItem>,
  onToast: (message: string) => void
): HTMLElement {
  const agentName = agentMap.get(skill.agent)?.displayName ?? skill.agent
  const scopeLabel =
    skill.scope === 'project' ? 'Project' : skill.scope === 'local' ? 'Local' : 'User'
  const categoryLabel =
    skill.sourceCategory === 'plugin' ? '只读 · 插件内置' : '只读 · 宿主内置'

  const activationClass =
    skill.activationState === 'active'
      ? 'sm-badge-success'
      : skill.activationState === 'wsl-unavailable'
        ? 'sm-badge-warn'
        : ''

  return el(
    'article',
    { className: 'sm-skill-card is-readonly', 'data-readonly-skill': skill.id },
    el(
      'div',
      { className: 'sm-skill-top' },
      el(
        'div',
        { className: 'sm-skill-main' },
        el(
          'div',
          { className: 'sm-skill-name-line' },
          el('span', { className: 'sm-skill-name' }, skill.name || skill.id),
          skill.name && skill.name !== skill.id
            ? el('span', { className: 'sm-skill-id' }, skill.id)
            : null,
          el(
            'span',
            {
              className: 'sm-badge sm-badge-warn',
              title: '插件内置技能受只读保护，请通过对应 Agent 的插件配置管理其启停或卸载。'
            },
            `🔒 ${categoryLabel}`
          ),
          el('span', { className: `sm-badge ${activationClass}` }, formatPluginActivationLabel(skill.activationState))
        ),
        el(
          'p',
          { className: 'sm-skill-desc' },
          skill.description && skill.description.trim() ? skill.description : '暂无描述'
        )
      ),
      el(
        'div',
        { className: 'sm-skill-controls' },
        skill.invocationCommand
          ? el(
              'button',
              {
                type: 'button',
                className: 'sm-btn sm-btn-sm',
                onClick: () => {
                  void copyTextSafe(skill.invocationCommand!).then((ok) =>
                    onToast(ok ? `已复制调用命令 ${skill.invocationCommand}` : '复制失败')
                  )
                }
              },
              '复制命令'
            )
          : null,
        el(
          'button',
          {
            type: 'button',
            className: 'sm-btn sm-btn-sm',
            onClick: () => {
              void copyTextSafe(skill.skillFilePath).then((ok) =>
                onToast(ok ? '已复制 SKILL.md 路径' : '复制失败')
              )
            }
          },
          '复制路径'
        )
      )
    ),
    el(
      'div',
      { className: 'sm-skill-meta' },
      el(
        'div',
        { className: 'sm-agent-summary' },
        el(
          'span',
          { className: 'sm-badge' },
          `来自插件: ${skill.pluginName}${skill.marketplace ? ` · ${skill.marketplace}` : ''}`
        ),
        el('span', { className: 'sm-badge' }, `${agentName} · ${scopeLabel}`),
        skill.invocationCommand
          ? el('code', { className: 'sm-code' }, skill.invocationCommand)
          : null
      ),
      el('span', { className: 'sm-skill-id', title: skill.skillFilePath }, skill.skillFilePath)
    )
  )
}

export type PluginAuditTabController = {
  render(
    container: HTMLElement,
    ctx: {
      hostPlatform?: HostPlatform
      activeWorkspace: WorkspaceContextSummary
      pluginSkills: readonly PluginSkillRecord[]
      pluginScanError: string | null
      agentMap: ReadonlyMap<string, AgentRegistrySummaryItem>
      onRescanPlugins: () => Promise<void>
      onAfterMutate?: () => Promise<void>
      onNavigateToSkill?: (skillId: string) => void
      onToast: (message: string) => void
    }
  ): void
}

function severityBadgeClass(severity: SkillAuditFinding['severity']): string {
  switch (severity) {
    case 'error':
      return 'sm-badge-danger'
    case 'warning':
      return 'sm-badge-warn'
    case 'info':
      return 'sm-badge-primary'
  }
}

export function createPluginAuditTabController(): PluginAuditTabController {
  let auditScope: SkillPackScope = 'user'
  let auditLoading = false
  let fixingKey: string | null = null
  let copyingAll = false
  let terminalModalOpen = false
  let selectedWinTerminal: AuditTerminalKind = 'powershell'
  let activeKeydownHandler: ((event: KeyboardEvent) => void) | null = null
  let auditError: string | null = null
  let auditReport: SkillAuditReport | null = null
  let pluginFilterQuery = ''
  let currentContainer: HTMLElement | null = null
  let lastCtx: Parameters<PluginAuditTabController['render']>[1] | null = null

  const detachModalKeydown = (): void => {
    if (activeKeydownHandler && typeof document !== 'undefined') {
      document.removeEventListener('keydown', activeKeydownHandler)
      activeKeydownHandler = null
    }
  }

  const rerender = (): void => {
    if (currentContainer && lastCtx) {
      controller.render(currentContainer, lastCtx)
    }
  }

  const closeTerminalModal = (): void => {
    if (!terminalModalOpen) {
      return
    }
    terminalModalOpen = false
    detachModalKeydown()
    rerender()
  }

  const runCopyAll = async (confirmedTerminal?: AuditTerminalKind): Promise<void> => {
    if (!auditReport || auditReport.findings.length === 0 || copyingAll) {
      return
    }
    copyingAll = true
    try {
      const outcome = await handleAuditCopyAllAction({
        findings: auditReport.findings,
        reportHostPlatform: auditReport.hostPlatform,
        snapshotHostPlatform: lastCtx?.hostPlatform,
        confirmedTerminal,
        copyText: copyTextSafe
      })
      if (outcome.action === 'needs-windows-confirm') {
        selectedWinTerminal = outcome.defaultTerminal
        terminalModalOpen = true
        rerender()
        return
      }
      if (outcome.action === 'copied') {
        if (outcome.ok) {
          terminalModalOpen = false
          detachModalKeydown()
          rerender()
        }
        lastCtx?.onToast(outcome.toastMessage)
      }
    } finally {
      copyingAll = false
    }
  }

  const runAudit = async (): Promise<void> => {
    if (auditLoading || fixingKey !== null) {
      return
    }
    auditLoading = true
    auditError = null
    terminalModalOpen = false
    detachModalKeydown()
    rerender()
    try {
      auditReport = await bridgeClient.runAudit(auditScope)
    } catch (error) {
      auditError = formatBridgeError(error)
    } finally {
      auditLoading = false
      rerender()
    }
  }

  const runFixAudit = async (input: {
    key: string
    kinds?: ('orphan-symlink' | 'readonly-plugin-exposure')[]
    paths?: string[]
  }): Promise<void> => {
    if (auditLoading || fixingKey !== null) {
      return
    }
    fixingKey = input.key
    auditError = null
    rerender()
    try {
      const res = await bridgeClient.fixAudit({
        scope: auditScope,
        ...(input.kinds ? { kinds: input.kinds } : {}),
        ...(input.paths ? { paths: input.paths } : {})
      })
      auditReport = res.report
      if (res.fixedPaths.length > 0) {
        lastCtx?.onToast(
          `已自动清理 ${res.fixedPaths.length} 项${res.skipped.length > 0 ? `，跳过 ${res.skipped.length} 项` : ''}`
        )
        await lastCtx?.onAfterMutate?.()
      } else if (res.skipped.length > 0) {
        lastCtx?.onToast(`未执行自动清理：${res.skipped.map((s) => s.reason).join('；')}`)
      } else {
        lastCtx?.onToast('未发现可自动清理的项目')
      }
    } catch (error) {
      auditError = formatBridgeError(error)
    } finally {
      fixingKey = null
      rerender()
    }
  }

  const controller: PluginAuditTabController = {
    render(container, ctx) {
      currentContainer = container
      lastCtx = ctx

      if (!ctx.activeWorkspace.isLocalDirectoryAvailable && auditScope === 'project') {
        auditScope = 'user'
      }

      const scopeSelect = el(
        'select',
        {
          className: 'sm-select',
          'aria-label': '审计作用域',
          onChange: (event) => {
            auditScope = (event.target as HTMLSelectElement).value as SkillPackScope
            auditReport = null
            terminalModalOpen = false
            detachModalKeydown()
            void runAudit()
          }
        },
        el('option', { value: 'user', selected: auditScope === 'user' }, '全局 (User)'),
        el(
          'option',
          {
            value: 'project',
            selected: auditScope === 'project',
            disabled: !ctx.activeWorkspace.isLocalDirectoryAvailable
          },
          ctx.activeWorkspace.isLocalDirectoryAvailable ? '当前工作区 (Workspace)' : '工作区 (未打开)'
        )
      )

      const toolbar = el(
        'div',
        { className: 'sm-toolbar' },
        scopeSelect,
        el(
          'button',
          {
            type: 'button',
            className: 'sm-btn sm-btn-primary',
            disabled: auditLoading,
            onClick: () => void runAudit()
          },
          auditLoading ? '审计扫描中…' : '运行只读健康度审计'
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'sm-btn',
            onClick: () => void ctx.onRescanPlugins()
          },
          '重新扫描 Plugin 技能'
        )
      )

      const auditSection = el('section', { className: 'sm-section' })
      const auditTitle = el('h2', { className: 'sm-section-title' }, '只读健康度审计')
      auditSection.appendChild(auditTitle)

      if (auditError) {
        auditSection.appendChild(
          el(
            'div',
            { className: 'sm-banner sm-banner-error' },
            el('span', undefined, `健康度审计失败：${auditError}`),
            el(
              'button',
              { type: 'button', className: 'sm-btn sm-btn-sm', onClick: () => void runAudit() },
              '重试'
            )
          )
        )
      } else if (!auditReport && !auditLoading) {
        auditSection.appendChild(
          el(
            'div',
            { className: 'sm-empty' },
            el('strong', undefined, '只读健康度审计（零文件系统改动）'),
            el(
              'span',
              undefined,
              '检测断链（orphan-symlink）、同摘要重复、内容冲突、copyMode 漂移、退役目录与插件同名碰撞。'
            ),
            el(
              'button',
              { type: 'button', className: 'sm-btn sm-btn-primary', onClick: () => void runAudit() },
              '立即运行审计'
            )
          )
        )
      } else if (auditLoading) {
        auditSection.appendChild(el('div', { className: 'sm-skeleton-card' }))
      } else if (auditReport) {
        const s = auditReport.summary
        auditSection.appendChild(
          el(
            'div',
            { className: 'sm-kpi-grid' },
            el('div', { className: 'sm-kpi' }, el('span', { className: 'sm-kpi-val' }, s.totalFindings), el('span', { className: 'sm-kpi-label' }, '发现项总计')),
            el('div', { className: 'sm-kpi' }, el('span', { className: 'sm-kpi-val' }, s.orphanSymlinks), el('span', { className: 'sm-kpi-label' }, '断链')),
            el('div', { className: 'sm-kpi' }, el('span', { className: 'sm-kpi-val' }, s.conflicts), el('span', { className: 'sm-kpi-label' }, '内容冲突')),
            el('div', { className: 'sm-kpi' }, el('span', { className: 'sm-kpi-val' }, s.copyDrifted + s.copyOutdated), el('span', { className: 'sm-kpi-label' }, 'Copy 漂移/过期')),
            el('div', { className: 'sm-kpi' }, el('span', { className: 'sm-kpi-val' }, s.pluginCollisions), el('span', { className: 'sm-kpi-label' }, '插件同名碰撞')),
            el('div', { className: 'sm-kpi' }, el('span', { className: 'sm-kpi-val' }, s.readonlyPluginExposures), el('span', { className: 'sm-kpi-label' }, '只读目录暴露'))
          )
        )
        const fixableCount = auditReport.findings.filter((f) => f.fixable).length
        if (auditReport.findings.length > 0) {
          const summaryText =
            fixableCount > 0
              ? `检测到 ${fixableCount} 条可一键安全清理的异常链接，共 ${auditReport.findings.length} 条审计发现项。`
              : `共检测到 ${auditReport.findings.length} 条审计发现项，可一键复制多行终端解决命令。`

          auditSection.appendChild(
            el(
              'div',
              { className: 'sm-bulk-bar' },
              el(
                'div',
                { className: 'sm-bulk-left' },
                el('span', { className: 'sm-subtitle' }, summaryText)
              ),
              el(
                'div',
                { className: 'sm-bulk-right' },
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'sm-btn sm-btn-primary sm-btn-sm',
                    'data-audit-copy-all': 'true',
                    disabled: auditLoading || fixingKey !== null,
                    onClick: () => void runCopyAll()
                  },
                  '一键复制解决全部问题'
                ),
                fixableCount > 0
                  ? el(
                      'button',
                      {
                        type: 'button',
                        className: 'sm-btn sm-btn-sm',
                        disabled: auditLoading || fixingKey !== null,
                        onClick: () => void runFixAudit({ key: '__all__' })
                      },
                      fixingKey === '__all__' ? '正在清理…' : `一键清理全部可修复项 (${fixableCount})`
                    )
                  : null
              )
            )
          )
        }
        if (auditReport.findings.length === 0) {
          auditSection.appendChild(
            el(
              'div',
              { className: 'sm-banner' },
              el('span', undefined, '未发现断链、冲突或只读目录暴露，当前技能环境健康。')
            )
          )
        } else {
          auditSection.appendChild(
            el(
              'div',
              { className: 'sm-list' },
              ...auditReport.findings.map((finding) => {
                const action = getAuditFindingAction(finding)
                const isFixingThis = fixingKey === finding.path || fixingKey === '__all__'
                const disableActions = auditLoading || fixingKey !== null

                return el(
                  'div',
                  { className: 'sm-skill-card' },
                  el(
                    'div',
                    { className: 'sm-skill-name-line' },
                    el('span', { className: `sm-badge ${severityBadgeClass(finding.severity)}` }, finding.severity),
                    el('span', { className: 'sm-badge sm-badge-mono' }, finding.kind),
                    el('strong', undefined, finding.skillId),
                    finding.agent ? el('span', { className: 'sm-badge' }, finding.agent) : null
                  ),
                  el('p', { className: 'sm-skill-desc is-expanded' }, finding.message),
                  el(
                    'span',
                    { className: 'sm-skill-id', title: finding.path },
                    finding.targetPath ? `${finding.path} → ${finding.targetPath}` : finding.path
                  ),
                  finding.actionHint
                    ? el('p', { className: 'sm-audit-hint' }, `建议操作：${finding.actionHint}`)
                    : null,
                  finding.suggestedCommand
                    ? el(
                        'div',
                        { className: 'sm-audit-cmd-row' },
                        el('code', { className: 'sm-code sm-audit-cmd' }, finding.suggestedCommand),
                        el(
                          'button',
                          {
                            type: 'button',
                            className: 'sm-btn sm-btn-sm',
                            onClick: () => {
                              void copyTextSafe(finding.suggestedCommand!).then((ok) =>
                                ctx.onToast(ok ? '已复制建议命令' : '复制失败')
                              )
                            }
                          },
                          '复制命令'
                        )
                      )
                    : null,
                  el(
                    'div',
                    { className: 'sm-audit-actions' },
                    action?.type === 'fix' &&
                      (finding.kind === 'orphan-symlink' ||
                        finding.kind === 'readonly-plugin-exposure')
                      ? el(
                          'button',
                          {
                            type: 'button',
                            className: 'sm-btn sm-btn-primary sm-btn-sm',
                            disabled: disableActions,
                            onClick: () =>
                              void runFixAudit({
                                key: finding.path,
                                kinds: [finding.kind as 'orphan-symlink' | 'readonly-plugin-exposure'],
                                paths: [finding.path]
                              })
                          },
                          isFixingThis ? '修复中…' : action.label
                        )
                      : action && ctx.onNavigateToSkill
                        ? el(
                            'button',
                            {
                              type: 'button',
                              className: 'sm-btn sm-btn-primary sm-btn-sm',
                              onClick: () => ctx.onNavigateToSkill?.(finding.skillId)
                            },
                            action.label
                          )
                        : null,
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'sm-btn sm-btn-sm',
                        onClick: () => {
                          void copyTextSafe(finding.path).then((ok) =>
                            ctx.onToast(ok ? '已复制路径' : '复制失败')
                          )
                        }
                      },
                      '复制路径'
                    ),
                    el(
                      'button',
                      {
                        type: 'button',
                        className: 'sm-btn sm-btn-sm',
                        disabled: disableActions,
                        onClick: () => void runAudit()
                      },
                      '刷新重扫'
                    )
                  )
                )
              })
            )
          )
        }
      }

      // Plugin Skills readonly catalog
      const pluginSection = el('section', { className: 'sm-section' })
      const filteredPlugins = filterPluginSkills(ctx.pluginSkills, pluginFilterQuery)
      pluginSection.appendChild(
        el(
          'div',
          { className: 'sm-section-header' },
          el(
            'h2',
            { className: 'sm-section-title' },
            `Plugin Skills 只读目录 (${filteredPlugins.length} / ${ctx.pluginSkills.length})`
          ),
          el(
            'div',
            { className: 'sm-search-wrap', style: 'max-width: 280px' },
            el('input', {
              type: 'search',
              className: 'sm-input',
              placeholder: '筛选插件技能、插件名或命令…',
              value: pluginFilterQuery,
              onInput: (event) => {
                pluginFilterQuery = (event.target as HTMLInputElement).value
                controller.render(container, ctx)
              }
            })
          )
        )
      )

      pluginSection.appendChild(
        el(
          'div',
          { className: 'sm-banner sm-banner-readonly' },
          el(
            'span',
            undefined,
            'Plugin Skills 只读区：以下技能由宿主或 Agent 插件自带并托管。为避免破坏插件完整性与更新校验，此处不支持启用/停用开关、编辑、删除或纳管。'
          )
        )
      )

      if (ctx.pluginScanError) {
        pluginSection.appendChild(
          el(
            'div',
            { className: 'sm-banner sm-banner-error' },
            el('span', undefined, `Plugin 只读技能扫描失败：${ctx.pluginScanError}`),
            el(
              'button',
              {
                type: 'button',
                className: 'sm-btn sm-btn-sm',
                onClick: () => void ctx.onRescanPlugins()
              },
              '重试加载插件技能'
            )
          )
        )
      } else if (filteredPlugins.length === 0) {
        pluginSection.appendChild(
          el(
            'div',
            { className: 'sm-empty' },
            el(
              'span',
              undefined,
              ctx.pluginSkills.length === 0
                ? '未检测到宿主或 Agent 插件内置技能'
                : `未找到符合“${pluginFilterQuery.trim()}”的插件技能`
            )
          )
        )
      } else {
        pluginSection.appendChild(
          el(
            'div',
            { className: 'sm-list' },
            ...filteredPlugins.map((skill) =>
              createPluginSkillCard(skill, ctx.agentMap, ctx.onToast)
            )
          )
        )
      }

      detachModalKeydown()
      let modalNode: HTMLElement | null = null

      if (terminalModalOpen && auditReport && auditReport.findings.length > 0) {
        const resolvedPlatform = resolveAuditHostPlatform({
          reportHostPlatform: auditReport.hostPlatform,
          snapshotHostPlatform: ctx.hostPlatform
        })
        const initialPreview = buildAuditCopyPayload(
          auditReport.findings,
          selectedWinTerminal,
          resolvedPlatform
        )

        const previewMeta = el(
          'span',
          { className: 'sm-field-label' },
          `命令预览（共 ${initialPreview.commandCount} 条命令，含 ${initialPreview.actionableCount} 条直接修复）`
        )
        const previewCode = el('code', undefined, initialPreview.script)
        const previewPre = el(
          'pre',
          {
            className: 'sm-audit-preview-code',
            'data-terminal-preview': selectedWinTerminal
          },
          previewCode
        )

        const optionLabels: HTMLLabelElement[] = []
        const updateSelectedTerminal = (nextTerminal: AuditTerminalKind): void => {
          selectedWinTerminal = nextTerminal
          for (const label of optionLabels) {
            const kind = label.getAttribute('data-terminal-option')
            label.classList.toggle('is-selected', kind === nextTerminal)
          }
          if (auditReport) {
            const nextPreview = buildAuditCopyPayload(
              auditReport.findings,
              nextTerminal,
              resolvedPlatform
            )
            previewMeta.textContent = `命令预览（共 ${nextPreview.commandCount} 条命令，含 ${nextPreview.actionableCount} 条直接修复）`
            previewCode.textContent = nextPreview.script
            previewPre.setAttribute('data-terminal-preview', nextTerminal)
          }
        }

        const radioGrid = el(
          'div',
          {
            className: 'sm-terminal-grid',
            role: 'radiogroup',
            'aria-label': 'Windows 终端类型'
          },
          ...WINDOWS_AUDIT_TERMINAL_OPTIONS.map((opt) => {
            const isSelected = selectedWinTerminal === opt.kind
            const radio = el('input', {
              type: 'radio',
              name: 'sm-audit-terminal',
              value: opt.kind,
              checked: isSelected,
              onChange: () => updateSelectedTerminal(opt.kind)
            })
            const label = el(
              'label',
              {
                className: `sm-terminal-option${isSelected ? ' is-selected' : ''}`,
                'data-terminal-option': opt.kind
              },
              el(
                'div',
                { className: 'sm-terminal-option-head' },
                radio,
                el('strong', undefined, opt.label),
                el('code', { className: 'sm-code' }, opt.badge)
              ),
              el('span', { className: 'sm-terminal-desc' }, opt.description)
            )
            optionLabels.push(label)
            return label
          })
        )

        const backdrop = el(
          'div',
          {
            className: 'sm-modal-backdrop',
            'data-audit-terminal-modal': 'true',
            role: 'presentation',
            onClick: (event) => {
              if (event.target === backdrop) {
                closeTerminalModal()
              }
            }
          },
          el(
            'div',
            {
              className: 'sm-modal',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-labelledby': 'sm-audit-terminal-title'
            },
            el(
              'div',
              { className: 'sm-modal-header' },
              el('h3', { className: 'sm-modal-title', id: 'sm-audit-terminal-title' }, '选择 Windows 终端类型'),
              el(
                'button',
                {
                  type: 'button',
                  className: 'sm-btn sm-btn-ghost sm-btn-sm',
                  'aria-label': '关闭',
                  onClick: () => closeTerminalModal()
                },
                '×'
              )
            ),
            el(
              'div',
              { className: 'sm-modal-body' },
              el(
                'p',
                { className: 'sm-subtitle' },
                `检测到当前宿主为 Windows，不同终端的路径格式与命令语法不同。请确认目标终端后复制全部 ${auditReport.findings.length} 项的解决命令：`
              ),
              radioGrid,
              el('div', { className: 'sm-audit-preview' }, previewMeta, previewPre)
            ),
            el(
              'div',
              { className: 'sm-modal-footer' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'sm-btn',
                  onClick: () => closeTerminalModal()
                },
                '取消'
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'sm-btn sm-btn-primary',
                  'data-confirm-copy': 'true',
                  onClick: () => void runCopyAll(selectedWinTerminal)
                },
                '确认并复制'
              )
            )
          )
        )

        if (typeof document !== 'undefined') {
          activeKeydownHandler = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
              closeTerminalModal()
            }
          }
          document.addEventListener('keydown', activeKeydownHandler)
        }

        modalNode = backdrop
      }

      replaceContent(container, toolbar, auditSection, pluginSection, modalNode)
    }
  }

  return controller
}

import { describe, expect, it } from 'vitest'
import type { SkillAuditFinding } from '../contracts/skill-audit-contract'
import type {
  AgentRegistrySummaryItem,
  ManagedSkillViewItem
} from '../contracts/skill-ui-bridge-contract'
import {
  getAuditFindingAction,
  groupSkillsByOrigin,
  paginateGroupedSkills,
  resolveDefaultSelectedAgent,
  selectEnabledDropdownAgents,
  selectFilterableAgents
} from './workbench-view-model'

function makeSkill(overrides: Partial<ManagedSkillViewItem>): ManagedSkillViewItem {
  return {
    rowKey: 'user:skill-a',
    id: 'skill-a',
    name: 'Skill A',
    description: null,
    sourceKind: 'installed',
    scope: 'user',
    groupKind: 'parent-dir',
    groupKey: 'dir:/tmp/skills',
    groupLabel: '/tmp/skills',
    tags: [],
    author: null,
    copyMode: false,
    effective: 'enabled',
    origin: 'user',
    enabledAgentCount: 1,
    supportedAgentCount: 44,
    ...overrides
  }
}

describe('workbench-view-model', () => {
  it('groups skills with repo groups prioritized before parent-dir groups', () => {
    const items = [
      makeSkill({
        rowKey: 'user:dir-1',
        id: 'dir-1',
        groupKind: 'parent-dir',
        groupKey: 'dir:/users/a/skills',
        groupLabel: '/users/a/skills'
      }),
      makeSkill({
        rowKey: 'user:repo-b',
        id: 'repo-b',
        groupKind: 'repo',
        groupKey: 'repo:/repos/zeta',
        groupLabel: 'zeta'
      }),
      makeSkill({
        rowKey: 'user:repo-a',
        id: 'repo-a',
        groupKind: 'repo',
        groupKey: 'repo:/repos/alpha',
        groupLabel: 'alpha'
      })
    ]

    const { groups, orderedItems } = groupSkillsByOrigin(items)
    expect(groups.map((g) => `${g.groupKind}:${g.groupLabel}`)).toEqual([
      'repo:alpha',
      'repo:zeta',
      'parent-dir:/users/a/skills'
    ])
    expect(orderedItems.map((i) => i.id)).toEqual(['repo-a', 'repo-b', 'dir-1'])
  })

  it('paginates every 20 items and supports expanding all', () => {
    const items = Array.from({ length: 45 }, (_, idx) =>
      makeSkill({
        rowKey: `user:skill-${idx}`,
        id: `skill-${idx}`,
        name: `Skill ${idx}`,
        groupKind: idx < 25 ? 'repo' : 'parent-dir',
        groupKey: idx < 25 ? 'repo:/repo-a' : 'dir:/plain',
        groupLabel: idx < 25 ? 'repo-a' : '/plain'
      })
    )

    const page1 = paginateGroupedSkills(items, { page: 1, showAll: false })
    expect(page1.currentPage).toBe(1)
    expect(page1.totalPages).toBe(3)
    expect(page1.startIndex).toBe(0)
    expect(page1.endIndex).toBe(20)
    expect(page1.visibleGroups).toHaveLength(1)
    expect(page1.visibleGroups[0]?.items).toHaveLength(20)
    expect(page1.visibleGroups[0]?.totalGroupCount).toBe(25)

    const page2 = paginateGroupedSkills(items, { page: 2, showAll: false })
    expect(page2.currentPage).toBe(2)
    expect(page2.startIndex).toBe(20)
    expect(page2.endIndex).toBe(40)
    expect(page2.visibleGroups.map((g) => [g.groupLabel, g.items.length, g.totalGroupCount])).toEqual([
      ['repo-a', 5, 25],
      ['/plain', 15, 20]
    ])

    const clamped = paginateGroupedSkills(items, { page: 99, showAll: false })
    expect(clamped.currentPage).toBe(3)
    expect(clamped.endIndex - clamped.startIndex).toBe(5)

    const expanded = paginateGroupedSkills(items, { page: 2, showAll: true })
    expect(expanded.currentPage).toBe(1)
    expect(expanded.startIndex).toBe(0)
    expect(expanded.endIndex).toBe(45)
    expect(expanded.visibleGroups.reduce((acc, g) => acc + g.items.length, 0)).toBe(45)
  })

  it('filters agent dropdown to enabled/detected agents and puts pi first as default', () => {
    const registry: AgentRegistrySummaryItem[] = [
      { id: 'codex', displayName: 'Codex', capability: 'managed', readsCanonical: true, detected: false, enabled: false },
      { id: 'claude', displayName: 'Claude Code', capability: 'managed', readsCanonical: false, detected: true, enabled: true },
      { id: 'cursor', displayName: 'Cursor', capability: 'managed', readsCanonical: true, detected: false, enabled: true },
      { id: 'goose', displayName: 'Goose', capability: 'managed', readsCanonical: true, detected: false, enabled: false },
      { id: 'pi', displayName: 'Pi', capability: 'managed', readsCanonical: true, detected: true, enabled: true }
    ]

    const dropdown = selectEnabledDropdownAgents(registry)
    expect(dropdown.map((a) => a.id)).toEqual(['pi', 'claude', 'cursor'])

    // Default initial selection chooses pi even if previous default was claude
    expect(resolveDefaultSelectedAgent(dropdown, 'claude', false)).toBe('pi')
    // Respects user explicit selection once touched
    expect(resolveDefaultSelectedAgent(dropdown, 'claude', true)).toBe('claude')
    // Falls back to first when touched selection disappears
    expect(resolveDefaultSelectedAgent(dropdown, 'codex', true)).toBe('pi')
  })

  it('returns empty dropdown when detection flags are present and no agents are enabled', () => {
    const registry: AgentRegistrySummaryItem[] = [
      { id: 'codex', displayName: 'Codex', capability: 'managed', readsCanonical: true, detected: false, enabled: false },
      { id: 'claude', displayName: 'Claude Code', capability: 'managed', readsCanonical: false, detected: false, enabled: false }
    ]

    const dropdown = selectEnabledDropdownAgents(registry)
    expect(dropdown).toEqual([])
    expect(resolveDefaultSelectedAgent(dropdown, 'pi', false)).toBeNull()
  })

  it('maps audit findings to appropriate primary actions', () => {
    const base: SkillAuditFinding = {
      kind: 'orphan-symlink',
      severity: 'warning',
      skillId: 'demo',
      path: '/tmp/.claude/skills/demo',
      message: 'Broken symlink',
      fixable: true
    }
    expect(getAuditFindingAction(base)).toEqual({ type: 'fix', label: '一键清理断链' })
    expect(
      getAuditFindingAction({ ...base, kind: 'readonly-plugin-exposure', fixable: true })
    ).toEqual({ type: 'fix', label: '一键移除暴露链接' })
    expect(
      getAuditFindingAction({ ...base, kind: 'duplicate-same-digest', fixable: false })
    ).toEqual({ type: 'navigate-adopt', label: '前往待纳管' })
    expect(
      getAuditFindingAction({ ...base, kind: 'digest-conflict', fixable: false })
    ).toEqual({ type: 'navigate-skill', label: '前往技能列表查看' })
  })

  it('builds filterable agent options across all supported agents with skill counts', () => {
    const registry: AgentRegistrySummaryItem[] = [
      { id: 'codex', displayName: 'Codex', capability: 'managed', readsCanonical: true, detected: false, enabled: false },
      { id: 'claude', displayName: 'Claude Code', capability: 'managed', readsCanonical: false, detected: true, enabled: true },
      { id: 'pi', displayName: 'Pi', capability: 'managed', readsCanonical: true, detected: false, enabled: false },
      { id: 'cursor', displayName: 'Cursor', capability: 'managed', readsCanonical: true, detected: false, enabled: false },
      { id: 'unsupported-agent' as AgentRegistrySummaryItem['id'], displayName: 'Unsupported', capability: 'unsupported', readsCanonical: false }
    ]

    const options = selectFilterableAgents(
      registry,
      [makeSkill({ enabledAgentIds: ['pi', 'claude'] }), makeSkill({ enabledAgentIds: ['pi'] })],
      [{ agentIds: ['claude'] }]
    )

    expect(options.map((o) => [o.agent.id, o.skillCount, o.isActive])).toEqual([
      ['pi', 2, true],
      ['claude', 2, true],
      ['codex', 0, false],
      ['cursor', 0, false]
    ])
  })
})

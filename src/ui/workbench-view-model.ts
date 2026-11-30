import type { SkillAuditFinding } from '../contracts/skill-audit-contract'
import type { AgentId } from '../contracts/skill-enablement'
import {
  resolveSkillEnabledAgentIds,
  type AdoptableSkillViewItem,
  type AgentRegistrySummaryItem,
  type ManagedSkillViewItem,
  type SkillGroupKind
} from '../contracts/skill-ui-bridge-contract'
import type { ResolvedAgentMatrix } from './agent-matrix-cache'

export const DEFAULT_SKILLS_PAGE_SIZE = 20

export type GroupableSkillItem = {
  groupKind?: SkillGroupKind
  groupKey?: string
  groupLabel?: string
}

export type SkillGroup<T> = {
  groupKind: SkillGroupKind
  groupKey: string
  groupLabel: string
  items: T[]
}

export type VisibleSkillGroup<T> = SkillGroup<T> & {
  totalGroupCount: number
}

export type PaginatedSkillGroups<T> = {
  currentPage: number
  totalPages: number
  pageSize: number
  totalItems: number
  startIndex: number
  endIndex: number
  showAll: boolean
  visibleGroups: VisibleSkillGroup<T>[]
  allGroupsCount: number
}

function normalizeGroupMeta(item: GroupableSkillItem): {
  groupKind: SkillGroupKind
  groupKey: string
  groupLabel: string
} {
  const groupKind: SkillGroupKind = item.groupKind === 'repo' ? 'repo' : 'parent-dir'
  const groupLabel = item.groupLabel?.trim() || '未分组目录'
  const groupKey = item.groupKey?.trim() || `${groupKind === 'repo' ? 'repo' : 'dir'}:${groupLabel}`
  return { groupKind, groupKey, groupLabel }
}

/**
 * Group skills by `groupKey` / `groupLabel`, ordering `repo` groups before `parent-dir` groups.
 */
export function groupSkillsByOrigin<T extends GroupableSkillItem>(
  items: readonly T[]
): { groups: SkillGroup<T>[]; orderedItems: T[] } {
  const byKey = new Map<string, SkillGroup<T>>()

  for (const item of items) {
    const meta = normalizeGroupMeta(item)
    let group = byKey.get(meta.groupKey)
    if (!group) {
      group = {
        groupKind: meta.groupKind,
        groupKey: meta.groupKey,
        groupLabel: meta.groupLabel,
        items: []
      }
      byKey.set(meta.groupKey, group)
    }
    group.items.push(item)
  }

  const groups = [...byKey.values()].sort((a, b) => {
    const kindOrder = (a.groupKind === 'repo' ? 0 : 1) - (b.groupKind === 'repo' ? 0 : 1)
    if (kindOrder !== 0) {
      return kindOrder
    }
    const labelOrder = a.groupLabel.localeCompare(b.groupLabel, undefined, { sensitivity: 'base' })
    if (labelOrder !== 0) {
      return labelOrder
    }
    return a.groupKey.localeCompare(b.groupKey)
  })

  const orderedItems = groups.flatMap((group) => group.items)
  return { groups, orderedItems }
}

/**
 * Paginate group-ordered skills (default 20 per page) with an expand-all bypass.
 */
export function paginateGroupedSkills<T extends GroupableSkillItem>(
  items: readonly T[],
  options: {
    page: number
    pageSize?: number
    showAll: boolean
  }
): PaginatedSkillGroups<T> {
  const pageSize = Math.max(1, options.pageSize ?? DEFAULT_SKILLS_PAGE_SIZE)
  const { groups, orderedItems } = groupSkillsByOrigin(items)
  const totalItems = orderedItems.length
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
  const currentPage = options.showAll
    ? 1
    : Math.min(Math.max(1, Math.floor(options.page || 1)), totalPages)

  const startIndex = options.showAll ? 0 : (currentPage - 1) * pageSize
  const endIndex = options.showAll ? totalItems : Math.min(totalItems, startIndex + pageSize)
  const pageItems = orderedItems.slice(startIndex, endIndex)

  const totalByKey = new Map(groups.map((group) => [group.groupKey, group.items.length]))
  const visibleMap = new Map<string, VisibleSkillGroup<T>>()

  for (const item of pageItems) {
    const meta = normalizeGroupMeta(item)
    let group = visibleMap.get(meta.groupKey)
    if (!group) {
      group = {
        groupKind: meta.groupKind,
        groupKey: meta.groupKey,
        groupLabel: meta.groupLabel,
        items: [],
        totalGroupCount: totalByKey.get(meta.groupKey) ?? 0
      }
      visibleMap.set(meta.groupKey, group)
    }
    group.items.push(item)
  }

  return {
    currentPage,
    totalPages,
    pageSize,
    totalItems,
    startIndex,
    endIndex,
    showAll: options.showAll,
    visibleGroups: [...visibleMap.values()],
    allGroupsCount: groups.length
  }
}

/**
 * Filter agent registry to currently enabled/detected agents and sort `pi` first when present.
 */
export function selectEnabledDropdownAgents(
  agentRegistry: readonly AgentRegistrySummaryItem[],
  managedSkills: readonly Pick<
    ManagedSkillViewItem,
    'agents' | 'enabledAgentIds' | 'enabledAgentMask'
  >[] = [],
  resolvedMatrices: ReadonlyMap<string, ResolvedAgentMatrix> = new Map()
): AgentRegistrySummaryItem[] {
  const supported = agentRegistry.filter((agent) => agent.capability !== 'unsupported')
  if (supported.length === 0) {
    return []
  }

  const orderedIds = agentRegistry.map((a) => a.id)
  const activeInSkills = new Set<AgentId>()
  for (const skill of managedSkills) {
    for (const agentId of resolveSkillEnabledAgentIds(skill, orderedIds)) {
      activeInSkills.add(agentId)
    }
  }
  for (const matrix of resolvedMatrices.values()) {
    for (const [agentId, on] of Object.entries(matrix.agents)) {
      if (on === true) {
        activeInSkills.add(agentId as AgentId)
      }
    }
  }

  const hasDetectionFlags = supported.some(
    (agent) => typeof agent.enabled === 'boolean' || typeof agent.detected === 'boolean'
  )

  const filtered = hasDetectionFlags
    ? supported.filter((agent) =>
        Boolean(agent.enabled || agent.detected || activeInSkills.has(agent.id))
      )
    : activeInSkills.size > 0
      ? supported.filter((agent) => activeInSkills.has(agent.id))
      : supported

  return [...filtered].sort((a, b) => {
    if (a.id === 'pi' && b.id !== 'pi') return -1
    if (b.id === 'pi' && a.id !== 'pi') return 1
    return 0
  })
}

/**
 * Choose the active Agent ID for the dropdown, preferring `pi` as initial default.
 */
export function resolveDefaultSelectedAgent(
  dropdownAgents: readonly AgentRegistrySummaryItem[],
  currentSelection: AgentId | null,
  userTouchedSelection: boolean
): AgentId | null {
  if (dropdownAgents.length === 0) {
    return null
  }
  if (!userTouchedSelection && dropdownAgents.some((agent) => agent.id === 'pi')) {
    return 'pi'
  }
  if (currentSelection && dropdownAgents.some((agent) => agent.id === currentSelection)) {
    return currentSelection
  }
  return dropdownAgents[0]?.id ?? null
}

export type FilterableAgentOption = {
  agent: AgentRegistrySummaryItem
  skillCount: number
  isActive: boolean
}

/**
 * Build the Agent filter options for the main workbench toolbar, covering all supported agents
 * with per-agent skill counts and sorting active/detected agents first.
 */
export function selectFilterableAgents(
  agentRegistry: readonly AgentRegistrySummaryItem[],
  managedSkills: readonly Pick<
    ManagedSkillViewItem,
    'agents' | 'enabledAgentIds' | 'enabledAgentMask'
  >[] = [],
  adoptableSkills: readonly Pick<AdoptableSkillViewItem, 'agentIds'>[] = []
): FilterableAgentOption[] {
  const orderedIds = agentRegistry.map((a) => a.id)
  const counts = new Map<AgentId, number>()
  const bump = (agentId: AgentId): void => {
    counts.set(agentId, (counts.get(agentId) ?? 0) + 1)
  }

  for (const skill of managedSkills) {
    for (const agentId of resolveSkillEnabledAgentIds(skill, orderedIds)) {
      bump(agentId)
    }
  }

  for (const item of adoptableSkills) {
    for (const agentId of item.agentIds ?? []) {
      bump(agentId)
    }
  }

  return agentRegistry
    .filter((agent) => agent.capability !== 'unsupported')
    .map((agent) => {
      const skillCount = counts.get(agent.id) ?? 0
      const isActive = Boolean(agent.enabled || agent.detected || skillCount > 0)
      return { agent, skillCount, isActive }
    })
    .sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1
      if (a.agent.id === 'pi' && b.agent.id !== 'pi') return -1
      if (b.agent.id === 'pi' && a.agent.id !== 'pi') return 1
      if (b.skillCount !== a.skillCount) return b.skillCount - a.skillCount
      return a.agent.displayName.localeCompare(b.agent.displayName)
    })
}

export type AuditFindingAction =
  | { type: 'fix'; label: string }
  | { type: 'navigate-adopt'; label: string }
  | { type: 'navigate-skill'; label: string }

/**
 * Determine the primary UI action button for an audit finding.
 */
export function getAuditFindingAction(finding: SkillAuditFinding): AuditFindingAction | null {
  if (finding.fixable) {
    if (finding.kind === 'orphan-symlink') {
      return { type: 'fix', label: '一键清理断链' }
    }
    if (finding.kind === 'readonly-plugin-exposure') {
      return { type: 'fix', label: '一键移除暴露链接' }
    }
  }
  switch (finding.kind) {
    case 'duplicate-same-digest':
      return { type: 'navigate-adopt', label: '前往待纳管' }
    case 'digest-conflict':
    case 'copy-drifted':
    case 'copy-outdated':
    case 'retired-install-root':
    case 'plugin-name-collision':
      return { type: 'navigate-skill', label: '前往技能列表查看' }
    default:
      return null
  }
}

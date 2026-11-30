import { z } from 'zod'
import type { HostPlatform } from './audit-command-builder'
import { AGENT_SKILL_DESCRIPTORS } from './agent-skill-registry'
import type { PluginSkillRecord } from './plugin-skill-contract'
import type { SkillAuditReport } from './skill-audit-contract'
import type {
  AgentId,
  EffectiveAgentSkillState,
  EffectiveSkillState,
  SkillEnablementOrigin
} from './skill-enablement'
import {
  SkillPackExportBundleSchema,
  SkillPackOperationModeSchema,
  SkillPackV2Schema,
  type SkillPackExportBundle,
  type SkillPackOperationMode,
  type SkillPackPreviewDiff,
  type SkillPackScope,
  type SkillPackUndoSnapshot,
  type SkillPackV2
} from './skill-pack-contract'
import type { CopyModePlacementState } from './skill-vault-contract'
import { TUI_AGENTS } from './tui-agent'

export const SKILL_BRIDGE_METHODS = {
  workbenchSnapshot: 'skills.workbench.snapshot',
  panelSnapshot: 'skills.panel.snapshot',
  skillAgentMatrix: 'skills.skill.agentMatrix',
  enablementMutate: 'skills.enablement.mutate',
  pluginsRescan: 'skills.plugins.rescan',
  vaultAdopt: 'skills.vault.adopt',
  packsList: 'skills.packs.list',
  packsSaveCurrent: 'skills.packs.saveCurrent',
  packsSave: 'skills.packs.save',
  packsDelete: 'skills.packs.delete',
  packsPreview: 'skills.packs.preview',
  packsApply: 'skills.packs.apply',
  packsRollback: 'skills.packs.rollback',
  packsExport: 'skills.packs.export',
  packsImport: 'skills.packs.import',
  auditRun: 'skills.audit.run',
  auditFix: 'skills.audit.fix'
} as const

export const SKILL_BRIDGE_EVENTS = {
  skillsChanged: 'skills.changed',
  contextChanged: 'skills.contextChanged'
} as const

export type ManagedSkillSourceKind =
  | 'installed'
  | 'adopted'
  | 'bundled'
  | 'canonical-unindexed'

export type SkillScopeKind = 'user' | 'workspace'

export type WorkspaceContextSummary = {
  workspaceId: string | null
  workspaceName: string | null
  /** Only true when focused workspace is local (`hostId === null || hostId === 'local'`). */
  isLocalDirectoryAvailable: boolean
}

export type AgentRegistrySummaryItem = {
  id: AgentId
  displayName: string
  capability: 'managed' | 'discovery-only' | 'delegate' | 'unsupported'
  readsCanonical: boolean
  delegatesTo?: AgentId
  detected?: boolean
  enabled?: boolean
}

export type SkillGroupKind = 'repo' | 'parent-dir'

export type ManagedSkillViewItem = {
  /** Stable unique row key (`${scope}:${id}`). */
  rowKey: string
  id: string
  name: string
  description: string | null
  sourceKind: ManagedSkillSourceKind
  scope: SkillScopeKind
  groupKind: SkillGroupKind
  groupKey: string
  groupLabel: string
  tags: string[]
  author: string | null
  copyMode: boolean
  copyModeState?: CopyModePlacementState
  effective: EffectiveSkillState
  origin: SkillEnablementOrigin
  enabledAgentCount: number
  supportedAgentCount: number
  /** Compact bitmask of enabled agents (indexed by `agentRegistry` order) used in snapshots. */
  enabledAgentMask?: string
  /** Optional explicit list of enabled agent IDs (for tests or direct callers). */
  enabledAgentIds?: AgentId[]
  agents?: Partial<Record<AgentId, boolean>>
  agentDetails?: Partial<Record<AgentId, EffectiveAgentSkillState>>
}

export type AdoptableSkillViewItem = {
  rowKey: string
  id: string
  name: string
  description: string | null
  scope: SkillScopeKind
  groupKind: SkillGroupKind
  groupKey: string
  groupLabel: string
  disposition: 'adoptable' | 'conflict'
  digest: string
  originPath: string
  mergePaths: string[]
  conflictCount: number
  /** Inferred agent IDs whose skill directory holds this un-adopted skill. */
  agentIds?: AgentId[]
}

export type WorkbenchSnapshotOutput = {
  hostPlatform: HostPlatform
  activeWorkspace: WorkspaceContextSummary
  agentRegistry: AgentRegistrySummaryItem[]
  managedSkills: ManagedSkillViewItem[]
  adoptableSkills: AdoptableSkillViewItem[]
  pluginSkills: PluginSkillRecord[]
  pluginScanError: string | null
  generatedAt: number
}

export type QuickPanelSkillItem = Omit<ManagedSkillViewItem, 'agents' | 'agentDetails'>

const MASK_CHUNK_BITS = 30

export function encodeEnabledAgentMask(
  agents: Partial<Record<AgentId, boolean>> | undefined,
  orderedIds: readonly AgentId[]
): string {
  if (!agents || orderedIds.length === 0) {
    return ''
  }
  const chunks: string[] = []
  for (let offset = 0; offset < orderedIds.length; offset += MASK_CHUNK_BITS) {
    let chunk = 0
    const end = Math.min(offset + MASK_CHUNK_BITS, orderedIds.length)
    for (let i = offset; i < end; i += 1) {
      if (agents[orderedIds[i]!] === true) {
        chunk |= 1 << (i - offset)
      }
    }
    chunks.push(chunk.toString(36))
  }
  return chunks.join('.')
}

export function decodeEnabledAgentIds(
  mask: string | undefined,
  orderedIds: readonly AgentId[]
): AgentId[] {
  if (!mask || orderedIds.length === 0) {
    return []
  }
  const chunks = mask.split('.')
  const result: AgentId[] = []
  for (let c = 0; c < chunks.length; c += 1) {
    const val = Number.parseInt(chunks[c] || '0', 36)
    if (!Number.isFinite(val) || val === 0) {
      continue
    }
    const offset = c * MASK_CHUNK_BITS
    const end = Math.min(offset + MASK_CHUNK_BITS, orderedIds.length)
    for (let i = offset; i < end; i += 1) {
      if ((val & (1 << (i - offset))) !== 0) {
        result.push(orderedIds[i]!)
      }
    }
  }
  return result
}

const DEFAULT_ORDERED_AGENT_IDS: readonly AgentId[] = AGENT_SKILL_DESCRIPTORS.map((d) => d.id)

export function resolveSkillEnabledAgentIds(
  item: Pick<ManagedSkillViewItem, 'enabledAgentIds' | 'enabledAgentMask' | 'agents'>,
  orderedIds: readonly AgentId[] = DEFAULT_ORDERED_AGENT_IDS
): AgentId[] {
  if (item.enabledAgentIds !== undefined) {
    return item.enabledAgentIds
  }
  if (item.enabledAgentMask !== undefined) {
    return decodeEnabledAgentIds(item.enabledAgentMask, orderedIds)
  }
  if (item.agents !== undefined) {
    return Object.entries(item.agents)
      .filter(([, enabled]) => enabled === true)
      .map(([agentId]) => agentId as AgentId)
  }
  return []
}

export type QuickPanelSnapshotOutput = {
  hostPlatform: HostPlatform
  activeWorkspace: WorkspaceContextSummary
  managedSkills: QuickPanelSkillItem[]
  pluginSkillCount: number
  adoptableCount: number
  generatedAt: number
}

export const SkillAgentMatrixInputSchema = z
  .object({
    skillId: z.string().min(1).max(128),
    scope: z.enum(['user', 'workspace'])
  })
  .strict()

export type SkillAgentMatrixInput = z.infer<typeof SkillAgentMatrixInputSchema>

export type SkillAgentMatrixOutput = {
  rowKey: string
  agents: Partial<Record<AgentId, boolean>>
  agentDetails: Partial<Record<AgentId, EffectiveAgentSkillState>>
}

const AgentIdSchema = z.enum(TUI_AGENTS)

export const SkillMutateInputSchema = z
  .object({
    kind: z.enum(['enable', 'disable', 'inherit']),
    skillIds: z.array(z.string().min(1).max(128)).min(1),
    writeScope: z.enum(['user', 'project']),
    skillScope: z.enum(['user', 'workspace']).optional(),
    agents: z.partialRecord(AgentIdSchema, z.boolean()).optional()
  })
  .strict()

export type SkillMutateInput = z.infer<typeof SkillMutateInputSchema>

export type SkillMutateConflictItem = {
  skillId: string
  provider: string
  rootPath: string
}

export type SkillMutateOutput = {
  status: 'applied' | 'partial' | 'conflict'
  updatedSkills: ManagedSkillViewItem[]
  conflicts: SkillMutateConflictItem[]
  readonlyBlocked: SkillMutateConflictItem[]
  failed: { skillId: string; error: string }[]
}

export const SkillAdoptInputSchema = z
  .object({
    scope: z.enum(['user', 'workspace']),
    skillIds: z.array(z.string().min(1).max(128)).min(1)
  })
  .strict()

export type SkillAdoptInput = z.infer<typeof SkillAdoptInputSchema>

export type SkillAdoptOutput = {
  adoptedIds: string[]
  skippedReadonly: string[]
  conflicts: string[]
  failed: { skillId: string; error: string }[]
}

export const PackScopeInputSchema = z
  .object({
    scope: z.enum(['user', 'project'])
  })
  .strict()

export const PackSaveCurrentInputSchema = z
  .object({
    scope: z.enum(['user', 'project']),
    id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    name: z.string().trim().min(1).max(128),
    description: z.string().max(512).optional()
  })
  .strict()

export const PackSaveInputSchema = z
  .object({
    scope: z.enum(['user', 'project']),
    pack: SkillPackV2Schema
  })
  .strict()

export const PackIdInputSchema = z
  .object({
    scope: z.enum(['user', 'project']),
    id: z.string().min(1).max(128)
  })
  .strict()

export const PackModeInputSchema = z
  .object({
    scope: z.enum(['user', 'project']),
    id: z.string().min(1).max(128),
    mode: SkillPackOperationModeSchema
  })
  .strict()

export const PackRollbackInputSchema = z
  .object({
    scope: z.enum(['user', 'project']),
    undoId: z.string().min(1).optional()
  })
  .strict()

export const PackImportInputSchema = z
  .object({
    scope: z.enum(['user', 'project']),
    bundle: SkillPackExportBundleSchema,
    conflictStrategy: z.enum(['overwrite', 'rename', 'reject']).optional()
  })
  .strict()

export type PackListEntryView = {
  pack: SkillPackV2
  missing: string[]
}

export type PackListOutput = {
  scope: SkillPackScope
  entries: PackListEntryView[]
  undoSnapshots: SkillPackUndoSnapshot[]
  error: string | null
}

export type PackPreviewOutput = {
  id: string
  mode: SkillPackOperationMode
  diff: SkillPackPreviewDiff
  hitIds?: string[]
}

export type PackApplyOutput = {
  id: string
  mode: SkillPackOperationMode
  diff: SkillPackPreviewDiff
  undoId?: string
  hitIds?: string[]
}

export type PackRollbackOutput = {
  snapshot: SkillPackUndoSnapshot
}

export type PackImportOutput = {
  pack: SkillPackV2
  missing: string[]
}

export type PackExportOutput = SkillPackExportBundle

export type SkillsChangedPayload = {
  writeScope: 'user' | 'project'
  skillIds: string[]
  updatedAt: number
}

export type PluginsRescanOutput = {
  pluginSkills: PluginSkillRecord[]
  pluginScanError: string | null
}

export type AuditRunOutput = SkillAuditReport

export const AuditFixInputSchema = z
  .object({
    scope: z.enum(['user', 'project']).optional(),
    kinds: z.array(z.enum(['orphan-symlink', 'readonly-plugin-exposure'])).optional(),
    paths: z.array(z.string().min(1)).optional()
  })
  .strict()

export type AuditFixInput = z.infer<typeof AuditFixInputSchema>

export type AuditFixOutput = {
  fixedPaths: string[]
  skipped: { path: string; reason: string }[]
  report: SkillAuditReport
}

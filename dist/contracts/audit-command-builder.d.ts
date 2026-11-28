import type { SkillAuditFinding } from './skill-audit-contract';
export type HostPlatform = 'darwin' | 'linux' | 'win32' | (string & {});
export type AuditTerminalKind = 'posix' | 'wsl' | 'powershell' | 'cmd' | 'gitbash';
export type BuildAuditCommandOptions = {
    terminal?: AuditTerminalKind;
    hostPlatform?: HostPlatform;
    includeComments?: boolean;
    lineEnding?: '\n' | '\r\n';
};
export type AuditBatchCommandResult = {
    terminal: AuditTerminalKind;
    script: string;
    commandCount: number;
    actionableCount: number;
    lines: string[];
};
/** Returns true when `hostPlatform` identifies a Windows host (`'win32'`). */
export declare function isWindowsHostPlatform(hostPlatform?: string | null): boolean;
/** Picks the default shell terminal kind for a given host platform. */
export declare function resolveDefaultAuditTerminal(hostPlatform?: string | null): AuditTerminalKind;
/** Converts a finding path to the representation expected by `terminal`. */
export declare function convertAuditPathForTerminal(rawPath: string, terminal: AuditTerminalKind): string;
/** Quotes a single path or argument safely for `terminal`. */
export declare function quoteAuditShellArg(value: string, terminal: AuditTerminalKind): string;
/** Builds a single terminal-specific command for an audit finding, or `null` if informational only. */
export declare function buildAuditFindingCommand(finding: SkillAuditFinding, options?: AuditTerminalKind | BuildAuditCommandOptions): string | null;
/** Builds a multi-line batch script with comment context and commands for all audit findings. */
export declare function buildAuditBatchCommandResult(findings: readonly SkillAuditFinding[], options?: AuditTerminalKind | BuildAuditCommandOptions): AuditBatchCommandResult;
/** Convenience wrapper returning the multi-line terminal script string for audit findings. */
export declare function buildAuditBatchScript(findings: readonly SkillAuditFinding[], options?: AuditTerminalKind | BuildAuditCommandOptions): string;

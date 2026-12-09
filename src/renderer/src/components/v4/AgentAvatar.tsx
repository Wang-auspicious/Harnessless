import type {ReactElement} from 'react';
import agyLogo from '../../assets/agents/agy.svg';
import aiderLogo from '../../assets/agents/aider.svg';
import claudeCodeLogo from '../../assets/agents/claude-code.svg';
import claudeLogo from '../../assets/agents/claude.svg';
import codexLogo from '../../assets/agents/codex.svg';
import copilotDarkLogo from '../../assets/agents/copilot-dark.svg';
import copilotLightLogo from '../../assets/agents/copilot-light.svg';
import cursorDarkLogo from '../../assets/agents/cursor-dark.svg';
import cursorLightLogo from '../../assets/agents/cursor-light.svg';
import deepseekDarkLogo from '../../assets/agents/deepseek-harness-dark.svg';
import deepseekLightLogo from '../../assets/agents/deepseek-harness-light.svg';
import geminiLogo from '../../assets/agents/gemini.svg';
import kimiDarkLogo from '../../assets/agents/kimi-dark.svg';
import kimiLightLogo from '../../assets/agents/kimi-light.svg';
import opencodeDarkLogo from '../../assets/agents/opencode-dark.svg';
import opencodeLightLogo from '../../assets/agents/opencode-light.svg';
import piDarkLogo from '../../assets/agents/pi-dark.svg';
import piLightLogo from '../../assets/agents/pi-light.svg';
import qwenDarkLogo from '../../assets/agents/qwen-dark.svg';
import qwenLightLogo from '../../assets/agents/qwen-light.svg';
import antigravityAppLogo from '../../assets/apps/antigravity.svg';
import figmaAppLogo from '../../assets/apps/figma-icon.svg';
import linearAppLogo from '../../assets/apps/linear-icon.svg';
import slackAppLogo from '../../assets/apps/slack-icon.svg';
import vscodeAppLogo from '../../assets/apps/vscode.svg';
import type {KernelId} from '../../api/v4-types.ts';
import {StarburstMark} from './CdsIcon.tsx';

export type AgentBrandId =
  | KernelId
  | 'human'
  | 'claude'
  | 'cursor'
  | 'agy'
  | 'antigravity'
  | 'aider'
  | 'copilot'
  | 'deepseek'
  | 'qwen'
  | 'kimi'
  | 'hermes'
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'moonshot'
  | 'zhipu'
  | 'ollama'
  | 'openrouter'
  | 'openai-compatible';

export type AppBrandId =
  'vscode' | 'cursor' | 'antigravity' | 'slack' | 'linear' | 'figma' | 'github';

const GITHUB_MARK_PATH =
  'M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.38 7.86 10.9.58.1.79-.25.79-.56v-2.15c-3.2.7-3.88-1.37-3.88-1.37-.52-1.34-1.28-1.7-1.28-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.2 1.77 1.2 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.56-.29-5.26-1.28-5.26-5.7 0-1.26.45-2.29 1.19-3.1-.12-.3-.52-1.47.11-3.05 0 0 .97-.31 3.18 1.18A10.96 10.96 0 0 1 12 5.99c.98 0 1.97.13 2.9.38 2.2-1.49 3.17-1.18 3.17-1.18.63 1.58.23 2.75.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.43-2.7 5.4-5.27 5.69.41.36.78 1.07.78 2.16v3.2c0 .31.21.67.8.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z';

export function GitHubIcon({
  size = 16,
  className = '',
}: {
  readonly size?: number;
  readonly className?: string;
}): ReactElement {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d={GITHUB_MARK_PATH} />
    </svg>
  );
}

function resolveAgentAsset(
  id: AgentBrandId | string,
  theme: 'light' | 'dark',
): string | null {
  switch (id) {
    case 'anthropic':
      return claudeLogo;
    case 'claude':
    case 'claude-code':
      return claudeCodeLogo;
    case 'openai':
    case 'codex':
      return codexLogo;
    case 'gemini':
    case 'gemini-cli':
      return geminiLogo;
    case 'opencode':
      return theme === 'dark' ? opencodeDarkLogo : opencodeLightLogo;
    case 'pi':
      return theme === 'dark' ? piDarkLogo : piLightLogo;
    case 'native-api':
    case 'agy':
    case 'antigravity':
      return agyLogo;
    case 'kimi':
    case 'moonshot':
      return theme === 'dark' ? kimiDarkLogo : kimiLightLogo;
    case 'cursor':
      return theme === 'dark' ? cursorDarkLogo : cursorLightLogo;
    case 'aider':
      return aiderLogo;
    case 'copilot':
      return theme === 'dark' ? copilotDarkLogo : copilotLightLogo;
    case 'deepseek':
      return theme === 'dark' ? deepseekDarkLogo : deepseekLightLogo;
    case 'qwen':
      return theme === 'dark' ? qwenDarkLogo : qwenLightLogo;
    default:
      return null;
  }
}

/**
 * Resolves the concrete CLI/harness icon brand from a thread or session's
 * model label (e.g. `pi · opencode-go/glm-5.3-flash`, `codex · gpt-6-luna`)
 * or explicit CLI identifier.
 */
export function resolveBrandFromModelOrCli(
  modelLabel?: string | null,
  cliId?: string | null,
): AgentBrandId {
  const rawCli = (cliId ?? '').trim().toLowerCase();
  const label = (modelLabel ?? '').trim().toLowerCase();
  const prefix = label.split(/\s*·\s*/)[0]?.trim() ?? '';
  const candidate = rawCli || prefix;
  if (candidate === 'claude' || candidate === 'claude-code')
    return 'claude-code';
  if (candidate === 'codex' || candidate === 'openai') return 'codex';
  if (candidate === 'pi') return 'pi';
  if (candidate === 'agy' || candidate === 'antigravity') return 'agy';
  if (candidate === 'opencode') return 'opencode';
  if (candidate === 'gemini' || candidate === 'gemini-cli') return 'gemini';
  if (candidate === 'cursor') return 'cursor';
  if (candidate === 'kimi' || candidate === 'kimi-code') return 'kimi';
  if (candidate === 'copilot') return 'copilot';
  if (candidate === 'aider') return 'aider';
  if (candidate === 'qwen') return 'qwen';
  if (candidate === 'deepseek') return 'deepseek';
  if (
    label.includes('claude') ||
    label.includes('sonnet') ||
    label.includes('opus')
  )
    return 'claude-code';
  if (label.includes('codex') || label.includes('gpt-')) return 'codex';
  if (label.includes('gemini')) return 'gemini';
  if (label.includes('kimi')) return 'kimi';
  if (label.includes('deepseek')) return 'deepseek';
  if (label.includes('qwen')) return 'qwen';
  if (label.includes('glm') || label.includes('opencode-go')) return 'pi';
  return 'pi';
}

export function resolveBrandForAgent(input: {
  readonly avatarKey?: string;
  readonly bindingKind?: string;
  readonly providerId?: string | null;
  readonly harnessId?: string | null;
}): AgentBrandId {
  if (input.bindingKind === 'cli_harness' && input.harnessId) {
    return input.harnessId as AgentBrandId;
  }
  if (input.providerId) {
    if (input.providerId.startsWith('magpie-')) {
      const mp = input.providerId.slice('magpie-'.length);
      if (mp === 'codex' || mp === 'openai') return 'codex';
      if (mp === 'deepseek') return 'deepseek';
      if (mp === 'anthropic' || mp === 'claude') return 'anthropic';
      if (mp === 'gemini') return 'gemini';
      if (mp === 'qwen') return 'qwen';
      // Preserve our Pi brand icon across auto-imported gateway providers & routes
      return 'pi';
    }
    const p = input.providerId.replace(/^prov-/, '');
    if (
      p === 'anthropic' ||
      p === 'openai' ||
      p === 'gemini' ||
      p === 'deepseek'
    ) {
      return p;
    }
  }
  if (input.avatarKey) {
    return input.avatarKey as AgentBrandId;
  }
  return 'master';
}

export interface AgentBrandIconProps {
  readonly kernelId: AgentBrandId;
  readonly theme?: 'light' | 'dark';
  readonly size?: number;
  readonly status?:
    | 'ready'
    | 'builtin'
    | 'running'
    | 'awaiting'
    | 'degraded'
    | 'missing'
    | 'offline';
  readonly framed?: boolean;
  readonly className?: string;
}

export function AgentBrandIcon({
  kernelId,
  theme = 'light',
  size = 18,
  status,
  framed = false,
  className = '',
}: AgentBrandIconProps): ReactElement {
  if (kernelId === 'human') {
    return (
      <span
        className={`sd-agent-avatar is-human ${className}`}
        style={{width: size, height: size, fontSize: Math.round(size * 0.46)}}
        aria-hidden="true"
      >
        Z
      </span>
    );
  }

  const innerSize = framed ? Math.max(12, Math.round(size * 0.68)) : size;
  const asset = resolveAgentAsset(kernelId, theme);

  const glyph = asset ? (
    <img
      src={asset}
      alt=""
      width={innerSize}
      height={innerSize}
      className="sd-agent-svg"
      draggable={false}
    />
  ) : (
    <StarburstMark size={innerSize} />
  );

  const statusColor =
    status === 'ready' || status === 'builtin'
      ? 'var(--mp-git-added)'
      : status === 'running'
        ? 'var(--mp-clay)'
        : status === 'awaiting' || status === 'degraded'
          ? '#D99B00'
          : status === 'missing' || status === 'offline'
            ? 'var(--mp-text-muted)'
            : null;

  return (
    <span
      className={`sd-agent-avatar ${framed ? 'is-framed' : ''} ${className}`}
      style={{width: size, height: size}}
      aria-hidden="true"
    >
      {glyph}
      {statusColor ? (
        <span
          className="sd-agent-status-dot"
          style={{background: statusColor}}
        />
      ) : null}
    </span>
  );
}

export function AppBrandIcon({
  app,
  theme = 'light',
  size = 18,
}: {
  readonly app: AppBrandId;
  readonly theme?: 'light' | 'dark';
  readonly size?: number;
}): ReactElement {
  if (app === 'github') {
    return <GitHubIcon size={size} />;
  }
  const srcMap: Record<Exclude<AppBrandId, 'github'>, string> = {
    vscode: vscodeAppLogo,
    cursor: theme === 'dark' ? cursorDarkLogo : cursorLightLogo,
    antigravity: antigravityAppLogo,
    slack: slackAppLogo,
    linear: linearAppLogo,
    figma: figmaAppLogo,
  };
  return (
    <img
      src={srcMap[app]}
      alt=""
      width={size}
      height={size}
      className="sd-agent-svg"
      draggable={false}
    />
  );
}

/**
 * Map any arbitrary agent/model/CLI/role string into a canonical real model vendor icon id.
 * Guarantees ZERO rainbow/gradient placeholder avatars across the entire application.
 */
export function normalizeVendorBrand(raw?: string | null): AgentBrandId {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return 'pi';
  if (s === 'native-api') return 'native-api';
  if (s === 'human' || s === 'user' || s === 'you') return 'human';
  if (s.includes('claude-code') || s.includes('claudecode'))
    return 'claude-code';
  if (
    s.includes('claude') ||
    s.includes('anthropic') ||
    s.includes('opus') ||
    s.includes('sonnet')
  ) {
    return 'anthropic';
  }
  if (s.includes('codex') || s.includes('openai') || s.includes('gpt'))
    return 'codex';
  if (s.includes('deepseek')) return 'deepseek';
  if (s.includes('gemini') || s.includes('google')) return 'gemini';
  if (s.includes('opencode')) return 'opencode';
  if (s.includes('agy') || s.includes('antigravity')) return 'agy';
  if (s.includes('cursor')) return 'cursor';
  if (s.includes('qwen')) return 'qwen';
  if (s.includes('copilot')) return 'copilot';
  if (s.includes('aider')) return 'aider';
  if (s.includes('pi')) return 'pi';
  // Role fallbacks map to real heterogeneous vendors rather than generic blobs
  if (s === 'architect') return 'anthropic';
  if (s === 'coder' || s === 'worker' || s === 'implementer') return 'codex';
  if (s === 'reviewer' || s === 'critic' || s === 'qa') return 'deepseek';
  if (s === 'tester') return 'gemini';
  if (s === 'pm' || s === 'master') return 'pi';
  return 'pi';
}

export function vendorDisplayName(brand: AgentBrandId): string {
  switch (brand) {
    case 'anthropic':
      return 'Claude';
    case 'claude-code':
      return 'Claude Code';
    case 'codex':
    case 'openai':
      return 'OpenAI Codex';
    case 'pi':
      return 'Pi CLI';
    case 'deepseek':
      return 'DeepSeek';
    case 'gemini':
    case 'gemini-cli':
      return 'Gemini';
    case 'opencode':
      return 'OpenCode';
    case 'agy':
    case 'native-api':
      return 'Antigravity';
    case 'cursor':
      return 'Cursor';
    case 'qwen':
      return 'Qwen';
    case 'copilot':
      return 'GitHub Copilot';
    case 'aider':
      return 'Aider';
    case 'human':
      return 'Engineer';
    default:
      return 'Harnessless';
  }
}

export function VendorChip({
  vendor,
  label,
  theme = 'light',
  size = 14,
}: {
  readonly vendor: string | AgentBrandId;
  readonly label?: string;
  readonly theme?: 'light' | 'dark';
  readonly size?: number;
}): ReactElement {
  const brand = normalizeVendorBrand(vendor);
  return (
    <span
      className="suite-pill"
      style={{gap: 5, padding: '2px 8px 2px 5px', fontWeight: 520}}
    >
      <AgentBrandIcon kernelId={brand} theme={theme} size={size} />
      <span>{label ?? vendorDisplayName(brand)}</span>
    </span>
  );
}

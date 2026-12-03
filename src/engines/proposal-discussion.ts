/**
 * AutoGen2-inspired Dynamic Multi-Agent Proposal Discussion Engine.
 *
 * Replaces rigid round-robin speaking ("each agent says one turn in fixed order")
 * with SelectorGroupChat-style dynamic speaker selection, explicit critique/rebuttal
 * tracking, and composite termination conditions (ConsensusTermination | MaxTurns).
 */

export interface DiscussionParticipant {
  readonly id: string;
  readonly name: string;
  readonly role:
    'proposer' | 'architect' | 'verifier' | 'ops_env' | 'synthesizer';
  readonly description: string;
  readonly vendorBrand: string;
}

export interface DiscussionMessage {
  readonly id: string;
  readonly speakerId: string;
  readonly speakerName: string;
  readonly role: DiscussionParticipant['role'] | 'human';
  readonly intent:
    | 'proposal'
    | 'critique'
    | 'rebuttal'
    | 'env_constraint'
    | 'signoff'
    | 'synthesis';
  readonly content: string;
  readonly resolvesCritiqueId?: string;
  readonly raisesCritique?: {
    readonly id: string;
    readonly severity: 'blocking' | 'advisory';
    readonly targetRole: DiscussionParticipant['role'];
    readonly summary: string;
  };
}

export interface DiscussionState {
  readonly topic: string;
  readonly mode: 'greenfield' | 'incremental';
  readonly participants: readonly DiscussionParticipant[];
  readonly messages: readonly DiscussionMessage[];
  readonly maxTurns: number;
  readonly allowRepeatedSpeaker?: boolean;
}

export interface SpeakerSelectionResult {
  readonly nextSpeaker: DiscussionParticipant | null;
  readonly reason: string;
  readonly shouldTerminate: boolean;
  readonly terminationReason?: string;
  readonly openBlockingCritiques: readonly string[];
}

/**
 * Computes unresolved blocking critiques from the conversation history.
 */
export function collectOpenCritiques(
  messages: readonly DiscussionMessage[],
): Array<{
  id: string;
  severity: 'blocking' | 'advisory';
  targetRole: DiscussionParticipant['role'];
  summary: string;
}> {
  const resolved = new Set<string>();
  for (const m of messages) {
    if (m.resolvesCritiqueId) resolved.add(m.resolvesCritiqueId);
  }
  const open: Array<{
    id: string;
    severity: 'blocking' | 'advisory';
    targetRole: DiscussionParticipant['role'];
    summary: string;
  }> = [];
  for (const m of messages) {
    if (m.raisesCritique && !resolved.has(m.raisesCritique.id)) {
      open.push(m.raisesCritique);
    }
  }
  return open;
}

/**
 * Dynamic SelectorGroupChat speaker router + composite termination check.
 */
export function selectNextProposalSpeaker(
  state: DiscussionState,
): SpeakerSelectionResult {
  const {
    participants,
    messages,
    maxTurns,
    allowRepeatedSpeaker = false,
  } = state;
  const openCritiques = collectOpenCritiques(messages);
  const openBlocking = openCritiques.filter(c => c.severity === 'blocking');

  if (participants.length === 0) {
    return {
      nextSpeaker: null,
      reason: 'No participants registered.',
      shouldTerminate: true,
      terminationReason: 'NO_PARTICIPANTS',
      openBlockingCritiques: openBlocking.map(c => c.summary),
    };
  }

  // Composite termination 1: Hard turn cap (MaxMessageTermination)
  if (messages.length >= maxTurns) {
    return {
      nextSpeaker: null,
      reason: `Reached maxTurns (${maxTurns}).`,
      shouldTerminate: true,
      terminationReason: 'MAX_TURNS_REACHED',
      openBlockingCritiques: openBlocking.map(c => c.summary),
    };
  }

  // Composite termination 2: Consensus reached (ConsensusTermination)
  const hasProposal = messages.some(m => m.intent === 'proposal');
  const hasCritiqueOrReview = messages.some(
    m => m.intent === 'critique' || m.intent === 'env_constraint',
  );
  const signoffRoles = new Set(
    messages.filter(m => m.intent === 'signoff').map(m => m.role),
  );
  const hasSynthesis = messages.some(m => m.intent === 'synthesis');

  if (
    hasProposal &&
    hasCritiqueOrReview &&
    openBlocking.length === 0 &&
    hasSynthesis &&
    signoffRoles.size >= Math.min(2, participants.length)
  ) {
    return {
      nextSpeaker: null,
      reason:
        'Proposal converged with zero open blocking critiques and synthesis finalized.',
      shouldTerminate: true,
      terminationReason: 'CONSENSUS_CONVERGED',
      openBlockingCritiques: [],
    };
  }

  const lastSpeakerId = messages.at(-1)?.speakerId ?? null;
  const pickByRole = (
    role: DiscussionParticipant['role'],
  ): DiscussionParticipant | undefined => {
    const matches = participants.filter(p => p.role === role);
    if (matches.length === 0) return undefined;
    if (!allowRepeatedSpeaker) {
      const nonRepeat = matches.find(p => p.id !== lastSpeakerId);
      if (nonRepeat) return nonRepeat;
    }
    return matches[0];
  };

  // Rule 1: Must begin with an explicit structured proposal
  if (!hasProposal) {
    const proposer =
      pickByRole('proposer') ?? pickByRole('architect') ?? participants[0]!;
    return {
      nextSpeaker: proposer,
      reason:
        'Opening turn: draft concrete proposal, scope boundaries, and trade-offs.',
      shouldTerminate: false,
      openBlockingCritiques: [],
    };
  }

  // Rule 2: If there is an open blocking critique, route directly to the targeted role for rebuttal
  if (openBlocking.length > 0) {
    const urgent = openBlocking[0]!;
    const target =
      pickByRole(urgent.targetRole) ??
      pickByRole('architect') ??
      participants.find(p => p.id !== lastSpeakerId) ??
      participants[0]!;
    return {
      nextSpeaker: target,
      reason: `Address open blocking critique (${urgent.id}): ${urgent.summary}`,
      shouldTerminate: false,
      openBlockingCritiques: openBlocking.map(c => c.summary),
    };
  }

  // Rule 3: Ensure adversarial verification & deployment environment challenge occur before sign-off
  const verifierSpoke = messages.some(m => m.role === 'verifier');
  if (!verifierSpoke) {
    const verifier = pickByRole('verifier');
    if (verifier) {
      return {
        nextSpeaker: verifier,
        reason:
          'Challenge proposal edge cases, failure modes, and acceptance testability.',
        shouldTerminate: false,
        openBlockingCritiques: [],
      };
    }
  }

  const opsSpoke = messages.some(m => m.role === 'ops_env');
  if (!opsSpoke) {
    const ops = pickByRole('ops_env');
    if (ops) {
      return {
        nextSpeaker: ops,
        reason:
          'Audit target deployment environment, runnable acceptance tasks, and rollback criteria.',
        shouldTerminate: false,
        openBlockingCritiques: [],
      };
    }
  }

  // Rule 4: Gather explicit sign-off from non-signed roles after critiques are resolved
  const pendingSignoff = participants.find(
    p =>
      (p.role === 'architect' || p.role === 'verifier') &&
      !signoffRoles.has(p.role) &&
      (allowRepeatedSpeaker || p.id !== lastSpeakerId),
  );
  if (pendingSignoff) {
    return {
      nextSpeaker: pendingSignoff,
      reason: `Verify all critiques are resolved and emit explicit sign-off (${pendingSignoff.role}).`,
      shouldTerminate: false,
      openBlockingCritiques: [],
    };
  }

  // Rule 5: Synthesize converged proposal into OpenSpec documents
  const synthesizer =
    pickByRole('synthesizer') ??
    pickByRole('architect') ??
    participants.find(p => p.id !== lastSpeakerId) ??
    participants[0]!;
  return {
    nextSpeaker: synthesizer,
    reason:
      'All blocking critiques resolved; synthesize frozen requirement.md, spec.md, tasks.md, and test.md.',
    shouldTerminate: false,
    openBlockingCritiques: [],
  };
}

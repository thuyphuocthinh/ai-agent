import { CAPABILITY_PROFILES } from '@agent/core/constants';
import type { AvailableAgentDto } from '../../../../contracts/dtos/supervisor.dto';
import type { ICapabilityProfile } from '../../../../contracts/engine/tool-execution-guard.interface';
import type { ITurnAttachmentRef } from '../../../../contracts/queue/job-data.interface';

function matchesPreferredAttachmentExtension(
  profile: ICapabilityProfile,
  attachedFiles?: readonly ITurnAttachmentRef[],
): boolean {
  const exts = profile.preferOnAttachmentExtensions;
  if (!exts || exts.length === 0 || !attachedFiles || attachedFiles.length === 0) {
    return false;
  }
  return attachedFiles.some((file) => {
    const rawTarget = (file.name || file.url || '').split('?')[0].toLowerCase();
    return exts.some((ext) => rawTarget.endsWith(ext.toLowerCase()));
  });
}

export function shouldPinCapabilityProfile(
  profile: ICapabilityProfile,
  prompt: string,
  hasAttachedFiles: boolean,
): boolean {
  if (hasAttachedFiles && profile.pinOnAttachedFiles) {
    return true;
  }
  return profile.explicitIntentPattern.test(prompt);
}

export function shouldPinComputeProvider(
  prompt: string,
  hasAttachedFiles: boolean,
  profiles: readonly ICapabilityProfile[] = CAPABILITY_PROFILES,
): boolean {
  return profiles.some((profile) =>
    shouldPinCapabilityProfile(profile, prompt, hasAttachedFiles),
  );
}

function resolveGroupExcludedProviders(
  groupProfiles: readonly ICapabilityProfile[],
  connectedProviders: ReadonlySet<string>,
  prompt: string,
  attachedFiles?: readonly ITurnAttachmentRef[],
): Set<string> {
  const excluded = new Set<string>();
  const connectedInGroup = groupProfiles.filter((p) =>
    connectedProviders.has(p.provider),
  );
  if (connectedInGroup.length <= 1) {
    return excluded;
  }

  const preferred = connectedInGroup.filter(
    (p) =>
      Boolean(p.preferWhenPattern?.test(prompt)) ||
      matchesPreferredAttachmentExtension(p, attachedFiles),
  );
  if (preferred.length > 0) {
    const anyYielded = preferred.some((p) =>
      Boolean(p.yieldWhenPattern?.test(prompt)),
    );
    const kept = new Set(preferred.map((p) => p.provider));
    for (const candidate of connectedInGroup) {
      if (anyYielded && candidate.isGroupFallback) {
        kept.add(candidate.provider);
      }
      if (!kept.has(candidate.provider)) {
        excluded.add(candidate.provider);
      }
    }
    return excluded;
  }

  const fallbacks = connectedInGroup.filter((p) => p.isGroupFallback);
  if (fallbacks.length === 0) {
    return excluded;
  }
  const fallbackSet = new Set(fallbacks.map((p) => p.provider));
  for (const candidate of connectedInGroup) {
    if (!fallbackSet.has(candidate.provider)) {
      excluded.add(candidate.provider);
    }
  }
  return excluded;
}

function collectExcludedProviders(
  activeProfiles: readonly ICapabilityProfile[],
  allProfiles: readonly ICapabilityProfile[],
  connectedProviders: ReadonlySet<string>,
  prompt: string,
  attachedFiles?: readonly ITurnAttachmentRef[],
): Set<string> {
  const excluded = new Set<string>();
  const activeGroups = new Set(
    activeProfiles
      .map((p) => p.conflictGroup)
      .filter((g): g is string => Boolean(g)),
  );
  for (const groupName of activeGroups) {
    const groupMembers = allProfiles.filter(
      (p) => p.conflictGroup === groupName,
    );
    const groupExcluded = resolveGroupExcludedProviders(
      groupMembers,
      connectedProviders,
      prompt,
      attachedFiles,
    );
    for (const provider of groupExcluded) {
      excluded.add(provider);
    }
  }
  return excluded;
}

export function preserveRequiredFrontlineAgents(
  selected: AvailableAgentDto[],
  connectedAgents: AvailableAgentDto[],
  prompt: string,
  hasAttachedFiles: boolean,
  profiles: readonly ICapabilityProfile[] = CAPABILITY_PROFILES,
  attachedFiles?: readonly ITurnAttachmentRef[],
): AvailableAgentDto[] {
  const connectedProviders = new Set(connectedAgents.map((a) => a.provider));
  const activeProfiles = profiles.filter(
    (p) =>
      connectedProviders.has(p.provider) &&
      shouldPinCapabilityProfile(p, prompt, hasAttachedFiles),
  );
  if (activeProfiles.length === 0) {
    return selected;
  }

  const excluded = collectExcludedProviders(
    activeProfiles,
    profiles,
    connectedProviders,
    prompt,
    attachedFiles,
  );
  const filtered = selected.filter((a) => !excluded.has(a.provider));
  const selectedProviders = new Set(filtered.map((a) => a.provider));
  const requiredProviders = new Set(
    activeProfiles
      .map((p) => p.provider)
      .filter((provider) => !excluded.has(provider)),
  );

  const missingRequired = connectedAgents.filter(
    (agent) =>
      requiredProviders.has(agent.provider) &&
      !selectedProviders.has(agent.provider),
  );
  if (missingRequired.length === 0) {
    return filtered;
  }
  return [...filtered, ...missingRequired];
}

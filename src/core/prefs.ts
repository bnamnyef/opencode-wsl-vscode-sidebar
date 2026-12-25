/**
 * Pure preference validation and transition helpers.
 *
 * Persisted preferences are `{ expanded, showAll }`. Everything related to
 * "the auto-expanded project is temporarily collapsed" is transient UI state
 * and is never persisted. Public API: `defaultPrefs`, `parsePrefs`,
 * `serializePrefs`, `setExpanded`, `toggleExpanded`, `setShowAll`,
 * `toggleShowAll`, `TransientExpansion`, `reconcileTransient`,
 * `activeCollapsedKey`, `effectiveExpandedForTarget`,
 * `setProjectExpansion`, `toggleProjectExpansion`.
 */
import type { Prefs } from "./model.ts"

/** A fresh, mutable copy of the default preferences. */
export function defaultPrefs(): Prefs {
  return { expanded: [], showAll: false }
}

/**
 * Validate a value read from `globalState`. Invalid or missing fields fall
 * back to defaults; unknown keys are ignored; non-string/empty expanded keys
 * are dropped and duplicates are removed preserving first-seen order.
 */
export function parsePrefs(raw: unknown): Prefs {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return defaultPrefs()
  const record = raw as Record<string, unknown>
  const expanded: string[] = []
  const seen = new Set<string>()
  if (Array.isArray(record.expanded)) {
    for (const item of record.expanded) {
      if (typeof item !== "string" || item.length === 0 || seen.has(item)) continue
      seen.add(item)
      expanded.push(item)
    }
  }
  return { expanded, showAll: record.showAll === true }
}

/** Produce a plain, validated value safe to write to `globalState`. */
export function serializePrefs(prefs: Prefs): Prefs {
  return parsePrefs({ expanded: prefs.expanded, showAll: prefs.showAll })
}

export function setExpanded(prefs: Prefs, key: string, expanded: boolean): Prefs {
  if (!key) return prefs
  const has = prefs.expanded.includes(key)
  if (expanded === has) return prefs
  return {
    ...prefs,
    expanded: expanded
      ? [...prefs.expanded, key]
      : prefs.expanded.filter((item) => item !== key),
  }
}

export function toggleExpanded(prefs: Prefs, key: string): Prefs {
  return setExpanded(prefs, key, !prefs.expanded.includes(key))
}

export function setShowAll(prefs: Prefs, value: boolean): Prefs {
  if (prefs.showAll === value) return prefs
  return { ...prefs, showAll: value }
}

export function toggleShowAll(prefs: Prefs): Prefs {
  return setShowAll(prefs, !prefs.showAll)
}

/**
 * Transient expansion bookkeeping.
 *
 * `targetKey` is the project that would be auto-expanded (the current project,
 * or the top project when there is no current project). `collapsedKey` records
 * that the user manually collapsed `targetKey`; it is only meaningful while
 * the target remains unchanged. When the target changes, the collapse is
 * cleared so the new current project auto-expands.
 */
export type TransientExpansion = {
  targetKey?: string
  collapsedKey?: string
}

/**
 * Clear a transient collapse when the auto-expanded target changes.
 * Returns the same object when nothing changes.
 */
export function reconcileTransient(
  state: TransientExpansion,
  targetKey: string | undefined,
): TransientExpansion {
  if (state.targetKey === targetKey) return state
  return { targetKey, collapsedKey: undefined }
}

/** The transient collapsed key, ignoring stale state left from an old target. */
export function activeCollapsedKey(
  state: TransientExpansion | undefined,
  targetKey: string | undefined,
): string | undefined {
  if (!state || !targetKey) return undefined
  return state.targetKey === targetKey ? state.collapsedKey : undefined
}

/**
 * Effective expanded set for display. User-expanded projects plus the target
 * project (current project, else auto-expanded top project), unless the user
 * manually collapsed that target. A collapsed target is always removed, even
 * if stale persisted preferences still include it.
 */
export function effectiveExpandedForTarget(
  prefs: Prefs,
  targetKey?: string,
  collapsedKey?: string,
): string[] {
  const hideTarget = targetKey !== undefined && collapsedKey === targetKey
  const expanded = prefs.expanded.filter((key) => !(hideTarget && key === targetKey))
  if (targetKey && !hideTarget && !expanded.includes(targetKey)) expanded.push(targetKey)
  return expanded
}

export type SetProjectExpansionInput = {
  prefs: Prefs
  key: string
  /** Desired expanded state (explicit, not a toggle). */
  expanded: boolean
  /** Current project key, or top project key when there is no current project. */
  targetKey?: string
  collapsedKey?: string
}

export type SetProjectExpansionResult = {
  prefs: Prefs
  collapsedKey?: string
}

/** Input for `toggleProjectExpansion` (desired state is derived internally). */
export type ToggleProjectInput = Omit<SetProjectExpansionInput, "expanded">
export type ToggleProjectResult = SetProjectExpansionResult

function isTarget(key: string, targetKey: string | undefined): boolean {
  return targetKey !== undefined && key === targetKey
}

/**
 * Apply an explicit, idempotent expand/collapse state to a project.
 *
 * - Expanding any project persists it in `prefs.expanded`; expanding the
 *   target also clears the transient `collapsedKey`.
 * - Collapsing any project removes it from `prefs.expanded`; collapsing the
 *   target records `collapsedKey = key`. The transient collapse wins over any
 *   stale persisted entry, and re-applying the same state is a no-op.
 * - A non-empty `key` is required; an empty key returns the input state
 *   unchanged.
 */
export function setProjectExpansion(
  input: SetProjectExpansionInput,
): SetProjectExpansionResult {
  const { prefs, key, expanded, targetKey, collapsedKey } = input
  if (!key) return { prefs, collapsedKey }

  const has = prefs.expanded.includes(key)
  let nextPrefs = prefs
  if (expanded) {
    if (!has) nextPrefs = { ...prefs, expanded: [...prefs.expanded, key] }
  } else if (has) {
    nextPrefs = {
      ...prefs,
      expanded: prefs.expanded.filter((item) => item !== key),
    }
  }

  const nextCollapsed = isTarget(key, targetKey)
    ? expanded
      ? undefined
      : key
    : collapsedKey
  return { prefs: nextPrefs, collapsedKey: nextCollapsed }
}

/**
 * Toggle a project row using the explicit `setProjectExpansion` transition.
 * The desired state is derived from `effectiveExpandedForTarget`, so stale
 * persisted expansions of a collapsed target are treated as collapsed.
 */
export function toggleProjectExpansion(input: ToggleProjectInput): ToggleProjectResult {
  const effective = effectiveExpandedForTarget(
    input.prefs,
    input.targetKey,
    input.collapsedKey,
  )
  return setProjectExpansion({
    prefs: input.prefs,
    key: input.key,
    expanded: !effective.includes(input.key),
    targetKey: input.targetKey,
    collapsedKey: input.collapsedKey,
  })
}
